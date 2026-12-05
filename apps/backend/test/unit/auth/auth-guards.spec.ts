// 按能力组织：本文件覆盖同一能力域下的多个实现。
// 不按源文件一对一拆分，否则测试数量会随源文件数线性膨胀。

import { isEmailAccount } from '@/auth/account.js';
import { AuthModule } from '@/auth/auth.module.js';
import { JwtAuthGuard } from '@/auth/jwt-auth.guard.js';
import { JwtStrategy } from '@/auth/jwt.strategy.js';
import { RolesGuard } from '@/auth/roles.guard.js';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator.js';
import { UserRole } from '@/common/roles.js';
import { DenylistService } from '@/redis/denylist.service.js';
import { UserAccessService } from '@/users/user-access.service.js';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import { APP_GUARD } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';

describe('auth-guards', () => {
  describe('jwt-auth.guard', () => {
    describe('JwtAuthGuard', () => {
      const context = {
        getHandler: vi.fn(),
        getClass: vi.fn(),
      } as unknown as ExecutionContext;

      // AuthGuard('jwt') 返回的匿名父类原型，其 canActivate 即 super.canActivate
      const superProto = Object.getPrototypeOf(JwtAuthGuard.prototype) as {
        canActivate: (...args: unknown[]) => unknown;
      };

      afterEach(() => {
        vi.restoreAllMocks();
      });

      function makeGuard(isPublic: boolean | undefined) {
        const getAllAndOverride = vi.fn().mockReturnValue(isPublic);
        const reflector = { getAllAndOverride } as unknown as Reflector;
        const cls = {
          isActive: () => false,
          set: vi.fn(),
        } as unknown as ClsService;
        return { guard: new JwtAuthGuard(reflector, cls), getAllAndOverride };
      }

      it('isPublic 为 true 时直接放行且不委托 super', () => {
        const { guard, getAllAndOverride } = makeGuard(true);
        const superSpy = vi.spyOn(superProto, 'canActivate');
        expect(guard.canActivate(context)).toBe(true);
        expect(getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, [
          context.getHandler(),
          context.getClass(),
        ]);
        expect(superSpy).not.toHaveBeenCalled();
      });

      it('isPublic 为 false 时委托 super.canActivate', () => {
        const { guard, getAllAndOverride } = makeGuard(false);
        const superSpy = vi
          .spyOn(superProto, 'canActivate')
          .mockReturnValue('delegated');
        expect(guard.canActivate(context)).toBe('delegated');
        expect(getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, [
          context.getHandler(),
          context.getClass(),
        ]);
        expect(superSpy).toHaveBeenCalledWith(context);
      });

      it('未声明 isPublic（undefined）时同样委托 super.canActivate', () => {
        const { guard } = makeGuard(undefined);
        const superSpy = vi
          .spyOn(superProto, 'canActivate')
          .mockReturnValue(true);
        expect(guard.canActivate(context)).toBe(true);
        expect(superSpy).toHaveBeenCalledWith(context);
      });

      it('handleRequest 把 userId 写入 CLS（CLS 激活时）', () => {
        const set = vi.fn();
        const cls = { isActive: () => true, set } as unknown as ClsService;
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          cls,
        );
        // handleRequest 内部调 super.handleRequest（passport 父类）：mock 父原型而非自身
        const superProto = Object.getPrototypeOf(
          JwtAuthGuard.prototype,
        ) as Record<string, (...args: unknown[]) => unknown>;
        const orig = superProto['handleRequest'];
        superProto['handleRequest'] = () => ({ userId: 'u1', jti: 'j1' });
        try {
          const result = guard.handleRequest(
            null,
            { userId: 'u1' },
            null,
            context,
          );
          expect(result).toEqual({ userId: 'u1', jti: 'j1' });
          expect(set).toHaveBeenCalledWith('userId', 'u1');
        } finally {
          superProto['handleRequest'] = orig;
        }
      });

      it('无 user 时交给 super 抛默认 401，守卫不自行改写文案', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        expect(() =>
          guard.handleRequest(null, null, null, context),
        ).toThrowError(UnauthorizedException);
        // 默认英文串的中文化统一由 AllExceptionsFilter 负责（见 readableErrorMessage 的用例）
        expect(() =>
          guard.handleRequest(null, null, null, context),
        ).toThrowError('Unauthorized');
      });

      it('err 为非 Error 值（passport 契约之外）时收成中文 401', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        expect(() =>
          guard.handleRequest('boom', null, null, context),
        ).toThrowError(new UnauthorizedException('未登录或登录已过期'));
      });

      it('validate 抛出的业务中文异常原样透出', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        const business = new UnauthorizedException('令牌已失效');
        expect(() =>
          guard.handleRequest(business, null, null, context),
        ).toThrowError(business);
      });

      it('err 非 HttpException（如 Redis/DB 故障）原样抛出，交给过滤器兜底 500', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        const boom = new Error('boom');
        try {
          guard.handleRequest(boom, null, null, context);
          expect.unreachable();
        } catch (err) {
          // 同一对象透出：业务码/日志由 AllExceptionsFilter 统一给 50000 + 上下文
          expect(err).toBe(boom);
        }
      });

      it('validate 抛出的 403 原样透出（不降级成 401）', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        const forbidden = new ForbiddenException('账号不可用');
        try {
          guard.handleRequest(forbidden, null, null, context);
          expect.unreachable();
        } catch (err) {
          expect(err).toBe(forbidden);
        }
      });

      it('passport 默认英文 Unauthorized 原样透出，交给全局过滤器归一', () => {
        const guard = new JwtAuthGuard(
          { getAllAndOverride: vi.fn() } as unknown as Reflector,
          { isActive: () => false } as unknown as ClsService,
        );
        const original = new UnauthorizedException();
        try {
          guard.handleRequest(original, null, null, context);
          expect.unreachable();
        } catch (err) {
          // 同一对象透出：守卫不再保留第二份「默认英文 → 中文」实现
          expect(err).toBe(original);
          expect((err as UnauthorizedException).message).toBe('Unauthorized');
        }
      });
    });
  });

  describe('jwt.strategy', () => {
    describe('JwtStrategy', () => {
      const userAccessMock = { getAccess: vi.fn() };
      const userAccess = userAccessMock as unknown as UserAccessService;

      const build = (isDenied: boolean) =>
        new JwtStrategy(
          new ConfigService({ JWT_SECRET: 'secret' }),
          {
            isDenied: vi.fn().mockResolvedValue(isDenied),
          } as unknown as DenylistService,
          userAccess,
        );

      beforeEach(() => {
        vi.clearAllMocks();
        userAccessMock.getAccess.mockResolvedValue({
          status: 1,
          role: UserRole.User,
        });
      });

      it('黑名单中的 jti 抛 UnauthorizedException，且不查用户访问快照', async () => {
        await expect(
          build(true).validate({ sub: '1', jti: 'bad' }),
        ).rejects.toThrow(UnauthorizedException);
        expect(userAccessMock.getAccess).not.toHaveBeenCalled();
      });

      it('正常 jti 返回 userId、jti 与 role', async () => {
        await expect(
          build(false).validate({ sub: '1', jti: 'ok' }),
        ).resolves.toEqual({ userId: '1', jti: 'ok', role: UserRole.User });
        expect(userAccessMock.getAccess).toHaveBeenCalledWith('1');
      });

      it('admin 角色透传到返回值', async () => {
        userAccessMock.getAccess.mockResolvedValue({
          status: 1,
          role: UserRole.Admin,
        });
        await expect(
          build(false).validate({ sub: '1', jti: 'ok' }),
        ).resolves.toEqual({ userId: '1', jti: 'ok', role: UserRole.Admin });
      });

      it('用户不存在或已禁用抛 UnauthorizedException', async () => {
        userAccessMock.getAccess.mockResolvedValue({
          status: 0,
          role: UserRole.User,
        });
        await expect(
          build(false).validate({ sub: '1', jti: 'ok' }),
        ).rejects.toThrow(UnauthorizedException);
      });
    });
  });

  describe('roles.guard', () => {
    describe('RolesGuard', () => {
      const reflectorMock = { getAllAndOverride: vi.fn() };
      const guard = new RolesGuard(reflectorMock as unknown as Reflector);

      const context = (user?: unknown): ExecutionContext =>
        ({
          switchToHttp: () => ({ getRequest: () => ({ user }) }),
          getHandler: () => ({}),
          getClass: () => ({}),
        }) as unknown as ExecutionContext;

      const required = (roles: string[]): void => {
        reflectorMock.getAllAndOverride.mockReturnValue(roles);
      };

      beforeEach(() => vi.clearAllMocks());

      it('未标注 @Roles 的路由直接放行', () => {
        required(undefined as never);
        expect(guard.canActivate(context(undefined))).toBe(true);
      });

      it('@Roles 为空数组时放行', () => {
        required([]);
        expect(guard.canActivate(context(undefined))).toBe(true);
      });

      it('角色精确匹配时放行', () => {
        required([UserRole.Admin]);
        expect(guard.canActivate(context({ role: UserRole.Admin }))).toBe(true);
      });

      it('级别更高的角色满足较低要求（superadmin 通过 @Roles(Admin)）', () => {
        required([UserRole.Admin]);
        expect(guard.canActivate(context({ role: UserRole.SuperAdmin }))).toBe(
          true,
        );
      });

      it('级别不足的角色被拒绝（admin 不满足 @Roles(SuperAdmin)）', () => {
        required([UserRole.SuperAdmin]);
        expect(() =>
          guard.canActivate(context({ role: UserRole.Admin })),
        ).toThrow(ForbiddenException);
      });

      it('普通用户不满足 @Roles(Admin)', () => {
        required([UserRole.Admin]);
        expect(() =>
          guard.canActivate(context({ role: UserRole.User })),
        ).toThrow(ForbiddenException);
      });

      it('request.user 缺失时 fail-closed 抛 ForbiddenException', () => {
        required([UserRole.Admin]);
        expect(() => guard.canActivate(context(undefined))).toThrow(
          ForbiddenException,
        );
      });

      it('操作者角色未知时 fail-closed 抛 ForbiddenException', () => {
        required([UserRole.User]);
        expect(() => guard.canActivate(context({ role: 'ghost' }))).toThrow(
          ForbiddenException,
        );
      });

      it('@Roles 出现无法识别的角色时 fail-closed，即便操作者是 superadmin', () => {
        required(['administrator']);
        expect(() =>
          guard.canActivate(context({ role: UserRole.SuperAdmin })),
        ).toThrow(ForbiddenException);
      });

      it('@Roles 同时含合法与非法角色时仍 fail-closed', () => {
        required([UserRole.Admin, 'typo']);
        expect(() =>
          guard.canActivate(context({ role: UserRole.SuperAdmin })),
        ).toThrow(ForbiddenException);
      });
    });
  });

  describe('auth.module', () => {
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
  });

  describe('account', () => {
    describe('isEmailAccount', () => {
      it.each([
        ['alice@example.com', true],
        ['alice', false],
        ['alice@team', true],
      ])('%s → %s', (account, expected) => {
        expect(isEmailAccount(account)).toBe(expected);
      });
    });
  });
});
