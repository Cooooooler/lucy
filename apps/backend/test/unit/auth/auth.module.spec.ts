import { AuthModule } from '@/auth/auth.module.js';
import { JwtAuthGuard } from '@/auth/jwt-auth.guard.js';
import { RolesGuard } from '@/auth/roles.guard.js';
import { APP_GUARD } from '@nestjs/core';

/**
 * 只钉「顺序」：JwtAuthGuard 必须先执行以填充 request.user，RolesGuard 才有东西可读。
 * 「某 provider 有没有注册」是框架装配自证，e2e 与类型系统已能覆盖，不在此重复。
 */
describe('AuthModule 守卫链', () => {
  it('按顺序注册全局 JwtAuthGuard 与 RolesGuard（前者先填充 request.user）', () => {
    const providers = (Reflect.getMetadata('providers', AuthModule) ??
      []) as Array<{ provide?: unknown; useClass?: unknown }>;
    const guards = providers
      .filter(
        (p) =>
          p?.provide === APP_GUARD &&
          (p.useClass === JwtAuthGuard || p.useClass === RolesGuard),
      )
      .map((p) => p.useClass);
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
  });
});
