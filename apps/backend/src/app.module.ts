import { FileModule } from '@coool/file-nest';
import { RedisModule } from '@coool/redis-nest';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoggerModule } from 'nestjs-pino';
import { AiModule } from './ai/ai.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { CommonModule } from './common/common.module.js';
import { envValidationSchema } from './common/env-validation.schema.js';
import { loggerModuleOptions } from './common/logger-options.js';
import { RateLimitModule } from './common/rate-limit.module.js';
import { HealthModule } from './health/health.module.js';
import { KnowledgeModule } from './knowledge/knowledge.module.js';
import { ModelProviderModule } from './model-provider/model-provider.module.js';
import { UsersModule } from './users/users.module.js';

/** 从 ConfigService 读取 Redis 连接配置（提取为纯函数便于单测；端口强制 Number，因 ConfigService 可能返回字符串） */
export function redisModuleOptions(config: ConfigService) {
  return {
    type: 'standalone' as const,
    host: config.get<string>('REDIS_HOST', '127.0.0.1'),
    port: Number(config.get<number>('REDIS_PORT', 6379)),
  };
}

/** 从 ConfigService 读取文件存储配置（提取为纯函数便于单测） */
export function fileModuleOptions(config: ConfigService) {
  return {
    dir: config.get<string>('UPLOAD_DIR', 'uploads'),
    storage: config.get<string>('FILE_STORAGE', 'local'),
  };
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
    }),
    // 经 forRootAsync 延迟到 DI 期用 ConfigService 构建：日志配置与 env schema 的校验同源，
    // 不再依赖「ConfigModule 先被求值并把校验结果写回 process.env」这一隐式顺序
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => loggerModuleOptions(config),
    }),
    CommonModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', '127.0.0.1'),
        port: config.get<number>('DB_PORT', 5432),
        username: config.get<string>('DB_USER', 'postgres'),
        password: config.get<string>('DB_PASSWORD', 'postgres'),
        database: config.get<string>('DB_NAME', 'lucy'),
        autoLoadEntities: true,
        // 结构由迁移负责（synchronize: false）；下面两项必须与 src/db/data-source.ts 一致，
        // 否则 migration:generate 产出的 DDL 会与运行时实体不一致（uuid 默认值退化成
        // 依赖 uuid-ossp 扩展的 uuid_generate_v4()）
        synchronize: false,
        uuidExtension: 'pgcrypto',
        installExtensions: false,
        // DB 侧上界：客户端 TimeoutInterceptor 只能让**请求**超时返回，杀不掉仍在跑的查询
        // （服务端早断、连接与数据被后台查询继续占用）。这两项交给 Postgres 自行中止，
        // 与读超时同量级；0 表示不限。CLI 迁移连接（db/data-source.ts）刻意不设，避免长 ALTER 被中断。
        extra: {
          statement_timeout: Number(
            config.getOrThrow<number>('DB_STATEMENT_TIMEOUT_MS'),
          ),
          idle_in_transaction_session_timeout: Number(
            config.getOrThrow<number>('DB_IDLE_TX_TIMEOUT_MS'),
          ),
        },
      }),
    }),
    UsersModule,
    RedisModule.forRootAsync({
      inject: [ConfigService],
      useFactory: redisModuleOptions,
    }),
    AuthModule,
    // 顺序即契约：限流守卫按已登录用户分桶，必须排在 AuthModule 注册的
    // JwtAuthGuard / RolesGuard 之后（全局守卫顺序 = 模块扫描顺序，详见 rate-limit.module.ts）
    RateLimitModule,
    AiModule,
    FileModule.forRootAsync({
      inject: [ConfigService],
      useFactory: fileModuleOptions,
    }),
    KnowledgeModule,
    ModelProviderModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
