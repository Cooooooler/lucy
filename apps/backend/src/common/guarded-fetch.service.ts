import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppLogger } from './app-logger.service.js';
import type { BaseUrlPolicy } from './base-url-guard.js';
import { createGuardedFetch, type GuardedFetch } from './guarded-fetch.js';
import { OUTBOUND_USER_BASE_URL_POLICY } from './outbound-allowlist.js';
import { ShutdownService } from './shutdown.service.js';

/** 正整数配置读取：非法/缺失返回 undefined，交回 undici 默认值 */
function positiveInt(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** 优雅关闭上限：不超过 3s，且必须给 ShutdownService 的兜底强退留出余量 */
const MAX_CLOSE_TIMEOUT_MS = 3000;
const FORCE_EXIT_RESERVE_MS = 1000;

/**
 * 允许私网/回环的出站 fetch：只给服务端自配的 tokenizer 地址使用
 * （`OLLAMA_BASE_URL` 属受信配置）。
 * 名字带显式语义，避免新消费方默认继承最宽松的策略——用户可填写的模型 baseUrl
 * 一律走 PUBLIC_ONLY（它是否放行私网由 `OUTBOUND_ALLOW_PRIVATE` 决定）。
 */
export const OUTBOUND_FETCH_ALLOW_PRIVATE = Symbol(
  'OUTBOUND_FETCH_ALLOW_PRIVATE',
);
/**
 * 用户可填写 baseUrl 的出站 fetch：默认只许公网 + `OUTBOUND_ALLOW_PRIVATE_HOSTS`
 * 白名单，`OUTBOUND_ALLOW_PRIVATE=true` 时整体放行私网/回环（链路本地/云元数据始终拦）。
 * 所有模型供应商（含 ollama）共用这一条策略。
 */
export const OUTBOUND_FETCH_PUBLIC_ONLY = Symbol('OUTBOUND_FETCH_PUBLIC_ONLY');

/** 单个出站连接池 + 归因用的名字（停机日志要区分是哪个池卡住） */
interface GuardedPool {
  label: string;
  guard: GuardedFetch;
}

/**
 * 出站 fetch 守卫（SSRF 校验 + 不跟随重定向 + 连接池生命周期）。
 *
 * 进程级共享基础设施，放在 CommonModule：对话、embedding、Ollama tokenizer
 * 等所有出站路径复用同一套校验与连接池，停机时由 Nest 统一关闭。
 *
 * 地址策略按**用途**分成两个池（策略在 undici lookup 里固化，无法按请求切换）：
 * - `fetch`：无条件放行私网/回环，只给服务端自配的 tokenizer 地址用；
 * - `publicOnlyFetch`：所有模型供应商（含 ollama）共用，默认只许公网，私网靠
 *   `OUTBOUND_ALLOW_PRIVATE_HOSTS` 白名单或 `OUTBOUND_ALLOW_PRIVATE` 全局开关放行
 *   （见 `BaseUrlPolicy` 与 `OutboundAllowlistModule`）。
 * 两个池共用 `OUTBOUND_*` 连接池参数，各自持有一份 undici Agent。
 */
@Injectable()
export class GuardedFetchService implements OnApplicationShutdown {
  private readonly pools: GuardedPool[];
  private readonly privateAllowed: GuardedFetch;
  private readonly publicOnly: GuardedFetch;

  constructor(
    config: ConfigService,
    @Inject(OUTBOUND_USER_BASE_URL_POLICY)
    userBaseUrlPolicy: BaseUrlPolicy,
    private readonly logger: AppLogger,
    private readonly shutdown: ShutdownService,
  ) {
    const poolOptions = {
      maxConnections: positiveInt(config.get('OUTBOUND_MAX_CONNECTIONS')),
      connectTimeoutMs: positiveInt(config.get('OUTBOUND_CONNECT_TIMEOUT_MS')),
    };
    this.privateAllowed = createGuardedFetch({
      ...poolOptions,
      policy: { allowPrivateHosts: true },
    });
    // 全局开关是安全相关的配置漂移：启动时留一条痕迹，事后能从日志判断
    // 「这次出网为什么被放行」，不必回溯 .env
    if (userBaseUrlPolicy.allowPrivateHosts) {
      this.logger.warnWith(
        { allowlistSize: userBaseUrlPolicy.allowedPrivateHosts?.size ?? 0 },
        '出站私网放行已全局开启（OUTBOUND_ALLOW_PRIVATE）：链路本地/云元数据仍拒绝',
        GuardedFetchService.name,
      );
    }
    // 白名单是全局的：命中时按 host 去重写一条审计日志，避免每个请求刷屏
    const reportedAllowlistHosts = new Set<string>();
    this.publicOnly = createGuardedFetch({
      ...poolOptions,
      policy: userBaseUrlPolicy,
      onAllowlistedHost: (host) => {
        if (reportedAllowlistHosts.has(`host:${host}`)) return;
        reportedAllowlistHosts.add(`host:${host}`);
        this.logger.warnWith(
          { host },
          '出站命中全局私网白名单',
          GuardedFetchService.name,
        );
      },
      onAllowlistedAddress: (address) => {
        if (reportedAllowlistHosts.has(`addr:${address}`)) return;
        reportedAllowlistHosts.add(`addr:${address}`);
        this.logger.warnWith(
          { address },
          '出站命中全局私网白名单',
          GuardedFetchService.name,
        );
      },
    });
    this.pools = [
      { label: '私网放行', guard: this.privateAllowed },
      { label: '仅公网', guard: this.publicOnly },
    ];
  }

  /** 注入给 tokenizer 的 `fetch`（服务端自配地址，允许私网/回环） */
  get fetch(): typeof fetch {
    return this.privateAllowed.fetch;
  }

  /** 注入给模型供应商 SDK 的 `fetch`（公网 + 白名单/全局开关放行的私网，含 ollama） */
  get publicOnlyFetch(): typeof fetch {
    return this.publicOnly.fetch;
  }

  /**
   * 先优雅关闭，但有硬上限：undici 的 `Agent.close()` 会一直等所有在途请求结束，
   * 而 embedding 探针不支持取消；停机时卡住的请求不能让 `app.close()` 永久挂住，
   * 超时后强制 destroy（中止在途连接）。失败/强杀都留日志，便于停机后归因。
   *
   * 预算按 ShutdownService 的**剩余**宽限期计算：本钩子执行前可能已经用掉
   * HTTP server dispose / onModuleDestroy 的时间，不能再用固定 3s。
   */
  async onApplicationShutdown(): Promise<void> {
    const budget = Math.max(
      0,
      Math.min(
        MAX_CLOSE_TIMEOUT_MS,
        this.shutdown.remainingGraceMs() - FORCE_EXIT_RESERVE_MS,
      ),
    );
    if (budget === 0) {
      await this.destroy();
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const closes = this.pools.map(({ label, guard }) =>
      guard.close().catch((error: unknown) => {
        this.logger.warn(
          `出站连接池（${label}）优雅关闭失败：${errorText(error)}`,
          GuardedFetchService.name,
        );
      }),
    );
    try {
      await Promise.race([
        Promise.all(closes),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, budget);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (timedOut) {
        this.logger.warn(
          `出站连接池 ${budget}ms 内未关闭，强制销毁`,
          GuardedFetchService.name,
        );
      }
      await this.destroy();
    }
  }

  private async destroy(): Promise<void> {
    await Promise.all(
      this.pools.map(({ label, guard }) =>
        guard.destroy().catch((error: unknown) => {
          this.logger.warn(
            `出站连接池（${label}）强制销毁失败：${errorText(error)}`,
            GuardedFetchService.name,
          );
        }),
      ),
    );
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
