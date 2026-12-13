import { AppModule } from '@/app.module.js';
import { AuthModule } from '@/auth/auth.module.js';
import { RATE_LIMIT_MESSAGE } from '@/common/messages.js';
import { RateLimitModule } from '@/common/rate-limit.module.js';
import { resolveTrustProxy } from '@/common/trust-proxy.js';
import { UserThrottlerGuard } from '@/common/user-throttler.guard.js';
import { APP_GUARD, Reflector } from '@nestjs/core';
import {
  getOptionsToken,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';
import type { ClsService } from 'nestjs-cls';

/**
 * 限流口径的两处契约：分桶键（谁和谁共享配额）与注册顺序（守卫能否读到身份），
 * 外加反向代理跳数的解析。
 *
 * 为什么必须有：这两件事都无法由「限流返回 429」反推——按 IP 分桶同样会 429，
 * 顺序错了也只是静默退化成 IP 分桶。真实后果由 request-limits e2e 断言，
 * 这里钉住的是「改代码时最容易顺手破坏」的声明本身。
 */

const OPTIONS: ThrottlerModuleOptions = {
  throttlers: [{ ttl: 60_000, limit: 100 }],
};

/** 只为触发 getTracker 的守卫实例：storage / reflector 不参与分桶键计算 */
function trackerOf(userId: string | null, active = true) {
  const cls = {
    isActive: () => active,
    get: () => userId,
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
    ).getTracker({ ip } as unknown as Request);
}

describe('限流分桶键', () => {
  it('已登录按 userId 分桶：同一 IP 上的两个用户拿到不同的键', async () => {
    const a = await trackerOf('user-a')('10.0.0.1');
    const b = await trackerOf('user-b')('10.0.0.1');
    expect(a).toBe('u:user-a');
    expect(b).toBe('u:user-b');
    expect(a).not.toBe(b);
  });

  it('已登录时不掺入 IP：同一用户换 IP 仍共享同一份额度', async () => {
    expect(await trackerOf('user-a')('10.0.0.1')).toBe(
      await trackerOf('user-a')('10.0.0.2'),
    );
  });

  it('未登录回退 IP；CLS 未激活时同样回退而不抛错', async () => {
    expect(await trackerOf(null)('10.0.0.1')).toBe('ip:10.0.0.1');
    expect(await trackerOf(null, false)('10.0.0.1')).toBe('ip:10.0.0.1');
  });
});

describe('限流注册顺序', () => {
  it('RateLimitModule 排在 AuthModule 之后（否则读不到认证后写入的 userId）', () => {
    const imports = (Reflect.getMetadata('imports', AppModule) ??
      []) as unknown[];
    const auth = imports.indexOf(AuthModule);
    const rateLimit = imports.indexOf(RateLimitModule);
    expect(auth).toBeGreaterThanOrEqual(0);
    expect(rateLimit).toBeGreaterThan(auth);
  });

  it('该模块注册 APP_GUARD，并保留默认配额与中文文案', () => {
    const providers = (Reflect.getMetadata('providers', RateLimitModule) ??
      []) as Array<{ provide?: unknown; useClass?: unknown }>;
    expect(providers).toContainEqual({
      provide: APP_GUARD,
      useClass: UserThrottlerGuard,
    });

    // 选项注册在 ThrottlerModule.forRoot 的动态模块里：token 由官方 getOptionsToken() 给出，
    // 不抄内部常量字符串（升级时不会静默失配）
    const imports = (Reflect.getMetadata('imports', RateLimitModule) ??
      []) as Array<{
      providers?: Array<{
        provide?: unknown;
        useValue?: ThrottlerModuleOptions;
      }>;
    }>;
    const options = imports
      .flatMap((entry) => entry.providers ?? [])
      .find((provider) => provider.provide === getOptionsToken())?.useValue;
    expect(options).toMatchObject({
      throttlers: [{ ttl: 60_000, limit: 100 }],
      errorMessage: RATE_LIMIT_MESSAGE,
    });
  });
});

describe('TRUST_PROXY 解析', () => {
  it('未配置 / 非法值一律按「不信任任何转发头」处理', () => {
    expect(resolveTrustProxy(undefined)).toBe(0);
    expect(resolveTrustProxy('')).toBe(0);
    expect(resolveTrustProxy('abc')).toBe(0);
    expect(resolveTrustProxy(-1)).toBe(0);
    expect(resolveTrustProxy(1.5)).toBe(0);
  });

  it('跳数按整数返回（env 取出来是字符串）', () => {
    expect(resolveTrustProxy('1')).toBe(1);
    expect(resolveTrustProxy(2)).toBe(2);
  });
});
