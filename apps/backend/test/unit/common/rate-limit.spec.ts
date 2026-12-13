import { AppModule } from '@/app.module.js';
import { AuthModule } from '@/auth/auth.module.js';
import { CommonModule } from '@/common/common.module.js';
import { IpBurstThrottlerGuard } from '@/common/ip-burst-throttler.guard.js';
import { RATE_LIMIT_MESSAGE } from '@/common/messages.js';
import {
  IpBurstRateLimitModule,
  RateLimitModule,
} from '@/common/rate-limit.module.js';
import {
  MAX_TRUST_PROXY_HOPS,
  applyTrustProxy,
  resolveTrustProxy,
} from '@/common/trust-proxy.js';
import { UserThrottlerGuard } from '@/common/user-throttler.guard.js';
import type { ExecutionContext } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ThrottlerStorageService,
  getOptionsToken,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';
import { ClsModule, type ClsService } from 'nestjs-cls';

/**
 * 限流口径的契约：分桶键（谁和谁共享配额）、两层守卫的注册位置（洪泛有没有上界、会不会互相
 * 顶掉）、以及反向代理跳数的解析与应用。
 *
 * 为什么必须有：这些都无法由「限流返回 429」反推——按 IP 分桶同样会 429，顺序错了只是静默
 * 退化成 IP 分桶；两层抢同一份 @Global 配置时，现象恰好是「同一 IP 的用户互相挤占」，和要修的
 * bug 长得一样。真实后果由 request-limits e2e 断言，这里钉住声明本身。
 */

const OPTIONS: ThrottlerModuleOptions = {
  throttlers: [{ ttl: 60_000, limit: 100 }],
};

function appGuardsOf(moduleRef: object): unknown[] {
  const providers = (Reflect.getMetadata('providers', moduleRef) ??
    []) as Array<{
    provide?: unknown;
    useClass?: unknown;
  }>;
  return providers
    .filter((p) => p.provide === APP_GUARD)
    .map((p) => p.useClass);
}

/**
 * 经 DI 取实际生效的限流配置：不探 `ThrottlerModule.forRoot` 动态模块的内部 provider 形状
 * （上游把 useValue 换成 useFactory 时那种断言会假红），也不自己复刻配置。
 */
async function optionsOf(moduleRef: object): Promise<ThrottlerModuleOptions> {
  const ref = await Test.createTestingModule({
    // 守卫依赖 ClsService：应用里由全局 ClsModule 提供，独立装配时要显式带上
    imports: [ClsModule.forRoot({ global: true }), moduleRef as never],
  }).compile();
  try {
    return ref.get<ThrottlerModuleOptions>(getOptionsToken());
  } finally {
    await ref.close();
  }
}

/** 只为触发 getTracker 的守卫实例：storage / reflector 不参与分桶键计算 */
function trackerOf(scenario: {
  clsUserId?: string | null;
  clsActive?: boolean;
  reqUserId?: string;
}) {
  const cls = {
    isActive: () => scenario.clsActive ?? true,
    get: () => scenario.clsUserId ?? null,
  } as unknown as ClsService;
  const guard = new UserThrottlerGuard(
    OPTIONS,
    {} as ThrottlerStorage,
    new Reflector(),
    cls,
  );
  return (ip: string) =>
    (
      guard as unknown as { getTracker(req: Request): Promise<string> }
    ).getTracker({
      ip,
      user: scenario.reqUserId ? { userId: scenario.reqUserId } : undefined,
    } as unknown as Request);
}

/** 最小 ExecutionContext：ThrottlerGuard 只用到处理器/类元数据与 req/res */
function contextOf(ip: string): ExecutionContext {
  const res = {};
  return {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({
      getRequest: () => ({ ip }),
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
}

describe('限流分桶键', () => {
  it('已登录按 userId 分桶：同一 IP 上的两个用户拿到不同的键', async () => {
    const a = await trackerOf({ clsUserId: 'user-a' })('10.0.0.1');
    const b = await trackerOf({ clsUserId: 'user-b' })('10.0.0.1');
    expect(a).toBe('u:user-a');
    expect(b).toBe('u:user-b');
  });

  it('身份优先取 req.user：CLS 断链（未挂/未激活）也不会静默退回按 IP 分桶', async () => {
    expect(await trackerOf({ reqUserId: 'user-a' })('10.0.0.1')).toBe(
      'u:user-a',
    );
    expect(
      await trackerOf({ reqUserId: 'user-a', clsActive: false })('10.0.0.1'),
    ).toBe('u:user-a');
    // 两个来源都在时以 passport 的认证结果为准
    expect(
      await trackerOf({ reqUserId: 'user-a', clsUserId: 'user-b' })('10.0.0.1'),
    ).toBe('u:user-a');
  });

  it('已登录时不掺入 IP：同一用户换 IP 仍共享同一份额度', async () => {
    expect(await trackerOf({ clsUserId: 'user-a' })('10.0.0.1')).toBe(
      await trackerOf({ clsUserId: 'user-a' })('10.0.0.2'),
    );
  });

  it('未登录回退 IP；CLS 未激活时同样回退而不抛错', async () => {
    expect(await trackerOf({})('10.0.0.1')).toBe('ip:10.0.0.1');
    expect(await trackerOf({ clsActive: false })('10.0.0.1')).toBe(
      'ip:10.0.0.1',
    );
  });
});

describe('认证前的 IP 闸门', () => {
  it('挂在 CommonModule（早于 AuthModule），且不 import @Global 的 ThrottlerModule', () => {
    const imports = (Reflect.getMetadata('imports', CommonModule) ??
      []) as unknown[];
    expect(imports).toContain(IpBurstRateLimitModule);
    // 关键：这一层不 import ThrottlerModule（@Global，第二份 forRoot 会抢占同一份
    // THROTTLER_OPTIONS/Storage，实测会让 IP 层被 100/分钟接管）
    const burstImports = (Reflect.getMetadata(
      'imports',
      IpBurstRateLimitModule,
    ) ?? []) as unknown[];
    expect(burstImports).toEqual([]);
    expect(appGuardsOf(IpBurstRateLimitModule)).toEqual([
      IpBurstThrottlerGuard,
    ]);
  });

  it('同一 IP 超配额 429（中文文案），另一个 IP 不受牵连', async () => {
    const storage = new ThrottlerStorageService();
    const guard = new IpBurstThrottlerGuard(new Reflector(), storage);
    await guard.onModuleInit();
    try {
      for (let i = 0; i < 600; i += 1) {
        expect(await guard.canActivate(contextOf('10.1.1.1'))).toBe(true);
      }
      await expect(guard.canActivate(contextOf('10.1.1.1'))).rejects.toThrow(
        RATE_LIMIT_MESSAGE,
      );
      expect(await guard.canActivate(contextOf('10.1.1.2'))).toBe(true);
    } finally {
      // 手工 new 的 storage 不归 Nest 管：用完显式清掉定时器，避免用例挂住进程
      storage.onApplicationShutdown();
    }
  });
});

describe('按用户分桶的注册位置', () => {
  it('排在 AuthModule 之后（否则读不到认证后的身份）', () => {
    const imports = (Reflect.getMetadata('imports', AppModule) ??
      []) as unknown[];
    const auth = imports.indexOf(AuthModule);
    const rateLimit = imports.indexOf(RateLimitModule);
    expect(auth).toBeGreaterThanOrEqual(0);
    expect(rateLimit).toBeGreaterThan(auth);
  });

  it('注册 UserThrottlerGuard，实际生效的配额仍是 100/分钟且文案中文', async () => {
    expect(appGuardsOf(RateLimitModule)).toEqual([UserThrottlerGuard]);
    await expect(optionsOf(RateLimitModule)).resolves.toMatchObject({
      throttlers: [{ ttl: 60_000, limit: 100 }],
      errorMessage: RATE_LIMIT_MESSAGE,
    });
  });
});

describe('TRUST_PROXY 解析与应用', () => {
  it('未配置 / 空值 / 非法写法一律按「不信任任何转发头」处理', () => {
    expect(resolveTrustProxy(undefined)).toBe(0);
    expect(resolveTrustProxy(null)).toBe(0);
    expect(resolveTrustProxy('')).toBe(0);
    expect(resolveTrustProxy('abc')).toBe(0);
    expect(resolveTrustProxy(-1)).toBe(0);
    expect(resolveTrustProxy(1.5)).toBe(0);
    // 上界由 MAX_TRUST_PROXY_HOPS 单一来源给出（schema 与本函数共用同一个常量）
    expect(resolveTrustProxy(MAX_TRUST_PROXY_HOPS + 1)).toBe(0);
    expect(resolveTrustProxy('0x10')).toBe(0);
    expect(resolveTrustProxy('1e3')).toBe(0);
  });

  it('跳数按整数返回，允许 .env 常见的首尾空白（env 取出来是字符串）', () => {
    expect(resolveTrustProxy('1')).toBe(1);
    expect(resolveTrustProxy(2)).toBe(2);
    expect(resolveTrustProxy(' 1 ')).toBe(1);
    expect(resolveTrustProxy('1\n')).toBe(1);
  });

  it('hops 为 0 时不碰 express 设置；正整数才写入', () => {
    const settings: Array<[string, unknown]> = [];
    const app = { set: (k: string, v: unknown) => settings.push([k, v]) };
    applyTrustProxy(app, 0);
    expect(settings).toEqual([]);
    applyTrustProxy(app, 2);
    expect(settings).toEqual([['trust proxy', 2]]);
  });
});
