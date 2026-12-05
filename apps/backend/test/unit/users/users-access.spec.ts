// 按能力组织：本文件覆盖同一能力域下的多个实现。
// 不按源文件一对一拆分，否则测试数量会随源文件数线性膨胀。

import { AppLogger } from '@/common/app-logger.service.js';
import type { CurrentUserPayload } from '@/common/decorators/current-user.decorator.js';
import { UserRole } from '@/common/roles.js';
import { NORMALIZE_EMAIL_TRIM_CHARS } from '@/db/migrations/1793491200000-NormalizeUserEmailCase.js';
import { UserAccessService } from '@/users/user-access.service.js';
import {
  EMAIL_TRIM_CHARS_SQL,
  USER_EMAIL_NORMALIZED_CHECK,
} from '@/users/user-email.constraint.js';
import { UsersController } from '@/users/users.controller.js';
import type { UsersRepository } from '@/users/users.repository.js';
import { UsersService } from '@/users/users.service.js';
import type { RedisService } from '@coool/redis-nest';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { readFileSync, readdirSync } from 'node:fs';

describe('users-access', () => {
  describe('user-access.service', () => {
    describe('UserAccessService', () => {
      const usersRepo = { findAccessById: vi.fn() };
      const redis = { getJson: vi.fn(), setJson: vi.fn(), del: vi.fn() };
      const logger = { warn: vi.fn() };

      function build(ttl = 30): UserAccessService {
        return new UserAccessService(
          usersRepo as unknown as UsersRepository,
          redis as unknown as RedisService,
          new ConfigService({ USER_STATUS_CACHE_TTL_SECONDS: ttl }),
          logger as unknown as AppLogger,
        );
      }

      beforeEach(() => vi.clearAllMocks());

      it('缓存命中直接返回，不查库', async () => {
        redis.getJson.mockResolvedValue({ status: 1, role: UserRole.Admin });
        await expect(build().getAccess('u1')).resolves.toEqual({
          status: 1,
          role: UserRole.Admin,
        });
        expect(usersRepo.findAccessById).not.toHaveBeenCalled();
      });

      it('缓存未命中回源查库，并写入带 TTL 的缓存', async () => {
        redis.getJson.mockResolvedValue(null);
        usersRepo.findAccessById.mockResolvedValue({
          status: 1,
          role: UserRole.User,
        });
        await expect(build(60).getAccess('u1')).resolves.toEqual({
          status: 1,
          role: UserRole.User,
        });
        expect(usersRepo.findAccessById).toHaveBeenCalledWith('u1');
        expect(redis.setJson).toHaveBeenCalledWith(
          'auth:user-access:u1',
          {
            status: 1,
            role: UserRole.User,
          },
          60,
        );
      });

      it('用户不存在时返回 status=0 并缓存，避免每次请求都回源', async () => {
        redis.getJson.mockResolvedValue(null);
        usersRepo.findAccessById.mockResolvedValue(null);
        await expect(build().getAccess('u1')).resolves.toEqual({
          status: 0,
          role: UserRole.User,
        });
        expect(redis.setJson).toHaveBeenCalledWith(
          'auth:user-access:u1',
          { status: 0, role: UserRole.User },
          30,
        );
      });

      it('缓存结构不符（如历史遗留的非对象值）视为未命中并回源', async () => {
        redis.getJson.mockResolvedValue(1);
        usersRepo.findAccessById.mockResolvedValue({
          status: 1,
          role: UserRole.User,
        });
        await expect(build().getAccess('u1')).resolves.toEqual({
          status: 1,
          role: UserRole.User,
        });
        expect(usersRepo.findAccessById).toHaveBeenCalledWith('u1');
      });

      it('Redis 读失败时回退查库且不抛错', async () => {
        redis.getJson.mockRejectedValue(new Error('redis down'));
        usersRepo.findAccessById.mockResolvedValue({
          status: 1,
          role: UserRole.User,
        });
        await expect(build().getAccess('u1')).resolves.toEqual({
          status: 1,
          role: UserRole.User,
        });
        expect(logger.warn).toHaveBeenCalled();
      });

      it('缓存写失败不影响判定结果', async () => {
        redis.getJson.mockResolvedValue(null);
        usersRepo.findAccessById.mockResolvedValue({
          status: 1,
          role: UserRole.User,
        });
        redis.setJson.mockRejectedValue(new Error('redis down'));
        await expect(build().getAccess('u1')).resolves.toEqual({
          status: 1,
          role: UserRole.User,
        });
      });

      it('invalidate 删除对应 key', async () => {
        await build().invalidate('u1');
        expect(redis.del).toHaveBeenCalledWith('auth:user-access:u1');
      });

      it('invalidate 失败时吞掉异常并告警', async () => {
        redis.del.mockRejectedValue(new Error('redis down'));
        await expect(build().invalidate('u1')).resolves.toBeUndefined();
        expect(logger.warn).toHaveBeenCalled();
      });
    });
  });

  describe('user-email.constraint', () => {
    // 测试位于 test/unit/users，迁移仍在 src/db/migrations
    const MIGRATIONS_DIR = new URL(
      '../../../src/db/migrations/',
      import.meta.url,
    );

    /** 最新一条 CHECK 迁移（文件名带时间戳，按名排序即时间序） */
    function latestCheckMigrationFile(): string {
      const file = readdirSync(MIGRATIONS_DIR)
        .filter((name) => name.includes('AddUserEmailNormalizedCheck'))
        .sort()
        .at(-1);
      if (!file) throw new Error('未找到 AddUserEmailNormalizedCheck 迁移');
      return file;
    }

    describe('users.email 的 schema 约束', () => {
      it('CHECK 表达式使用完整的归一空白字符集', () => {
        expect(USER_EMAIL_NORMALIZED_CHECK).toBe(
          `"email" = btrim(lower("email"), E'${EMAIL_TRIM_CHARS_SQL}')`,
        );
      });

      it('归一迁移内联的字符集与运行时常量一致', () => {
        expect(NORMALIZE_EMAIL_TRIM_CHARS).toBe(EMAIL_TRIM_CHARS_SQL);
      });

      // 真正进库的是 CHECK 迁移里的 DDL，而不是实体上的模板字符串：
      // 只断言实体模板等于自身是恒为真的，必须核对迁移文件的实际字面量。
      it('CHECK 迁移的真实 DDL 与运行时字符集一致', () => {
        const sql = readFileSync(
          new URL(latestCheckMigrationFile(), MIGRATIONS_DIR),
          'utf8',
        );
        // 迁移源码里的 E'' 反斜杠是双写的：把运行时单反斜杠再转义一次后比对
        const escaped = EMAIL_TRIM_CHARS_SQL.replaceAll('\\', '\\\\');
        expect(sql).toContain(`E'${escaped}'`);
      });
    });
  });

  describe('users.controller', () => {
    /**
     * 这里钉的不是「参数被转交」，而是控制器把 `CurrentUserPayload` 收窄成
     * `ActorContext`（`{ userId, role }`）这一步转换。
     *
     * e2e 只覆盖了 `GET /users` 与 `PATCH /users/:id/role`；其余三个端点若漏传 `role`
     * （或整对象透传），service 的层级校验会 fail-closed 成 403 / 空列表，且现有
     * service 单测（直接构造 actor）与 e2e 都不会失败——所以这条映射需要单测守着。
     *
     * audit-allow: delegation-only —— 断言的是身份收窄（转换），不是原样透传。
     */
    describe('UsersController 身份映射', () => {
      const service = {
        getDetail: vi.fn(),
        updateStatus: vi.fn(),
        remove: vi.fn(),
      };
      let controller: UsersController;

      const user: CurrentUserPayload = {
        userId: 'admin1',
        jti: 'j',
        role: UserRole.Admin,
      };
      const actor = { userId: 'admin1', role: UserRole.Admin };

      beforeEach(async () => {
        vi.clearAllMocks();
        const moduleRef = await Test.createTestingModule({
          controllers: [UsersController],
          providers: [{ provide: UsersService, useValue: service }],
        }).compile();
        controller = moduleRef.get(UsersController);
      });

      it('get 把身份收窄成 { userId, role }', async () => {
        await controller.get(user, 'u1');
        expect(service.getDetail).toHaveBeenCalledWith(actor, 'u1');
      });

      it('updateStatus 把身份收窄成 { userId, role }', async () => {
        await controller.updateStatus(user, 'u1', { status: 0 });
        expect(service.updateStatus).toHaveBeenCalledWith(actor, 'u1', 0);
      });

      it('remove 把身份收窄成 { userId, role }', async () => {
        await controller.remove(user, 'u1');
        expect(service.remove).toHaveBeenCalledWith(actor, 'u1');
      });
    });
  });
});
