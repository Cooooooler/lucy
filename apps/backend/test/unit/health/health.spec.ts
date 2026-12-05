// 按能力组织：本文件覆盖同一能力域下的多个实现。
// 不按源文件一对一拆分，否则测试数量会随源文件数线性膨胀。

import { ShutdownService } from '@/common/shutdown.service.js';
import { HealthCheckService } from '@/health/health-check.service.js';
import { HealthController } from '@/health/health.controller.js';
import { RedisHealthIndicator } from '@/health/redis.health-indicator.js';
import { TypeOrmHealthIndicator } from '@/health/typeorm.health-indicator.js';
import { RedisService } from '@coool/redis-nest';
import {
  HealthIndicatorService,
  HealthCheckService as TerminusHealthCheckService,
} from '@nestjs/terminus';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';

describe('health', () => {
  describe('health-check.service', () => {
    describe('HealthCheckService', () => {
      let service: HealthCheckService;
      let terminus: { check: ReturnType<typeof vi.fn> };

      beforeEach(async () => {
        terminus = { check: vi.fn().mockResolvedValue(undefined) };
        const module = await Test.createTestingModule({
          providers: [
            HealthCheckService,
            {
              provide: TerminusHealthCheckService,
              useValue: terminus,
            },
            { provide: HealthIndicatorService, useValue: {} },
          ],
        }).compile();
        service = module.get(HealthCheckService);
      });

      it('所有指标正常返回 ok', async () => {
        const result = await service.check([
          () => Promise.resolve('db-ok'),
          () => Promise.resolve('redis-ok'),
        ]);
        expect(result).toEqual({ status: 'ok', db: true, redis: true });
      });

      it('指标异常时探测各组件返回 degraded', async () => {
        // 让 terminus.check 抛出异常，触发 catch 分支进行逐个探测
        terminus.check.mockRejectedValueOnce(new Error('terminus failed'));
        const result = await service.check([
          () => Promise.reject(new Error('db down')),
          () => Promise.resolve('redis-ok'),
        ]);
        expect(result).toEqual({ status: 'degraded', db: false, redis: true });
      });

      it('空指标数组返回 ok', async () => {
        const result = await service.check([]);
        expect(result).toEqual({ status: 'ok', db: true, redis: true });
      });

      it('单个指标异常时正确标记', async () => {
        terminus.check.mockRejectedValueOnce(new Error('terminus failed'));
        const result = await service.check([
          () => Promise.reject(new Error('fail')),
        ]);
        expect(result).toEqual({ status: 'degraded', db: false, redis: true });
      });
    });
  });

  describe('health.controller', () => {
    describe('HealthController', () => {
      const dataSource = { query: vi.fn() };
      const redis = { raw: { ping: vi.fn() } };

      beforeEach(() => {
        vi.clearAllMocks();
      });

      async function build(shutdown = false): Promise<HealthController> {
        const module = await Test.createTestingModule({
          controllers: [HealthController],
          providers: [
            { provide: DataSource, useValue: dataSource },
            { provide: RedisService, useValue: redis },
            {
              provide: ShutdownService,
              useValue: { isShutdown: () => shutdown },
            },
            { provide: TerminusHealthCheckService, useValue: {} },
            { provide: HealthIndicatorService, useValue: {} },
            HealthCheckService,
            RedisHealthIndicator,
            TypeOrmHealthIndicator,
          ],
        })
          .overrideProvider(HealthCheckService)
          .useValue({
            check: () =>
              Promise.resolve({ status: 'ok', db: true, redis: true }),
          })
          .compile();
        return module.get(HealthController);
      }

      it('DB 与 Redis 均可用返回 ok', async () => {
        const controller = await build();
        await expect(controller.check()).resolves.toEqual({
          status: 'ok',
          db: true,
          redis: true,
        });
      });

      it('停机期间抛 503', async () => {
        const controller = await build(true);
        await expect(controller.check()).rejects.toThrow('正在停机');
      });

      describe('liveness 存活探针', () => {
        it('进程存活时返回 ok', async () => {
          const controller = await build();
          await expect(controller.liveness()).resolves.toEqual({
            status: 'ok',
            db: true,
            redis: true,
          });
        });

        it('停机期间抛 503', async () => {
          const controller = await build(true);
          await expect(controller.liveness()).rejects.toThrow('正在停机');
        });
      });

      describe('readiness 就绪探针', () => {
        it('DB 与 Redis 均可用返回 ok', async () => {
          const controller = await build();
          await expect(controller.readiness()).resolves.toEqual({
            status: 'ok',
            db: true,
            redis: true,
          });
        });

        it('停机期间抛 503', async () => {
          const controller = await build(true);
          await expect(controller.readiness()).rejects.toThrow('正在停机');
        });
      });
    });
  });

  describe('redis.health-indicator', () => {
    describe('RedisHealthIndicator', () => {
      let indicator: RedisHealthIndicator;
      let indicatorService: { check: ReturnType<typeof vi.fn> };

      beforeEach(async () => {
        const attempt = {
          attempt: vi.fn().mockResolvedValue(undefined),
        };
        indicatorService = {
          check: vi.fn().mockReturnValue(attempt),
        };

        const module = await Test.createTestingModule({
          providers: [
            RedisHealthIndicator,
            { provide: HealthIndicatorService, useValue: indicatorService },
            {
              provide: RedisService,
              useValue: { raw: { ping: vi.fn().mockResolvedValue('PONG') } },
            },
          ],
        }).compile();
        indicator = module.get(RedisHealthIndicator);
      });

      it('调用 isHealthy 时使用 redis key 执行 ping', async () => {
        await indicator.isHealthy();
        expect(indicatorService.check).toHaveBeenCalledWith('redis');
      });

      it('支持自定义 key', async () => {
        await indicator.isHealthy('custom-redis');
        expect(indicatorService.check).toHaveBeenCalledWith('custom-redis');
      });
    });
  });

  describe('typeorm.health-indicator', () => {
    describe('TypeOrmHealthIndicator', () => {
      let indicator: TypeOrmHealthIndicator;
      let indicatorService: { check: ReturnType<typeof vi.fn> };

      beforeEach(async () => {
        const attempt = {
          attempt: vi.fn().mockResolvedValue(undefined),
        };
        indicatorService = {
          check: vi.fn().mockReturnValue(attempt),
        };

        const module = await Test.createTestingModule({
          providers: [
            TypeOrmHealthIndicator,
            { provide: HealthIndicatorService, useValue: indicatorService },
            {
              provide: DataSource,
              useValue: { query: vi.fn().mockResolvedValue(undefined) },
            },
          ],
        }).compile();
        indicator = module.get(TypeOrmHealthIndicator);
      });

      it('调用 isHealthy 时使用 database key 执行查询', async () => {
        await indicator.isHealthy();
        expect(indicatorService.check).toHaveBeenCalledWith('database');
      });

      it('支持自定义 key', async () => {
        await indicator.isHealthy('custom-db');
        expect(indicatorService.check).toHaveBeenCalledWith('custom-db');
      });
    });
  });
});
