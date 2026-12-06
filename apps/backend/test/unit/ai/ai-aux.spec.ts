import { ConversationTitleService } from '@/ai/conversation-title.service.js';
import { Conversation } from '@/ai/entities/conversation.entity.js';
import { Message } from '@/ai/entities/message.entity.js';
import { TokenizerService } from '@/ai/tokenizer.service.js';
import type { AppLogger } from '@/common/app-logger.service.js';
import { BaseUrlBlockedError } from '@/common/base-url-blocked.error.js';
import { ModelClientFactory } from '@/model-provider/model-client.factory.js';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { makeModelProvider } from '@test/support/model-provider.fixtures.js';
import { IsNull } from 'typeorm';

describe('AI 对话周边辅助', () => {
  // 原 conversation-title.service.spec.ts
  describe('ConversationTitleService', () => {
    const conversationRepo = { update: vi.fn() };
    const messageRepo = { findOne: vi.fn() };
    const modelClientFactory = { buildChat: vi.fn() };
    const config = new ConfigService({ AI_TITLE_PROMPT: '标题：' });
    const provider = makeModelProvider();

    let service: ConversationTitleService;

    const buildService = async (
      configService: ConfigService = config,
    ): Promise<ConversationTitleService> => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          ConversationTitleService,
          { provide: ConfigService, useValue: configService },
          { provide: ModelClientFactory, useValue: modelClientFactory },
          {
            provide: getRepositoryToken(Conversation),
            useValue: conversationRepo,
          },
          { provide: getRepositoryToken(Message), useValue: messageRepo },
        ],
      }).compile();
      return moduleRef.get(ConversationTitleService);
    };

    beforeEach(async () => {
      vi.clearAllMocks();
      service = await buildService();
    });

    const conv = () =>
      Object.assign(new Conversation(), { id: 'c1', modelProviderId: null });
    const signal = () => new AbortController().signal;
    const client = (invoke: () => Promise<{ content: unknown }>) => ({
      invoke,
    });

    it('按首条用户消息生成标题并写回（trim + 截断，且仅在标题为空时写）', async () => {
      messageRepo.findOne.mockResolvedValue(
        Object.assign(new Message(), { content: 'hi' }),
      );
      modelClientFactory.buildChat.mockReturnValue(
        client(() => Promise.resolve({ content: '  标题  ' })),
      );

      await service.generate(conv(), provider, signal());

      expect(modelClientFactory.buildChat).toHaveBeenCalledWith(provider);
      expect(conversationRepo.update).toHaveBeenCalledWith(
        { id: 'c1', title: IsNull() },
        { title: '标题' },
      );
    });

    it('没有用户消息时不调用模型、不写回', async () => {
      messageRepo.findOne.mockResolvedValue(null);
      await service.generate(conv(), provider, signal());
      expect(modelClientFactory.buildChat).not.toHaveBeenCalled();
      expect(conversationRepo.update).not.toHaveBeenCalled();
    });

    it('模型返回空标题时不写回', async () => {
      messageRepo.findOne.mockResolvedValue(
        Object.assign(new Message(), { content: 'hi' }),
      );
      modelClientFactory.buildChat.mockReturnValue(
        client(() => Promise.resolve({ content: '   ' })),
      );
      await service.generate(conv(), provider, signal());
      expect(conversationRepo.update).not.toHaveBeenCalled();
    });

    it('模型挂起：超时后上抛（不写回），避免拖住正文流', async () => {
      service = await buildService(
        new ConfigService({ AI_TITLE_PROMPT: '标题：', OLLAMA_TIMEOUT_MS: 10 }),
      );
      messageRepo.findOne.mockResolvedValue(
        Object.assign(new Message(), { content: 'hi' }),
      );
      modelClientFactory.buildChat.mockReturnValue(
        client(() => new Promise(() => {})),
      );

      await expect(
        service.generate(conv(), provider, signal()),
      ).rejects.toThrow('标题生成超时');
      expect(conversationRepo.update).not.toHaveBeenCalled();
    });

    it('signal 已中止：以 reason 拒绝且不写回（SSE 断线不拖住正文流）', async () => {
      messageRepo.findOne.mockResolvedValue(
        Object.assign(new Message(), { content: 'hi' }),
      );
      modelClientFactory.buildChat.mockReturnValue(
        client(() => new Promise(() => {})),
      );
      const controller = new AbortController();
      controller.abort(new Error('aborted'));

      await expect(
        service.generate(conv(), provider, controller.signal),
      ).rejects.toThrow('aborted');
      expect(conversationRepo.update).not.toHaveBeenCalled();
    });
  });

  // 原 tokenizer.service.spec.ts
  /** 测试里直接委托到 globalThis.fetch（各用例用 stubGlobal 替换） */
  const outboundFetch = (): typeof fetch => (input, init) => fetch(input, init);

  const loggerWarn = vi.fn();
  const logger = { warn: loggerWarn } as unknown as AppLogger;

  describe('TokenizerService', () => {
    const config = new ConfigService({
      OLLAMA_BASE_URL: 'http://localhost:11434',
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      loggerWarn.mockClear();
    });

    it('调用 /api/tokenize 并返回 count', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: () => ({ count: 42 }) });
      vi.stubGlobal('fetch', fetchMock);
      const svc = new TokenizerService(config, outboundFetch(), logger);
      await expect(svc.countTokens('你好', 'qwen')).resolves.toBe(42);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:11434/api/tokenize',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('相同 (model, text) 命中缓存不再请求', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: () => ({ count: 5 }) });
      vi.stubGlobal('fetch', fetchMock);
      const svc = new TokenizerService(config, outboundFetch(), logger);
      await svc.countTokens('abc', 'qwen');
      await svc.countTokens('abc', 'qwen');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('请求失败时按字符数估算兜底', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
      const svc = new TokenizerService(config, outboundFetch(), logger);
      await expect(svc.countTokens('你好世界', 'qwen')).resolves.toBe(2);
    });

    it('不同 model 缓存隔离', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: () => ({ count: 3 }) });
      vi.stubGlobal('fetch', fetchMock);
      const svc = new TokenizerService(config, outboundFetch(), logger);
      await svc.countTokens('x', 'a');
      await svc.countTokens('x', 'b');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('超过容量上限时淘汰最旧条目', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: () => ({ count: 1 }) });
      vi.stubGlobal('fetch', fetchMock);
      const svc = new TokenizerService(
        new ConfigService({ AI_TOKENIZER_CACHE_SIZE: 3 }),
        outboundFetch(),
        logger,
      );
      await svc.countTokens('a', 'qwen');
      await svc.countTokens('b', 'qwen');
      await svc.countTokens('c', 'qwen');
      await svc.countTokens('d', 'qwen'); // 超限，淘汰最旧 'a'
      // 重新请求 'a'：已被淘汰，应再次请求 tokenize
      await svc.countTokens('a', 'qwen');
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it('守卫拒绝时记录 warn 并回退估算（不静默吞错）', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new BaseUrlBlockedError('blocked')),
      );
      const svc = new TokenizerService(config, outboundFetch(), logger);

      await expect(svc.countTokens('你好世界', 'qwen')).resolves.toBe(2);
      expect(loggerWarn).toHaveBeenCalledWith(
        expect.stringContaining('出站守卫'),
        TokenizerService.name,
      );
    });
  });
});
