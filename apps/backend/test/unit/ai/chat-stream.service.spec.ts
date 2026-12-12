import { ChatStreamService } from '@/ai/chat-stream.service.js';
import { ContextService } from '@/ai/context.service.js';
import { ConversationTitleService } from '@/ai/conversation-title.service.js';
import { Conversation } from '@/ai/entities/conversation.entity.js';
import {
  Message,
  MessageRole,
  MessageStatus,
} from '@/ai/entities/message.entity.js';
import { AppLogger } from '@/common/app-logger.service.js';
import { ShutdownService } from '@/common/shutdown.service.js';
import { ModelClientFactory } from '@/model-provider/model-client.factory.js';
import { ModelCredentialError } from '@/model-provider/model-credential.error.js';
import { ModelProviderService } from '@/model-provider/model-provider.service.js';
import { ErrorCode, type ErrorCodeValue } from '@lucy/shared';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  makeModelProvider,
  MODEL_ID,
} from '@test/support/model-provider.fixtures.js';
import { lastValueFrom } from 'rxjs';
import { toArray } from 'rxjs/operators';
import { DataSource, QueryFailedError } from 'typeorm';

describe('ChatStreamService', () => {
  const conversationRepo = {
    findOne: vi.fn(),
    save: vi.fn(),
    update: vi.fn(),
  };
  const messageRepo = {
    save: vi.fn(),
    find: vi.fn(),
    findOne: vi.fn(),
    count: vi.fn(),
  };
  // DataSource mock：transaction 调用回调并传入 manager
  const dataSource = {
    transaction: vi.fn((cb: (manager: unknown) => unknown) => {
      const manager = {
        getRepository: vi.fn((entity: unknown) => {
          if (entity === Message) return messageRepo;
          if (entity === Conversation) return conversationRepo;
          return {};
        }),
      };
      return cb(manager);
    }),
  } as unknown as DataSource;
  const modelProviderService = { resolveOwnedLlm: vi.fn() };
  const modelClientFactory = { buildChat: vi.fn() };
  // 默认模型配置（属主校验通过）；个别用例会覆盖 resolveOwnedLlm 的返回值
  const provider = makeModelProvider();
  const contextService = { buildMessages: vi.fn() };
  const titleService = { generate: vi.fn() };
  const shutdown = { isShutdown: vi.fn(), startShutdown: vi.fn() };
  const config = new ConfigService({
    SHUTDOWN_GRACE_MS: 15000,
    AI_OUTPUT_MAX_TOKENS: 32768,
  });
  // 保留可断言的 mock 句柄（直接对 `logger.warn` 断言会触发 unbound-method）
  const loggerMock = {
    log: vi.fn(),
    warn: vi.fn(),
    warnWith: vi.fn(),
    debug: vi.fn(),
    debugWith: vi.fn(),
  };
  const logger = loggerMock as unknown as AppLogger;

  let service: ChatStreamService;

  /**
   * 经 DI 容器装配：`@InjectRepository`/`@InjectDataSource` 的 token 是否与生产一致由容器判定。
   * @param configService 覆盖 ConfigService（空闲超时用例需要不同的 OLLAMA_TIMEOUT_MS）
   */
  const buildService = async (
    configService: ConfigService = config,
  ): Promise<ChatStreamService> => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        ChatStreamService,
        { provide: AppLogger, useValue: logger },
        { provide: DataSource, useValue: dataSource },
        {
          provide: getRepositoryToken(Conversation),
          useValue: conversationRepo,
        },
        { provide: getRepositoryToken(Message), useValue: messageRepo },
        { provide: ModelProviderService, useValue: modelProviderService },
        { provide: ModelClientFactory, useValue: modelClientFactory },
        { provide: ContextService, useValue: contextService },
        // 标题生成已下沉到 ConversationTitleService，其行为在 ai-aux.spec.ts 的 describe('ConversationTitleService') 覆盖
        { provide: ConversationTitleService, useValue: titleService },
        { provide: ShutdownService, useValue: shutdown },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();
    return moduleRef.get(ChatStreamService);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    // clearAllMocks 只清调用记录不清实现，但仍显式复位：停机位默认关闭
    shutdown.isShutdown.mockReturnValue(false);
    modelProviderService.resolveOwnedLlm.mockResolvedValue(provider);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());
    service = await buildService();
  });

  const conv = () =>
    Object.assign(new Conversation(), {
      id: 'c1',
      userId: '1',
      title: null,
      modelProviderId: MODEL_ID,
    });

  function fakeClient(overrides: Record<string, unknown> = {}) {
    return {
      *stream() {
        yield { content: '你' };
        yield { content: '好' };
      },
      invoke() {
        return { content: '标题' };
      },
      ...overrides,
    };
  }

  const events = (obs: ReturnType<ChatStreamService['sendMessage']>) =>
    lastValueFrom(obs.pipe(toArray()));

  /** 发送一条「hi」并返回事件流（错误路径用例共用；默认会话 id 为 c1） */
  const sendHi = (conversationId = 'c1') =>
    events(service.sendMessage('1', conversationId, { content: 'hi' }));

  /** 断言事件流以指定错误码收尾 */
  const expectErrorCode = (
    result: Awaited<ReturnType<typeof sendHi>>,
    code: ErrorCodeValue,
  ): void => {
    expect(result.at(-1)).toMatchObject({ type: 'error', data: { code } });
  };

  it('正常流：逐帧 delta + done，落库 complete', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.map((e) => e.type)).toEqual(['delta', 'delta', 'done']);
    expect(messageRepo.save).toHaveBeenCalledWith({
      conversationId: 'c1',
      role: MessageRole.User,
      content: 'hi',
    });
    expect(messageRepo.save).toHaveBeenCalledWith({
      conversationId: 'c1',
      role: MessageRole.Ai,
      content: '你好',
      thinking: null,
      status: MessageStatus.Complete,
      truncated: false,
    });
  });

  it('长度截断（done_reason=length）：done 帧标记 truncated，finish_reason=length', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        *stream() {
          yield { content: '半截' };
          yield {
            content: '',
            response_metadata: { done_reason: 'length' },
          };
        },
      }),
    );

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.map((e) => e.type)).toEqual(['delta', 'done']);
    expect(result.at(-1)).toMatchObject({
      type: 'done',
      data: { finish_reason: 'length', truncated: true },
    });
    // 截断状态须持久化：刷新/重开会话后仍可识别半截回答
    expect(messageRepo.save).toHaveBeenCalledWith({
      conversationId: 'c1',
      role: MessageRole.Ai,
      content: '半截',
      thinking: null,
      status: MessageStatus.Complete,
      truncated: true,
    });
  });

  /**
   * 流中途抛错的公共断言：给定抛出的错误与期望错误码，校验 error 帧与 failed 落库。
   * 抽出来避免「中途抛错 / 模型超时」两条用例各写一份 23 行（Sonar CPD 会判新代码重复）。
   */
  async function expectStreamError(
    thrown: Error,
    code: ErrorCodeValue,
    message: string,
  ): Promise<void> {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        *stream() {
          yield { content: '半截' };
          throw thrown;
        },
      }),
    );

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.map((e) => e.type)).toEqual(['delta', 'error']);
    expect(result[1]).toMatchObject({ type: 'error', data: { code, message } });
    // 归因与错误帧同源落库：重开历史时按同样的码/文案复现
    expect(messageRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'c1',
        role: MessageRole.Ai,
        content: '半截',
        thinking: null,
        status: MessageStatus.Failed,
        errorCode: code,
        errorMessage: message,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- expect.any 的返回类型是 any
        createdAt: expect.any(Date),
      }),
    );
  }

  it('中途抛错：落库 failed（含半截内容）', () =>
    expectStreamError(
      new Error('boom'),
      ErrorCode.AI_GENERATE_FAILED,
      '生成失败',
    ));

  it('模型超时：发超时错误码，落库 failed', () =>
    expectStreamError(
      new Error('request timed out'),
      ErrorCode.AI_GENERATE_TIMEOUT,
      '模型调用超时',
    ));

  it('流结束后的落库失败（裸 ETIMEDOUT 来自 DB）：按「生成失败」报，不误归因为模型超时', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());
    // 第 1 次 save 落用户消息（正常），第 2 次 saveComplete 抛 DB 连接超时，
    // 第 3 次是 saveFailure 落 failed 行（正常）
    messageRepo.save
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        Object.assign(new Error('connect ETIMEDOUT 10.0.0.5:5432'), {
          code: 'ETIMEDOUT',
        }),
      )
      .mockResolvedValueOnce({});
    const result = await sendHi();
    expect(result.map((e) => e.type)).toEqual(['delta', 'delta', 'error']);
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: { code: ErrorCode.AI_GENERATE_FAILED, message: '生成失败' },
    });
  });

  it('空闲超时：无输出触发超时错误码并落库 failed', async () => {
    vi.useFakeTimers();
    try {
      service = await buildService(
        new ConfigService({
          OLLAMA_TIMEOUT_MS: 1000,
          AI_OUTPUT_MAX_TOKENS: 32768,
        }),
      );
      conversationRepo.findOne.mockResolvedValue(conv());
      messageRepo.count.mockResolvedValue(2);
      messageRepo.find.mockResolvedValue([]);
      contextService.buildMessages.mockResolvedValue([]);
      modelClientFactory.buildChat.mockReturnValue(
        fakeClient({
          async *stream() {
            yield { content: '你' };
            await new Promise(() => {}); // 模型挂起：无后续输出
          },
        }),
      );

      const resultPromise = events(
        service.sendMessage('1', 'c1', { content: 'hi' }),
      );
      await vi.advanceTimersByTimeAsync(1000);
      const result = await resultPromise;
      expect(result.map((e) => e.type)).toEqual(['delta', 'error']);
      expect(result[1]).toMatchObject({
        type: 'error',
        data: {
          code: ErrorCode.AI_GENERATE_TIMEOUT,
          message: '模型调用超时',
        },
      });
      expect(messageRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'c1',
          role: MessageRole.Ai,
          content: '你',
          thinking: null,
          status: MessageStatus.Failed,
          errorCode: ErrorCode.AI_GENERATE_TIMEOUT,
          errorMessage: '模型调用超时',
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- expect.any 的返回类型是 any
          createdAt: expect.any(Date),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('无内容即失败：落库 failed', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        stream() {
          throw new Error('no tokens');
        },
      }),
    );

    await events(service.sendMessage('1', 'c1', { content: 'hi' }));
    expect(messageRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'c1',
        role: MessageRole.Ai,
        content: '',
        thinking: null,
        status: MessageStatus.Failed,
        errorCode: ErrorCode.AI_GENERATE_FAILED,
        errorMessage: '生成失败',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- expect.any 的返回类型是 any
        createdAt: expect.any(Date),
      }),
    );
  });

  it('会话不属于当前用户：发 error 事件且不保存', async () => {
    conversationRepo.findOne.mockResolvedValue(null);
    expectErrorCode(await sendHi('x'), ErrorCode.AI_CONVERSATION_NOT_FOUND);
    expect(messageRepo.save).not.toHaveBeenCalled();
  });

  it('未选择模型（会话无默认且请求未带）：发 AI_MODEL_REQUIRED 且不调用模型', async () => {
    conversationRepo.findOne.mockResolvedValue(
      Object.assign(new Conversation(), {
        id: 'c1',
        userId: '1',
        title: null,
        modelProviderId: null,
      }),
    );
    expectErrorCode(await sendHi(), ErrorCode.AI_MODEL_REQUIRED);
    expect(modelProviderService.resolveOwnedLlm).not.toHaveBeenCalled();
    expect(modelClientFactory.buildChat).not.toHaveBeenCalled();
    expect(messageRepo.save).not.toHaveBeenCalled();
  });

  it('所选模型不可用（不存在/非属主/非 LLM）：发 AI_MODEL_NOT_FOUND 且不落库', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    modelProviderService.resolveOwnedLlm.mockResolvedValue(null);
    expectErrorCode(await sendHi(), ErrorCode.AI_MODEL_NOT_FOUND);
    expect(modelClientFactory.buildChat).not.toHaveBeenCalled();
    expect(messageRepo.save).not.toHaveBeenCalled();
  });

  it('Anthropic 内容块 + max_tokens：thinking/content 分路，done 标记截断', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        *stream() {
          yield { content: [{ type: 'thinking', thinking: '想一想' }] };
          yield { content: [{ type: 'text', text: '答案' }] };
          // Anthropic 流式：结束原因在 additional_kwargs.stop_reason
          yield {
            content: [],
            additional_kwargs: { stop_reason: 'max_tokens' },
          };
        },
      }),
    );

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.map((e) => e.type)).toEqual(['delta', 'delta', 'done']);
    expect(result[0]).toMatchObject({
      type: 'delta',
      data: { thinking: '想一想' },
    });
    expect(result[1]).toMatchObject({
      type: 'delta',
      data: { content: '答案' },
    });
    expect(result.at(-1)).toMatchObject({
      type: 'done',
      data: { finish_reason: 'length', truncated: true },
    });
    expect(messageRepo.save).toHaveBeenCalledWith({
      conversationId: 'c1',
      role: MessageRole.Ai,
      content: '答案',
      thinking: '想一想',
      status: MessageStatus.Complete,
      truncated: true,
    });
  });

  it('仅首条消息（history 为空）委托标题生成，非首条不调用', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    messageRepo.find.mockResolvedValue([]);
    await events(service.sendMessage('1', 'c1', { content: 'hi' }));
    expect(titleService.generate).toHaveBeenCalledTimes(1);
    expect(titleService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }),
      provider,
      expect.anything(),
    );

    titleService.generate.mockClear();
    messageRepo.find.mockResolvedValue([Object.assign(new Message(), {})]);
    await events(service.sendMessage('1', 'c1', { content: 'hi' }));
    expect(titleService.generate).not.toHaveBeenCalled();
  });

  it('请求级 modelProviderId 覆盖会话默认', async () => {
    const convModelId = '00000000-0000-4000-8000-0000000000aa';
    const reqModelId = '00000000-0000-4000-8000-0000000000bb';
    conversationRepo.findOne.mockResolvedValue(
      Object.assign(new Conversation(), {
        id: 'c1',
        userId: '1',
        title: null,
        modelProviderId: convModelId,
      }),
    );
    const reqProvider = makeModelProvider({ id: reqModelId });
    modelProviderService.resolveOwnedLlm.mockResolvedValue(reqProvider);
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    await events(
      service.sendMessage('1', 'c1', {
        content: 'hi',
        modelProviderId: reqModelId,
      }),
    );
    expect(modelProviderService.resolveOwnedLlm).toHaveBeenCalledWith(
      '1',
      reqModelId,
    );
    expect(modelClientFactory.buildChat).toHaveBeenCalledWith(reqProvider, {
      think: false,
    });
  });

  it('请求级 reasoning 透传给模型客户端', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    await events(
      service.sendMessage('1', 'c1', { content: 'hi', reasoning: true }),
    );
    expect(modelClientFactory.buildChat).toHaveBeenCalledWith(
      provider,
      expect.objectContaining({ think: true }),
    );
  });

  it('思考流：thinking 与 content 分为两路 delta，落库全文', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        *stream() {
          yield {
            content: '',
            additional_kwargs: { reasoning_content: '先思考' },
          };
          yield { content: '最终回答' };
        },
      }),
    );

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    // 思考与回答分为不同帧：思考帧只带 thinking，回答帧只带 content
    expect(result.map((e) => e.type)).toEqual(['delta', 'delta', 'done']);
    expect(result[0]).toMatchObject({
      type: 'delta',
      data: { thinking: '先思考' },
    });
    expect(result[1]).toMatchObject({
      type: 'delta',
      data: { content: '最终回答' },
    });
    expect(messageRepo.save).toHaveBeenCalledWith({
      conversationId: 'c1',
      role: MessageRole.Ai,
      content: '最终回答',
      thinking: '先思考',
      status: MessageStatus.Complete,
      truncated: false,
    });
  });

  it('用户消息只进上下文一次：历史读取先于保存，buildMessages 收到不含本次内容的 history', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);

    // 模拟数据库状态：find 返回已保存消息的快照，save 会追加
    const db: unknown[] = [
      Object.assign(new Message(), {
        conversationId: 'c1',
        role: MessageRole.User,
        content: '之前的问题',
      }),
      Object.assign(new Message(), {
        conversationId: 'c1',
        role: MessageRole.Ai,
        content: '之前的回答',
      }),
    ];
    messageRepo.find.mockImplementation(() => [...db]);
    messageRepo.save.mockImplementation((m: unknown) => {
      db.push(m);
      return m;
    });
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    await events(service.sendMessage('1', 'c1', { content: '新的问题' }));

    // history 只含前序消息，本次用户消息作为第二个参数单独传入
    expect(contextService.buildMessages).toHaveBeenCalledWith(
      expect.not.arrayContaining([
        expect.objectContaining({ content: '新的问题' }),
      ]),
      '新的问题',
      provider,
    );
    // 历史读取先于用户消息保存，避免模型收到重复消息
    const findOrder = messageRepo.find.mock.invocationCallOrder[0];
    const userSaveOrder = messageRepo.save.mock.invocationCallOrder[0];
    expect(findOrder).toBeLessThan(userSaveOrder);
  });

  it('发消息后显式刷新会话 updatedAt：save 前设置为当前时间', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    conversationRepo.save.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    await events(service.sendMessage('1', 'c1', { content: 'hi' }));

    const saved = conversationRepo.save.mock.calls.find(
      ([c]) => (c as { id: string }).id === 'c1',
    )?.[0] as { id: string; userId: string } | undefined;
    expect(saved).toMatchObject({ id: 'c1', userId: '1' });
    // 显式设 updatedAt，确保脏检查必触发 UPDATE、不依赖 UpdateDateColumn
    expect(saved).toHaveProperty('updatedAt', expect.any(Date));
  });

  it('订阅中途取消 → stream 收到 signal 且已 abort，半截内容落 aborted', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    const captured: { signal?: AbortSignal } = {};
    let release: (() => void) | undefined;
    // 门闩：生成器在首帧后挂起，等测试决定是否中止，避免时序竞态
    const gate = new Promise<void>((resolve) => (release = resolve));
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        async *stream(_messages: Message[], opts?: { signal?: AbortSignal }) {
          captured.signal = opts?.signal;
          yield { content: '半截' };
          await gate;
          if (opts?.signal?.aborted) throw new Error('aborted');
          yield { content: '好' };
        },
      }),
    );

    const sub = service.sendMessage('1', 'c1', { content: 'hi' }).subscribe();
    await vi.waitFor(() => expect(captured.signal).toBeDefined());
    sub.unsubscribe();
    expect(captured.signal?.aborted).toBe(true);
    release?.();
    await vi.waitFor(() =>
      expect(messageRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'c1',
          role: MessageRole.Ai,
          content: '半截',
          thinking: null,
          status: MessageStatus.Aborted,
          errorCode: ErrorCode.AI_GENERATE_ABORTED,
          errorMessage: '生成中断',
        }),
      ),
    );
  });

  it('并发发送同会话：第二次立即收到 error，不重复执行', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        async *stream() {
          yield { content: '半截' };
          await new Promise(() => {}); // 永不结束，保持第一次在途
        },
      }),
    );

    const inFlight = (service as unknown as { inFlight: Map<string, unknown> })
      .inFlight;
    const sub = service.sendMessage('1', 'c1', { content: 'hi' }).subscribe();
    expect(inFlight.has('1:c1')).toBe(true);

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi2' }),
    );
    expect(result.map((e) => e.type)).toEqual(['error']);
    expect(result[0]).toMatchObject({
      type: 'error',
      data: {
        code: ErrorCode.AI_CONVERSATION_BUSY,
        message: '该会话正在生成中，请稍候',
      },
    });
    // runSend 为异步链路，等其真正走到 client 创建，确认第二次未重复执行
    await vi.waitFor(() =>
      expect(modelClientFactory.buildChat).toHaveBeenCalledTimes(1),
    );
    sub.unsubscribe();
  });

  it('串行发送：前一次完成后可正常发送', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(fakeClient());

    const inFlight = (service as unknown as { inFlight: Map<string, unknown> })
      .inFlight;
    const first = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(first.map((e) => e.type)).toEqual(['delta', 'delta', 'done']);
    // finally 在 observable 完成后微任务中删除锁，等锁清空再发第二次
    await vi.waitFor(() => expect(inFlight.has('1:c1')).toBe(false));
    const second = await events(
      service.sendMessage('1', 'c1', { content: 'hi2' }),
    );
    expect(second.map((e) => e.type)).toEqual(['delta', 'delta', 'done']);
  });

  it('提前阶段失败（DB 故障）：error 帧用固定文案，原始细节只进日志', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockRejectedValue(
      new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    );
    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: { code: ErrorCode.AI_GENERATE_FAILED, message: '生成失败' },
    });
    // 基础设施细节（主机/端口/SQL 等）不得随 error 帧出网
    expect(JSON.stringify(result)).not.toContain('ECONNREFUSED');
    expect(loggerMock.warnWith).toHaveBeenCalled();
  });

  it('含 timeout 字样的 DB 基础设施错误按「生成失败」报，不误归因为「模型调用超时」', async () => {
    // Postgres 语句超时（DB_STATEMENT_TIMEOUT_MS）文案即含 timeout：classifyError
    // 必须先经基础设施守卫，否则会被模型超时启发式命中
    const dbTimeout = new QueryFailedError(
      'SELECT 1',
      [],
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
      }),
    );
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockRejectedValue(dbTimeout);
    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: { code: ErrorCode.AI_GENERATE_FAILED, message: '生成失败' },
    });
  });

  it('连接池取连接超时（pg-pool 的裸 Error）按「生成失败」报，不误归因为「模型调用超时」', async () => {
    // 连接类失败不是 QueryFailedError、也不带 driverError：只按 name/driverError 判会漏，
    // 落到模型超时正则里就成了「模型调用超时」（真实原因是数据库连不上）
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockRejectedValue(
      new Error('timeout exceeded when trying to connect'),
    );
    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: { code: ErrorCode.AI_GENERATE_FAILED, message: '生成失败' },
    });
  });

  it('外层 catch（prepareRun/落库）的 ETIMEDOUT 来自数据库连接：按「生成失败」报，不误归因为模型超时', async () => {
    // 外层 catch 只兜前置准备与落库失败，这条路径没有模型流；socket 层连接超时抛的是
    // 裸 Error（code: ETIMEDOUT），既不是 QueryFailedError 也不匹配连接池文案，
    // 若套模型超时启发式就会把「数据库连不上」误报成「模型调用超时」
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockRejectedValue(
      Object.assign(new Error('connect ETIMEDOUT 10.0.0.5:5432'), {
        code: 'ETIMEDOUT',
      }),
    );
    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: { code: ErrorCode.AI_GENERATE_FAILED, message: '生成失败' },
    });
  });

  it('流内 DB 语句取消（裸 Error + SQLSTATE 57014）：按「生成失败」报，结构化判据不依赖文案', () =>
    expectStreamError(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
      }),
      ErrorCode.AI_GENERATE_FAILED,
      '生成失败',
    ));

  it('流内第三方超时（带 driverError 形状）仍按「模型调用超时」报，不被形状嗅探吞掉', () =>
    expectStreamError(
      Object.assign(new Error('request timed out'), {
        name: 'APICallError',
        driverError: { code: 'ETIMEDOUT' },
      }),
      ErrorCode.AI_GENERATE_TIMEOUT,
      '模型调用超时',
    ));

  it('模型客户端构造抛出凭证错误（密钥轮换/未配 Key）：走 saveFailure 落库并给可执行恢复提示', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    // buildChat 构造期同步抛出（真实路径：requireApiKey / cipher.decrypt）；
    // 错误发生在 try 内，只能走 saveFailure——必须留下 failed 状态的 AI 记录
    modelClientFactory.buildChat.mockImplementation(() => {
      throw new ModelCredentialError(
        'decrypt-failed',
        'API Key 解密失败：tag 不匹配',
      );
    });
    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );
    expect(result.at(-1)).toMatchObject({
      type: 'error',
      data: {
        code: ErrorCode.AI_CREDENTIAL_INVALID,
        message: '平台密钥已变更，请重新保存 API Key',
      },
    });
    // 原始细节不出网；失败了也要有 AI 记录（保持会话里用户消息有对应失败行）
    expect(JSON.stringify(result)).not.toContain('tag 不匹配');
    expect(messageRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: MessageStatus.Failed,
        // 失败行必须显式带时间戳，才排得在它回答的那条用户消息之后
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- expect.any 的返回类型是 any
        createdAt: expect.any(Date),
      }),
    );
  });

  it('并发锁 key 含 userId：属主在途时其它用户不共享该锁', () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.count.mockResolvedValue(2);
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        async *stream() {
          yield { content: 'x' };
          await new Promise(() => {});
        },
      }),
    );
    const sub = service.sendMessage('1', 'c1', { content: 'hi' }).subscribe();
    const inFlight = (service as unknown as { inFlight: Map<string, unknown> })
      .inFlight;
    // 锁按 `userId:conversationId` 计：非属主请求不会撞上 BUSY（而是落到归属校验的 NOT_FOUND）
    expect([...inFlight.keys()]).toEqual(['1:c1']);
    sub.unsubscribe();
  });

  it('停机中：拒绝新流，且不触碰会话/模型', async () => {
    shutdown.isShutdown.mockReturnValue(true);

    const result = await events(
      service.sendMessage('1', 'c1', { content: 'hi' }),
    );

    expect(result).toEqual([
      expect.objectContaining({
        type: 'error',
        data: {
          code: ErrorCode.AI_GENERATE_ABORTED,
          message: '服务正在停机',
        },
      }),
    ]);
    expect(conversationRepo.findOne).not.toHaveBeenCalled();
    expect(modelClientFactory.buildChat).not.toHaveBeenCalled();
  });

  it('停机：中止在途流并等待其落库收敛（半截内容落 aborted）', async () => {
    conversationRepo.findOne.mockResolvedValue(conv());
    messageRepo.find.mockResolvedValue([]);
    contextService.buildMessages.mockResolvedValue([]);
    const captured: { signal?: AbortSignal } = {};
    modelClientFactory.buildChat.mockReturnValue(
      fakeClient({
        async *stream(_messages: Message[], opts?: { signal?: AbortSignal }) {
          captured.signal = opts?.signal;
          yield { content: '半截' };
          if (!opts?.signal?.aborted) {
            await new Promise<void>((resolve) =>
              opts?.signal?.addEventListener('abort', () => resolve()),
            );
          }
          throw new Error('aborted');
        },
      }),
    );

    service.sendMessage('1', 'c1', { content: 'hi' }).subscribe();
    await vi.waitFor(() => expect(captured.signal).toBeDefined());

    // 停机钩子应中止在途流并等它把半截内容按 aborted 落库，而不是硬掐在写入中间
    await service.beforeApplicationShutdown();

    expect(captured.signal?.aborted).toBe(true);
    expect(messageRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: MessageStatus.Aborted }),
    );
  });
});
