import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  ThrottlerModule,
  ThrottlerStorageService,
  getStorageToken,
} from '@nestjs/throttler';
import { IpBurstThrottlerGuard } from './ip-burst-throttler.guard.js';
import { RATE_LIMIT_MESSAGE } from './messages.js';
import { UserThrottlerGuard } from './user-throttler.guard.js';

/**
 * 限流分两层，两个模块各自承担一层，**注册位置就是顺序契约**（Nest 的全局守卫顺序
 * = 模块扫描顺序，见 scanner 的 addGlobalGuard）：
 *
 * 1. `IpBurstRateLimitModule`（认证前，只按 IP）：给「认证失败 / 越权」这类不会进入
 *    第二层的请求留一个洪泛上界。它自带一份 storage 与命名限流器 `ip`，不读 @Throttle
 *    的 `default` 覆盖，所以不会与第二层的细配额互相顶掉。
 * 2. `RateLimitModule`（认证后，按 userId）：分桶键读 JwtAuthGuard 写入 CLS 的身份，
 *    所以必须排在 AuthModule 之后。正因为它读身份，认证失败的请求到不了这里，
 *    上界只能由第一层给。
 *
 * 第一层挂在 CommonModule（早于 AuthModule）；第二层由 app.module.ts 紧跟 AuthModule 导入。
 * 顺序由 test/unit/common/rate-limit.spec.ts 钉住，并由 request-limits e2e 验证真实后果。
 */
@Module({
  providers: [
    // 自建一份 storage：ThrottlerModule 带 @Global，第二份 forRoot 会与按用户那层抢同一份
    // THROTTLER_OPTIONS/Storage（见 ip-burst-throttler.guard.ts 的说明）。
    // 按官方 token 提供而不是直接绑类：将来换 Redis 版 ThrottlerStorage（多实例部署时每个
    // Pod 各算一份配额，洪泛上界会随 Pod 数放大）只需改这一行
    { provide: getStorageToken(), useClass: ThrottlerStorageService },
    { provide: APP_GUARD, useClass: IpBurstThrottlerGuard },
  ],
})
export class IpBurstRateLimitModule {}

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 100 }],
      // 限流默认 message 是英文 `ThrottlerException: Too Many Requests`，
      // 前端只展示后端文案，所以这里就给出可读中文（与 429 兜底同源）。
      errorMessage: RATE_LIMIT_MESSAGE,
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: UserThrottlerGuard }],
})
export class RateLimitModule {}
