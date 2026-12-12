import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppLogger } from '../common/app-logger.service.js';
import type { BaseUrlPolicy } from '../common/base-url-guard.js';
import { toLoggableError } from '../common/error-format.js';
import { OUTBOUND_FETCH_PUBLIC_ONLY } from '../common/guarded-fetch.service.js';
import { normalizeHost } from '../common/ip-address.js';
import { resolveModelTestTimeoutMs } from '../common/model-test-timeout.js';
import { OUTBOUND_USER_BASE_URL_POLICY } from '../common/outbound-allowlist.js';
import { blockedErrorMessage } from '../common/provider-error.js';
import { assertUserBaseUrlAllowed } from './assert-user-base-url.js';
import type {
  OllamaModelItemDto,
  OllamaModelListDto,
} from './dto/ollama-model-list.dto.js';

/** 应答体上限：目录只是一份模型清单，8MB 足够；超出即视为地址指错服务（也防内存被打爆） */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const NOT_OLLAMA_MESSAGE =
  '该地址返回的不是 Ollama 模型列表，请确认是 Ollama 地址';
const TOO_LARGE_MESSAGE = '该地址返回的内容过大，请确认是 Ollama 地址';
const TOO_MANY_MESSAGE = '该地址返回的模型数量异常，请确认是 Ollama 地址';

/** 目录条目上限：真实机器到不了这个量级，超过即视为地址指错服务（也防同步大循环阻塞事件循环） */
const MAX_MODELS = 1000;
/** 字段长度上限：模型名/量化级别都是短串，超长只可能是恶意或异常应答 */
const MAX_NAME_LENGTH = 200;
const MAX_TEXT_LENGTH = 60;
const MAX_CAPABILITIES = 16;

/**
 * 本机 Ollama 模型目录：代表单查 `GET {baseUrl}/api/tags`，省掉手打模型名。
 *
 * 为什么由后端代查：浏览器直连 `http://localhost:11434` 会被 Ollama 的
 * OLLAMA_ORIGINS（CORS）拦下，且外呼必须走 SSRF 守卫。这里复用保存/连接期同一套
 * 地址策略（`OUTBOUND_USER_BASE_URL_POLICY`）与同一个只许公网/白名单的连接池，
 * 不会因为多一条读接口就多出一条绕过守卫的外呼路径。
 *
 * 只有 ollama 有这个能力：其他供应商没有「本机列表」语义，故不抽象成通用目录。
 */
@Injectable()
export class OllamaCatalogService {
  private readonly fetchImpl: typeof fetch;

  constructor(
    @Inject(OUTBOUND_FETCH_PUBLIC_ONLY) publicOnlyFetch: typeof fetch,
    @Inject(OUTBOUND_USER_BASE_URL_POLICY)
    private readonly baseUrlPolicy: BaseUrlPolicy,
    private readonly config: ConfigService,
    private readonly logger: AppLogger,
  ) {
    this.fetchImpl = publicOnlyFetch;
  }

  /**
   * 列出该地址上的可用模型。
   *
   * @throws BadRequestException 地址非法或主机未被服务端放行（与保存期同一文案）
   * @throws GatewayTimeoutException 外呼超时（与连接测试「连接超时」同口径）
   * @throws BadGatewayException 不可达、非 2xx 或应答不是 Ollama 的模型列表
   */
  async list(baseUrl: string, ownerId: string): Promise<OllamaModelListDto> {
    assertUserBaseUrlAllowed(baseUrl, this.baseUrlPolicy);

    const endpoint = tagsEndpoint(baseUrl);
    // 超时口径与连接测试共用（MODEL_TEST_TIMEOUT_MS + 同一份缺省/合法性解释）
    const timeoutMs = resolveModelTestTimeoutMs(this.config);
    try {
      const res = await this.fetchImpl(endpoint, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' },
      });
      if (!res.ok) {
        // 非成功响应也要释放 body，否则共享出站池的 socket 不会归还：
        // 用户反复填错地址（每次下拉自动加载都撞 404/5xx）会累积占满 per-origin 配额
        await res.body?.cancel().catch(() => {});
        throw new BadGatewayException(
          `该地址未返回模型列表（HTTP ${res.status}），请确认是 Ollama 地址`,
        );
      }
      // 200 + 合法 JSON 但不是 Ollama 结构（反代回了 SPA 首页、错误页）：空列表会让前端
      // 显示「本机没有可用的模型」，掩盖地址写错，故非 JSON / models 非数组一律报错
      return { models: mapModels(parseModelList(await readBodyLimited(res))) };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // 连接期守卫的拒绝（解析出的私网地址等）与保存期同文案
      const blocked = blockedErrorMessage(error);
      if (blocked) throw new BadRequestException(blocked);
      this.logger.warnWith(
        // 只记主机：baseUrl 由用户填写，可能带 userinfo 或查询串凭证，
        // 原始地址不进日志（与 ModelProviderService 的审计口径一致）
        // ownerId 与保存路径的白名单审计同口径：白名单是全局的，没有这条线索
        // 无从归因「谁在用这条跳过 SSRF 的外呼」
        {
          err: toLoggableError(error),
          host: loggedHost(baseUrl),
          ownerId,
        },
        'ollama model list failed',
        OllamaCatalogService.name,
      );
      // AbortSignal.timeout 抛的是 TimeoutError：LAN/慢机上超时很常见，
      // 与 ModelConnectionService 的「连接超时」同口径，别描述成地址写错
      if (isTimeoutError(error)) {
        throw new GatewayTimeoutException(
          '连接该地址超时，请检查地址与服务状态',
        );
      }
      throw new BadGatewayException('无法连接该地址的 Ollama 服务，请检查地址');
    }
  }
}

/**
 * `{baseUrl}/api/tags`：保留可能存在的路径前缀（反代把 Ollama 挂在
 * `http://host/ollama` 时，拼出来是 `/ollama/api/tags`），丢掉查询串与 hash。
 */
export function tagsEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/tags`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** 日志用的主机名（不含 userinfo/端口/路径）：URL 解析失败时退化为 null */
function loggedHost(baseUrl: string): string | null {
  try {
    return normalizeHost(new URL(baseUrl).hostname);
  } catch {
    return null;
  }
}

/** AbortSignal.timeout 的拒绝是 name 为 TimeoutError 的 DOMException */
function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/**
 * 按字节上限读响应体：先看 content-length，再在流式读取时累计——
 * 用户可以把地址指向任何主机，只有时间上界会让对方用一个超大 JSON 打爆共享进程内存。
 */
async function readBodyLimited(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new BadGatewayException(TOO_LARGE_MESSAGE);
  }
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new BadGatewayException(TOO_LARGE_MESSAGE);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 200 的应答必须是 Ollama 的模型列表：解析失败与结构不符共用一条文案 */
function parseModelList(raw: string): unknown[] {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new BadGatewayException(NOT_OLLAMA_MESSAGE);
  }
  const models = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) throw new BadGatewayException(NOT_OLLAMA_MESSAGE);
  return models;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * /api/tags → 契约：老版本 Ollama 没有 details/capabilities，逐字段容错；
 * 连 name 都取不到的条目直接丢弃（无法用于回填）。
 */
function mapModels(entries: unknown[]): OllamaModelItemDto[] {
  // 8MB 的 {"name":"a"} 能有几十万条：只限响应体大小不够，条目数与字段长度同样要有上界
  if (entries.length > MAX_MODELS) {
    throw new BadGatewayException(TOO_MANY_MESSAGE);
  }
  const models: OllamaModelItemDto[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as {
      name?: unknown;
      model?: unknown;
      details?: unknown;
      capabilities?: unknown;
    };
    const name = (asText(item.name) ?? asText(item.model))?.slice(
      0,
      MAX_NAME_LENGTH,
    );
    if (!name) continue;
    const details =
      item.details && typeof item.details === 'object'
        ? (item.details as Record<string, unknown>)
        : {};
    const rawContext = details.context_length;
    const contextLength =
      typeof rawContext === 'number' &&
      Number.isFinite(rawContext) &&
      rawContext > 0
        ? Math.floor(rawContext)
        : 0;
    const capabilities = Array.isArray(item.capabilities)
      ? item.capabilities
          .filter(
            (cap): cap is string => typeof cap === 'string' && cap.length > 0,
          )
          .slice(0, MAX_CAPABILITIES)
          .map((cap) => cap.slice(0, MAX_TEXT_LENGTH))
      : [];
    models.push({
      name,
      parameterSize:
        asText(details.parameter_size)?.slice(0, MAX_TEXT_LENGTH) ?? null,
      quantizationLevel:
        asText(details.quantization_level)?.slice(0, MAX_TEXT_LENGTH) ?? null,
      contextLength,
      capabilities,
    });
  }
  return models;
}
