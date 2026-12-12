import { AppLogger } from '@/common/app-logger.service.js';
import { serializeErrorForLog } from '@/common/error-format.js';
import {
  genReqId,
  loggerModuleOptions,
  pruneOldLogs,
  resolveLogDir,
} from '@/common/logger-options.js';
import { ShutdownService } from '@/common/shutdown.service.js';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import type { Logger } from 'nestjs-pino';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 各日志级别用独立的 mock 承接，并一并返回：
 * 断言时直接引用这些独立函数，避免 `expect(pino.log)` 这类方法引用触发
 * @typescript-eslint/unbound-method。
 */
function makeLogger(userId: string | null, active = true) {
  const cls = {
    isActive: () => active,
    get: vi.fn().mockReturnValue(userId),
  } as unknown as ClsService;
  const calls = {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    verbose: vi.fn(),
  };
  const pinoLogger = { ...calls } as unknown as Logger;
  return { appLogger: new AppLogger(cls, pinoLogger), ...calls };
}

describe('AppLogger', () => {
  it('log 补齐 CLS 中的 userId，并把 context 作为独立参数交给 pino', () => {
    const { appLogger, log } = makeLogger('u1');
    appLogger.log('kb create', 'KnowledgeService');
    expect(log).toHaveBeenCalledWith('kb create user=u1', 'KnowledgeService');
  });

  it('CLS 未激活时退化为 user=-', () => {
    const { appLogger, log } = makeLogger(null, false);
    appLogger.log('hello');
    expect(log).toHaveBeenCalledWith('hello user=-', undefined);
  });

  it('warn 走 pino warn 并带 userId', () => {
    const { appLogger, warn } = makeLogger('u2');
    appLogger.warn('login failed');
    expect(warn).toHaveBeenCalledWith('login failed user=u2', undefined);
  });

  it('warnWith 把字段作为结构化字段交给 pino，并保留 message 与 userId', () => {
    const { appLogger, warn } = makeLogger('u5');
    appLogger.warnWith(
      { phase: 'stream', err: { type: 'E' } },
      'failed',
      'Svc',
    );
    expect(warn).toHaveBeenCalledWith(
      { phase: 'stream', err: { type: 'E' }, user: 'u5' },
      'failed',
      'Svc',
    );
  });

  it('debugWith 同样携带结构化字段与 userId', () => {
    const { appLogger, debug } = makeLogger('u6');
    appLogger.debugWith({ reason: 'aborted' }, 'send aborted', 'Svc');
    expect(debug).toHaveBeenCalledWith(
      { reason: 'aborted', user: 'u6' },
      'send aborted',
      'Svc',
    );
  });

  it('error 透传 trace 与 context', () => {
    const { appLogger, error } = makeLogger('u3');
    appLogger.error('boom', 'stack-trace', 'Svc');
    expect(error).toHaveBeenCalledWith('boom user=u3', 'stack-trace', 'Svc');
  });

  it('error 无 trace 时不传多余的 undefined 参数', () => {
    const { appLogger, error } = makeLogger('u3');
    appLogger.error('boom', undefined, 'Svc');
    expect(error).toHaveBeenCalledWith('boom user=u3', 'Svc');
  });

  it('debug / verbose 映射到 pino 同名方法', () => {
    const { appLogger, debug, verbose } = makeLogger('u4');
    appLogger.debug('d');
    appLogger.verbose('v');
    expect(debug).toHaveBeenCalledWith('d user=u4', undefined);
    expect(verbose).toHaveBeenCalledWith('v user=u4', undefined);
  });
});

/**
 * `ConfigService.get` 在内部配置取不到键时会**回退读 process.env**；若不隔离宿主环境，
 * 「默认值」断言（level=info、默认日志目录）只在宿主未导出这些键时才成立（本机
 * `export LOG_LEVEL=debug` 即红，CI 干净所以不暴露）。测试前清空、结束后还原。
 */
const LEAKY_KEYS = [
  'NODE_ENV',
  'LOG_LEVEL',
  'LOG_PRETTY',
  'LOG_DIR',
  'LOG_FILE_RETENTION_DAYS',
] as const;
const SAVED_ENV = Object.fromEntries(
  LEAKY_KEYS.map((key) => [key, process.env[key]]),
);

beforeEach(() => {
  for (const key of LEAKY_KEYS) delete process.env[key];
});

afterAll(() => {
  for (const key of LEAKY_KEYS) {
    const value = SAVED_ENV[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const cfg = (env: Record<string, unknown> = {}) => new ConfigService(env);

function mockRes() {
  const headers = new Map<string, string>();
  return {
    setHeader: (name: string, value: string) => headers.set(name, value),
    headers,
  };
}

function mockReq(headers?: Record<string, string>) {
  return { headers: headers ?? {} };
}

function pinoHttpOf(env: Record<string, unknown> = {}) {
  return loggerModuleOptions(cfg(env)).pinoHttp as {
    stream?: unknown;
    transport?: unknown;
    level?: string;
    genReqId?: unknown;
  };
}

describe('loggerModuleOptions', () => {
  it('开发环境（非 production）通过 multistream 输出，不再使用单 transport', () => {
    const pinoHttp = pinoHttpOf({ NODE_ENV: 'development' });
    expect(pinoHttp.transport).toBeUndefined();
    expect(pinoHttp.stream).toBeDefined();
  });

  it('LOG_PRETTY=1 即使在 production 也走 multistream（非单 transport）', () => {
    const pinoHttp = pinoHttpOf({ NODE_ENV: 'production', LOG_PRETTY: '1' });
    expect(pinoHttp.transport).toBeUndefined();
    expect(pinoHttp.stream).toBeDefined();
  });

  it("LOG_PRETTY='true' 同样视为开启（兼容既有写法）", () => {
    const pinoHttp = pinoHttpOf({ NODE_ENV: 'production', LOG_PRETTY: 'true' });
    expect(pinoHttp.stream).toBeDefined();
  });

  it('production 且未设 LOG_PRETTY 时仍走 stream（纯 JSON 输出）', () => {
    const pinoHttp = pinoHttpOf({ NODE_ENV: 'production' });
    expect(pinoHttp.transport).toBeUndefined();
    expect(pinoHttp.stream).toBeDefined();
  });

  it('LOG_LEVEL 生效，默认 info（经 ConfigService，不再直读 process.env）', () => {
    expect(pinoHttpOf({ LOG_LEVEL: 'debug' }).level).toBe('debug');
    expect(pinoHttpOf({}).level).toBe('info');
  });

  it('genReqId 透传请求头 x-request-id 并回写响应头', () => {
    const res = mockRes();
    const id = genReqId(mockReq({ 'x-request-id': 'trace-abc' }), res);
    expect(id).toBe('trace-abc');
    expect(res.headers.get('x-request-id')).toBe('trace-abc');
  });

  it('genReqId 透传 x-trace-id 并回写响应头（traceId 链路追踪）', () => {
    const res = mockRes();
    const id = genReqId(mockReq({ 'x-trace-id': 'trace-xyz' }), res);
    expect(id).toBe('trace-xyz');
    expect(res.headers.get('x-request-id')).toBe('trace-xyz');
  });

  it('genReqId 无请求头时生成 UUID 并回写响应头', () => {
    const res = mockRes();
    const id = genReqId(mockReq(), res);
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(res.headers.get('x-request-id')).toBe(id);
  });

  it('genReqId 空白请求头视为缺失并生成 UUID', () => {
    const res = mockRes();
    const id = genReqId(mockReq({ 'x-request-id': '   ' }), res);
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(res.headers.get('x-request-id')).toBe(id);
  });

  it('genReqId 空白 x-request-id 不遮盖有效 x-trace-id', () => {
    const res = mockRes();
    const id = genReqId(
      mockReq({ 'x-request-id': '   ', 'x-trace-id': 'trace-abc' }),
      res,
    );
    expect(id).toBe('trace-abc');
    expect(res.headers.get('x-request-id')).toBe('trace-abc');
  });

  it('genReqId 优先取有效 x-request-id（先于 x-trace-id）', () => {
    const res = mockRes();
    const id = genReqId(
      mockReq({ 'x-request-id': 'req-1', 'x-trace-id': 'trace-1' }),
      res,
    );
    expect(id).toBe('req-1');
  });

  it('注册白名单 err 序列化器（防止 SQL/绑定参数/响应体进日志）', () => {
    const opts = loggerModuleOptions(cfg({ NODE_ENV: 'production' }));
    expect(opts.pinoHttp).toMatchObject({
      serializers: { err: serializeErrorForLog },
    });
  });

  it('req 序列化器剥掉 url 的查询串，且不输出 req.query/req.params', () => {
    const opts = loggerModuleOptions(cfg({ NODE_ENV: 'production' }));
    // 默认 pino.stdSerializers.req 在 Express 下会带上 req.query：模型 baseUrl 走查询参数时
    // 用户填的地址（可能含 userinfo / token）就落在这里，而 redact 认不出字符串内的凭证
    const serialize = (
      opts.pinoHttp as { serializers: { req: (r: unknown) => unknown } }
    ).serializers.req;
    const req = {
      id: 'req-1',
      method: 'GET',
      url: '/v1/model-providers/ollama-models?baseUrl=http%3A%2F%2Fu%3Ap%40h',
      query: { baseUrl: 'http://u:p@h?token=abc' },
      params: {},
      headers: { authorization: 'Bearer secret' },
      // pino 从 socket 上取来源地址
      socket: { remoteAddress: '127.0.0.1', remotePort: 5000 },
    };

    const serialized = serialize(req) as Record<string, unknown>;
    expect(serialized.url).toBe('/v1/model-providers/ollama-models');
    expect(serialized).not.toHaveProperty('query');
    expect(serialized).not.toHaveProperty('params');
    // 排查依据（来源 IP / header）仍保留，凭据交给 redact
    expect(serialized.remoteAddress).toBe('127.0.0.1');
    expect(serialized).toHaveProperty('headers');
    expect(JSON.stringify(serialized)).not.toContain('token=abc');
  });

  it('redact 脱敏敏感路径，renameContext 为 context', () => {
    const opts = loggerModuleOptions(cfg({ NODE_ENV: 'production' }));
    expect(opts.pinoHttp).toMatchObject({
      redact: {
        censor: '[REDACTED]',
        paths: expect.arrayContaining([
          'req.headers.authorization',
          'req.headers.cookie',
          '*.accessToken',
          '*.token',
        ]) as string[],
      },
    });
    expect(opts.renameContext).toBe('context');
  });

  it('resolveLogDir 默认指向 apps/backend/logs，可用 LOG_DIR 覆盖', () => {
    expect(resolveLogDir(cfg({}))).toMatch(
      /apps.backend.logs|apps[/\\]backend[/\\]logs/,
    );
    expect(resolveLogDir(cfg({ LOG_DIR: '/tmp/custom-logs' }))).toBe(
      '/tmp/custom-logs',
    );
  });

  it('pruneOldLogs 只删除超期日志文件，保留近期与非日志文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logs-'));
    const oldDay = new Date(Date.now() - 10 * 86400_000);
    const oldName = `backend-${oldDay.getFullYear()}-${String(oldDay.getMonth() + 1).padStart(2, '0')}-${String(oldDay.getDate()).padStart(2, '0')}.log`;
    const recentName = `backend-${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}.log`;
    writeFileSync(join(dir, oldName), 'old');
    writeFileSync(join(dir, recentName), 'recent');
    writeFileSync(join(dir, 'other.txt'), 'keep');
    pruneOldLogs(dir, 7);
    expect(existsSync(join(dir, oldName))).toBe(false);
    expect(existsSync(join(dir, recentName))).toBe(true);
    expect(existsSync(join(dir, 'other.txt'))).toBe(true);
  });
});

describe('ShutdownService', () => {
  const loggerMock = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const logger = loggerMock as unknown as AppLogger;

  let service: ShutdownService;

  const buildService = async (
    env: Record<string, unknown> = {},
  ): Promise<ShutdownService> => {
    const module = await Test.createTestingModule({
      providers: [
        ShutdownService,
        {
          provide: ConfigService,
          useValue: new ConfigService({ SHUTDOWN_GRACE_MS: 15000, ...env }),
        },
        { provide: AppLogger, useValue: logger },
      ],
    }).compile();
    return module.get(ShutdownService);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    service = await buildService();
  });

  it('初始状态未停机', () => {
    expect(service.isShutdown()).toBe(false);
  });

  it('调用 startShutdown 后返回 true', () => {
    service.startShutdown();
    expect(service.isShutdown()).toBe(true);
  });

  it('beforeApplicationShutdown：置停机位并武装兜底强退，超宽限期后强制退出', () => {
    vi.useFakeTimers();
    try {
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);

      service.beforeApplicationShutdown();

      expect(service.isShutdown()).toBe(true);
      expect(exit).not.toHaveBeenCalled();

      vi.advanceTimersByTime(15000);

      expect(loggerMock.error).toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('onApplicationShutdown：撤销兜底定时器，成功停机不再被强退', () => {
    vi.useFakeTimers();
    try {
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);

      service.beforeApplicationShutdown();
      // 停机生命周期走完（服务器已 dispose）
      service.onApplicationShutdown();

      expect(service.isShutdown()).toBe(true);
      vi.advanceTimersByTime(60000);
      expect(exit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('宽限期取自 SHUTDOWN_GRACE_MS', async () => {
    vi.useFakeTimers();
    try {
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      service = await buildService({ SHUTDOWN_GRACE_MS: 2000 });

      service.beforeApplicationShutdown();
      vi.advanceTimersByTime(1999);
      expect(exit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
