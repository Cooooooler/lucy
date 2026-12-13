import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { RATE_LIMIT_MESSAGE } from './messages.js';
import { UserThrottlerGuard } from './user-throttler.guard.js';

/**
 * 限流（ThrottlerModule + 全局限流守卫）。单独成模块而不是并入 CommonModule，
 * 是因为**注册位置就是顺序契约**：
 *
 * - 分桶键要读认证后写入 CLS 的 userId，所以限流守卫必须排在 AuthModule 的
 *   JwtAuthGuard / RolesGuard 之后；
 * - Nest 的全局守卫顺序 = 各模块的扫描顺序（scanner 按模块图顺序 addGlobalGuard），
 *   而 CommonModule 被 AuthModule / UsersModule 等广泛导入，它的先后由别人决定。
 *
 * 因此注册点单独拎出来，`app.module.ts` 里 imports 的相对位置成为这条顺序的唯一出处，
 * 由 test/unit/common/rate-limit.spec.ts 钉住，并由 test/e2e/request-limits.e2e-spec.ts
 * 验证真实后果（同一 IP、不同用户不共享配额）。
 */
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
