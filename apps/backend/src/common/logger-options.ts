import { ConfigService } from '@nestjs/config';
import type { Params } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import pretty from 'pino-pretty';
import { serializeErrorForLog } from './error-format.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * 本地日志目录：固定为 apps/backend/logs（相对本文件定位，不随启动 cwd 漂移），
 * 可用 LOG_DIR 覆盖（经 ConfigService 读取，默认值与校验同源）。根 .gitignore 已忽略 logs/ 与 *.log。
 */
export function resolveLogDir(config: ConfigService): string {
  return config.get<string>('LOG_DIR') || join(__dirname, '..', '..', 'logs');
}

/** 本地日志保留天数（默认 7），非法值回退默认 */
function logRetentionDays(config: ConfigService): number {
  const v = Number(config.get<number>('LOG_FILE_RETENTION_DAYS', 7));
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 7;
}

/**
 * 清理超期日志文件（backend-YYYY-MM-DD.log），保留近期文件。
 * 失败静默：日志清理绝不能阻塞应用启动。
 */
export function pruneOldLogs(dir: string, keepDays: number): void {
  try {
    const cutoff = Date.now() - keepDays * 86_400_000;
    for (const name of readdirSync(dir)) {
      const m = /^backend-(\d{4})-(\d{2})-(\d{2})\.log$/.exec(name);
      if (!m) continue;
      const ts = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00`).getTime();
      if (Number.isFinite(ts) && ts < cutoff) {
        try {
          rmSync(join(dir, name));
        } catch {
          // 忽略单个文件删除失败
        }
      }
    }
  } catch {
    // 忽略目录不可读等情况
  }
}

function isProd(config: ConfigService): boolean {
  return config.get<string>('NODE_ENV', 'development') === 'production';
}

/** 是否在控制台输出 pino-pretty 美化日志（开发或显式开启；'1'/'true' 均视为开启） */
function usePretty(config: ConfigService): boolean {
  const flag = config.get<string>('LOG_PRETTY');
  return flag === '1' || flag === 'true' || !isProd(config);
}

/**
 * 请求级链路追踪 ID：透传 x-request-id / x-trace-id，否则生成 UUID 并回写响应头。
 * 每个请求产出的所有日志（req.id）都会带上该 ID，可据此串联整条调用链。
 */
export function genReqId(
  req: {
    headers: Record<string, string | string[] | undefined>;
  },
  res: { setHeader: (name: string, value: string) => void },
): string {
  // 逐一校验并 trim 候选头：优先取有效 x-request-id，其次有效 x-trace-id，两者皆无效才生成 UUID。
  // 先判定 x-request-id 是否存在会放过「空白值遮盖有效 x-trace-id」的情况，故对每个头单独校验。
  const candidates = ['x-request-id', 'x-trace-id'];
  for (const name of candidates) {
    const value = req.headers[name];
    const existing = Array.isArray(value) ? value[0] : value;
    if (typeof existing === 'string' && existing.trim()) {
      const id = existing.trim();
      res.setHeader('x-request-id', id);
      return id;
    }
  }
  const id = randomUUID();
  res.setHeader('x-request-id', id);
  return id;
}

/**
 * 构建 nestjs-pino 全局 Logger 配置（经 `ConfigService` 读取 LOG_*，默认值与校验同源）：
 * - 控制台：pino-pretty 美化输出（开发），多行展示错误堆栈，保证报错清晰易读；
 *   生产未开 LOG_PRETTY 时输出纯 JSON 便于采集。
 * - 等级：LOG_LEVEL（默认 info）同时控制控制台与落盘流。
 * - 本地落盘：非生产环境额外写 JSON 日志到 apps/backend/logs/backend-YYYY-MM-DD.log
 *   （已 gitignore，目录可用 LOG_DIR 覆盖），超期文件按 LOG_FILE_RETENTION_DAYS
 *   （默认 7 天）在启动时清理；production 不落盘，只走 stdout JSON。
 * - 每条含 req.id（traceId），可通过 traceId 检索单条请求的完整链路。
 * - 敏感字段脱敏（authorization / cookie / password / token 等），遵循安全加固要求。
 *
 * 由 `AppModule` 的 `LoggerModule.forRootAsync({ inject: [ConfigService] })` 调用：
 * 改用 ConfigService（而非直读 process.env）后，取值/默认值与 env schema 的校验同源，
 * 不再依赖「ConfigModule 恰好先于 LoggerModule 求值并把校验结果写回 process.env」这一隐式顺序。
 */
export function loggerModuleOptions(config: ConfigService): Params {
  const level = config.get<string>('LOG_LEVEL', 'info') as pino.Level;
  const streams: pino.StreamEntry[] = [
    usePretty(config)
      ? {
          level,
          stream: pretty({
            // 多行输出，错误堆栈逐行展示可读；默认彩色
            colorize: true,
            translateTime: 'SYS:HH:MM:ss',
            ignore: 'pid,hostname',
          }),
        }
      : { level, stream: process.stdout },
  ];

  if (!isProd(config)) {
    const dir = resolveLogDir(config);
    try {
      mkdirSync(dir, { recursive: true });
      pruneOldLogs(dir, logRetentionDays(config));
    } catch {
      // 目录不可写时跳过落盘，控制台流仍可用
    }
    const now = new Date();
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    streams.push({
      level,
      stream: pino.destination(join(dir, `backend-${date}.log`)),
    });
  }

  return {
    pinoHttp: {
      level,
      genReqId,
      // 白名单化 err 序列化（见 serializeErrorForLog）：默认序列化器会展开错误上
      // 全部可枚举属性，把 TypeORM 的 SQL / 绑定参数（含用户内容）与 SDK 响应体写进日志
      serializers: {
        err: serializeErrorForLog,
        // 默认 req 序列化器记录原始 url（含查询串）：模型 baseUrl 走查询参数时会带着
        // userinfo / token 落盘。过滤与拦截器已统一只取 pathname（见
        // all-exceptions.filter），这里同样剥掉查询串，保持「日志里不出现用户填写的地址」
        req: (req: Parameters<typeof pino.stdSerializers.req>[0]) => {
          const serialized = pino.stdSerializers.req(req);
          // 白名单重建，不能展开默认结果：stdSerializers.req 在 Express 下会把 req.query /
          // req.params 一并输出，模型 baseUrl 走查询参数时凭证就落在 req.query.baseUrl 里，
          // 而 redact 按 key 名匹配，认不出字符串内部的 userinfo / token
          return {
            id: serialized.id,
            method: serialized.method,
            url: (serialized.url ?? '').split('?')[0],
            headers: serialized.headers,
            remoteAddress: serialized.remoteAddress,
            // remoteAddress 是 socket 对端地址，不随 trust proxy 变化（反代后恒为网关 IP）；
            // ip 走 express 的 req.ip，TRUST_PROXY 生效时才是真实客户端地址（见 trust-proxy.ts）
            ip: (req as { ip?: string }).ip,
            remotePort: serialized.remotePort,
          };
        },
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          '*.password',
          '*.refreshToken',
          '*.accessToken',
          '*.token',
          '*.secret',
        ],
        censor: '[REDACTED]',
      },
      stream: pino.multistream(streams),
    },
    renameContext: 'context',
  };
}
