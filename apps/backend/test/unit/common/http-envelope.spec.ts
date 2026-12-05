import { AppLogger } from '@/common/app-logger.service.js';
import {
  SUCCESS_MESSAGE_KEY,
  type SuccessMessageResolver,
} from '@/common/decorators/success-message.decorator.js';
import {
  AllExceptionsFilter,
  readableErrorMessage,
} from '@/common/filters/all-exceptions.filter.js';
import {
  ApiResponseInterceptor,
  defaultSuccessMessage,
} from '@/common/interceptors/api-response.interceptor.js';
import { TimeoutInterceptor } from '@/common/interceptors/timeout.interceptor.js';
import { SSE_METADATA } from '@/common/sse-metadata.js';
import { ErrorCode } from '@lucy/shared';
import {
  type ArgumentsHost,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import {
  Observable,
  firstValueFrom,
  lastValueFrom,
  of,
  throwError,
} from 'rxjs';

function makeCtx(
  handler: (...args: unknown[]) => unknown,
  method = 'GET',
  body: unknown = undefined,
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Object,
    switchToHttp: () => ({
      getRequest: () => ({ method, body }),
    }),
  } as unknown as ExecutionContext;
}

describe('ApiResponseInterceptor', () => {
  // 注入 AppLogger（拦截器构造依赖它）：warn 是「文案静默出错」的唯一信号源，
  // 走 AppLogger 才能带上 CLS 的 user=/pino 的 reqId=。
  // warn 单独持有引用再断言，避免写 `logger.warn`（unbound-method 规则）
  const warn = vi.fn();
  const logger = {
    log: vi.fn(),
    warn,
    error: vi.fn(),
    debug: vi.fn(),
    verbose: vi.fn(),
  } as unknown as AppLogger;
  const interceptor = new ApiResponseInterceptor(logger);
  const next = { handle: () => of({ hello: 'world' }) } as never;

  it('未标注的 GET 裹为 {code:0, message:"ok", data}', async () => {
    const result: unknown = await firstValueFrom(
      interceptor.intercept(
        makeCtx(() => {}),
        next,
      ),
    );
    expect(result).toEqual({
      code: 0,
      message: 'ok',
      data: { hello: 'world' },
    });
  });

  it.each([
    ['POST', '操作成功'],
    ['PATCH', '更新成功'],
    ['PUT', '更新成功'],
    ['DELETE', '删除成功'],
  ])('未标注的 %s 按方法兜底为「%s」', async (method, message) => {
    const result = (await firstValueFrom(
      interceptor.intercept(
        makeCtx(() => {}, method),
        next,
      ),
    )) as { message: string };
    expect(result.message).toBe(message);
  });

  it('静态 @SuccessMessage 优先于方法兜底', async () => {
    const handler = () => {};
    Reflect.defineMetadata(SUCCESS_MESSAGE_KEY, '知识库已删除', handler);
    const result = (await firstValueFrom(
      interceptor.intercept(makeCtx(handler, 'DELETE'), next),
    )) as { message: string };
    expect(result.message).toBe('知识库已删除');
  });

  it('解析器返回值作为 message', async () => {
    const handler = () => {};
    const resolver: SuccessMessageResolver = (data) =>
      (data as { status: number }).status === 1 ? '用户已启用' : '用户已禁用';
    Reflect.defineMetadata(SUCCESS_MESSAGE_KEY, resolver, handler);
    const patched = { handle: () => of({ status: 0 }) } as never;
    const result = (await firstValueFrom(
      interceptor.intercept(makeCtx(handler, 'PATCH'), patched),
    )) as { message: string };
    expect(result.message).toBe('用户已禁用');
  });

  it('解析器抛错时记 warn 并回退方法级兜底，不把成功变 500', async () => {
    warn.mockClear();
    const handler = () => {};
    Reflect.defineMetadata(
      SUCCESS_MESSAGE_KEY,
      () => {
        throw new Error('resolver boom');
      },
      handler,
    );
    const result = (await firstValueFrom(
      interceptor.intercept(makeCtx(handler, 'DELETE'), next),
    )) as { message: string };
    expect(result.message).toBe('删除成功');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('resolver boom');
  });

  it('SSE 路由不包裹信封，原样透传', async () => {
    const handler = () => {};
    Reflect.defineMetadata(SSE_METADATA, true, handler);
    const ctx = {
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as Parameters<typeof interceptor.intercept>[0];
    const next = { handle: () => of('raw frame') };
    const result: unknown = await lastValueFrom(
      interceptor.intercept(ctx, next),
    );
    expect(result).toBe('raw frame');
  });
});

describe('defaultSuccessMessage', () => {
  it.each([
    ['POST', '操作成功'],
    ['PUT', '更新成功'],
    ['PATCH', '更新成功'],
    ['DELETE', '删除成功'],
    ['GET', 'ok'],
    ['HEAD', 'ok'],
  ])('%s → %s', (method, message) => {
    expect(defaultSuccessMessage(method)).toBe(message);
  });
});

function contextFor(method: string, handler: object = {}): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ method, url: '/ai/conversations?token=secret' }),
    }),
    getHandler: () => handler,
  } as unknown as ExecutionContext;
}

const config = (ms?: number) =>
  new ConfigService(ms === undefined ? {} : { REQUEST_TIMEOUT_MS: ms });

const neverEnding = () => new Observable<never>(() => {});

function make(ms?: number) {
  const warn = vi.fn();
  return {
    interceptor: new TimeoutInterceptor(config(ms), {
      warn,
    } as unknown as AppLogger),
    warn,
  };
}

/** 在 ms 窗口内既不 resolve 也不 reject → 'pending'，否则 'settled' */
async function settlesWithin(
  observable: Observable<unknown>,
  ms: number,
): Promise<'settled' | 'pending'> {
  return Promise.race([
    firstValueFrom(observable).then(
      () => 'settled' as const,
      () => 'settled' as const,
    ),
    new Promise<'pending'>((resolve) =>
      setTimeout(() => resolve('pending'), ms),
    ),
  ]);
}

describe('TimeoutInterceptor', () => {
  it('读请求阈值内正常响应原样透传', async () => {
    const { interceptor } = make(1000);
    const next = { handle: () => of('ok') };
    await expect(
      firstValueFrom(interceptor.intercept(contextFor('GET'), next)),
    ).resolves.toBe('ok');
  });

  it('读请求处理器挂起超时：抛 408 并记 warn（路径不含 query string）', async () => {
    const { interceptor, warn } = make(5);
    const err = await firstValueFrom(
      interceptor.intercept(contextFor('GET'), { handle: neverEnding }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RequestTimeoutException);
    // 不带自定义 message：由全局过滤器按 408 归一（消息只在 messages.ts 定义）
    expect((err as RequestTimeoutException).message).toBe('Request Timeout');
    // 超时路径必须可观测：408 不进 AllExceptionsFilter 的日志（它只记 >=500）
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = String(warn.mock.calls[0]?.[0]);
    expect(logged).toContain('GET /ai/conversations');
    expect(logged).not.toContain('token=secret');
  });

  it('写方法跳过超时（避免半途失败/重试重复写入，同时排除上传与 SSE）', async () => {
    const { interceptor } = make(5);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(
        await settlesWithin(
          interceptor.intercept(contextFor(method), { handle: neverEnding }),
          40,
        ),
        `${method} 不应被套超时`,
      ).toBe('pending');
    }
  });

  it('SSE 处理器放行：即便方法是 GET 也不设超时', async () => {
    const handler = {};
    Reflect.defineMetadata(SSE_METADATA, true, handler);
    const { interceptor } = make(5);
    expect(
      await settlesWithin(
        interceptor.intercept(contextFor('GET', handler), {
          handle: neverEnding,
        }),
        40,
      ),
    ).toBe('pending');
  });

  it('处理器自身抛出非超时错误：原样重抛，不吞成 408、不记超时 warn', async () => {
    const { interceptor, warn } = make(1000);
    const boom = new NotFoundException('会话不存在');
    const next = { handle: () => throwError(() => boom) };
    const err = await firstValueFrom(
      interceptor.intercept(contextFor('GET'), next),
    ).catch((e: unknown) => e);
    // 若误删 `instanceof TimeoutError` 判断，业务错误会被记成「请求处理超时」并回 408
    expect(err).toBe(boom);
    expect(warn).not.toHaveBeenCalled();
  });

  it('阈值为非有限值或 <=0 时禁用（视为未配置上限），并在构造期记 warn', async () => {
    for (const value of [0, -1, Number.NaN]) {
      const { interceptor, warn } = make(value);
      const next = { handle: () => of('ok') };
      await expect(
        firstValueFrom(interceptor.intercept(contextFor('GET'), next)),
      ).resolves.toBe('ok');
      // 禁用必须可观测，否则把 0 带进生产只有读请求真挂住才发现
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('已禁用');
    }
  });
});

describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;
  const json = vi.fn();
  const res = { status: vi.fn().mockReturnValue({ json }) };
  const req = { method: 'GET', url: '/x', id: 'req-1' };
  const host = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;

  beforeEach(() => {
    vi.clearAllMocks();
    const cls = {
      isActive: () => false,
      get: vi.fn(),
    } as unknown as ClsService;
    filter = new AllExceptionsFilter(cls);
  });

  it('普通 HttpException 返回 status + {code,message,data:null}', () => {
    filter.catch(new HttpException('boom', HttpStatus.BAD_REQUEST), host);
    expect(res.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith({
      code: HttpStatus.BAD_REQUEST,
      message: 'boom',
      data: null,
    });
  });

  it('HttpException 携带自定义 code 时使用该 code', () => {
    filter.catch(
      new HttpException(
        { code: ErrorCode.AI_CONVERSATION_BUSY, message: '会话繁忙' },
        HttpStatus.CONFLICT,
      ),
      host,
    );
    expect(json).toHaveBeenCalledWith({
      code: ErrorCode.AI_CONVERSATION_BUSY,
      message: '会话繁忙',
      data: null,
    });
  });

  it('HttpException message 为数组时取第一项', () => {
    filter.catch(
      new HttpException(
        { code: 400, message: ['第一个', '第二个'] },
        HttpStatus.BAD_REQUEST,
      ),
      host,
    );
    expect(json).toHaveBeenCalledWith({
      code: 400,
      message: '第一个',
      data: null,
    });
  });

  it('框架英文默认串按状态归一为中文', () => {
    filter.catch(
      new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED),
      host,
    );
    expect(json).toHaveBeenCalledWith({
      code: HttpStatus.UNAUTHORIZED,
      message: '未登录或登录已过期',
      data: null,
    });
  });

  it('非 HttpException 返回 500 + ErrorCode.INTERNAL', () => {
    filter.catch(new Error('oops'), host);
    expect(res.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(json).toHaveBeenCalledWith({
      code: ErrorCode.INTERNAL,
      message: '服务器内部错误',
      data: null,
    });
  });
});

describe('readableErrorMessage', () => {
  it.each([
    ['Unauthorized', 401, '未登录或登录已过期'],
    ['Forbidden', 403, '无权限访问'],
    ['Not Found', 404, '请求的资源不存在'],
    ['Too Many Requests', 429, '请求过于频繁，请稍后再试'],
    ['Internal Server Error', 500, '服务器内部错误'],
    ['Validation failed (uuid is expected)', 400, '请求参数有误'],
    ['The value passed as UUID is not a string', 400, '请求参数有误'],
    ['File too large', 413, '请求内容过大'],
    ['Too many files', 400, '请求参数有误'],
    ['Unexpected field', 400, '请求参数有误'],
    ['Multipart: Boundary not found', 400, '请求参数有误'],
  ])('框架英文「%s」按状态 %i 归一', (raw, status, expected) => {
    expect(readableErrorMessage(raw, status)).toBe(expected);
  });

  it('Cannot GET /x 翻译成资源不存在', () => {
    expect(readableErrorMessage('Cannot GET /nope', 404)).toBe(
      '请求的资源不存在',
    );
  });

  it('业务中文原样透出', () => {
    expect(readableErrorMessage('用户名或密码错误', 401)).toBe(
      '用户名或密码错误',
    );
  });

  it('未收录的英文不动（等业务侧逐案改）', () => {
    expect(readableErrorMessage('Something custom', 400)).toBe(
      'Something custom',
    );
  });

  it('空串回退状态兜底', () => {
    expect(readableErrorMessage('   ', 400)).toBe('请求参数有误');
    expect(readableErrorMessage('', 418)).toBe('请求失败');
  });
});
