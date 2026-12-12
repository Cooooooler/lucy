import { AppLogger } from '@/common/app-logger.service.js';
import { OUTBOUND_USER_BASE_URL_POLICY } from '@/common/outbound-allowlist.js';
import { PaginationModule } from '@/common/pagination/pagination.module.js';
import { RERANK_REFERENCE_PORT } from '@/common/ports/rerank-reference.port.js';
import { ApiKeyCipher } from '@/model-provider/api-key-cipher.service.js';
import {
  ModelProvider,
  ModelProviderProtocol,
  ModelProviderType,
  ModelProviderVendor,
} from '@/model-provider/entities/model-provider.entity.js';
import { ModelProviderDefaultsService } from '@/model-provider/model-provider-defaults.service.js';
import { ModelProviderService } from '@/model-provider/model-provider.service.js';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  MODEL_ID,
  MODEL_ITEM_KEYS,
  makeModelItem,
  makeModelProvider,
  makeModelQb,
  modelAliasStub,
} from '@test/support/model-provider.fixtures.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SECRET = 'test-model-provider-secret-32-chars-long';
const config = { getOrThrow: () => SECRET } as unknown as ConfigService;

describe('ModelProviderService', () => {
  const repo = {
    findOne: vi.fn(),
    save: vi.fn(),
    delete: vi.fn(),
    createQueryBuilder: vi.fn(),
    manager: { transaction: vi.fn() },
  };
  const txProviders = { findOne: vi.fn(), delete: vi.fn() };
  const tx = {
    getRepository: vi.fn(() => txProviders),
    save: vi.fn(),
  };
  // 知识库重排引用的清理走窄端口（由知识库模块实现）
  const rerankReferences = { clearForModel: vi.fn() };
  const defaults = { clearForProvider: vi.fn() };
  // 直接持有 warnWith 的 mock 引用再断言：`expect(logger.warnWith)` 会触发 unbound-method
  const loggerWarnWith = vi.fn();
  const logger = {
    log: vi.fn(),
    warnWith: loggerWarnWith,
  } as unknown as AppLogger;
  let cipher: ApiKeyCipher;
  let service: ModelProviderService;

  const buildService = async (
    allowlist: readonly string[] = [],
    allowPrivateHosts = false,
  ): Promise<ModelProviderService> => {
    const moduleRef = await Test.createTestingModule({
      // KeysetPaginator 走与生产一致的模块路径（验证 PaginationModule 真的导出它）
      imports: [PaginationModule],
      providers: [
        ModelProviderService,
        { provide: AppLogger, useValue: logger },
        { provide: getRepositoryToken(ModelProvider), useValue: repo },
        { provide: ApiKeyCipher, useValue: cipher },
        { provide: ModelProviderDefaultsService, useValue: defaults },
        { provide: RERANK_REFERENCE_PORT, useValue: rerankReferences },
        {
          provide: OUTBOUND_USER_BASE_URL_POLICY,
          useValue: {
            allowPrivateHosts,
            allowedPrivateHosts: new Set(allowlist),
          },
        },
      ],
    }).compile();
    return moduleRef.get(ModelProviderService);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    cipher = new ApiKeyCipher(config);
    // save 回显入参（模拟落库返回），便于断言加解密后的字段
    repo.save.mockImplementation((entity: Partial<ModelProvider>) =>
      Promise.resolve({ ...makeModelProvider(), ...entity }),
    );
    tx.save.mockImplementation((entity: Partial<ModelProvider>) =>
      Promise.resolve({ ...makeModelProvider(), ...entity }),
    );
    repo.manager.transaction.mockImplementation(
      async (fn: (manager: typeof tx) => Promise<unknown>) => fn(tx),
    );
    repo.createQueryBuilder.mockReturnValue(makeModelQb());
    service = await buildService();
  });

  it('resolveOwnedLlm 按属主 + LLM 类型查询，查不到返回 null', async () => {
    const found = makeModelProvider();
    repo.findOne.mockResolvedValue(found);
    await expect(service.resolveOwnedLlm('u1', MODEL_ID)).resolves.toBe(found);
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: MODEL_ID, ownerId: 'u1', type: ModelProviderType.Llm },
    });

    repo.findOne.mockResolvedValue(null);
    await expect(service.resolveOwnedLlm('u1', MODEL_ID)).resolves.toBeNull();
  });

  it('create 加密 API Key 入库并返回不含明文/密文的契约视图', async () => {
    const result = await service.create('u1', {
      name: 'gpt-4o-mini',
      type: ModelProviderType.Llm,
      vendor: ModelProviderVendor.OpenAI,
      baseUrl: 'https://api.openai.com/v1',
      contextLength: 128000,
      apiKey: 'sk-plain-key-abcd',
    });

    const saved = repo.save.mock.calls[0]?.[0] as ModelProvider;
    expect(saved.ownerId).toBe('u1');
    expect(saved.vendor).toBe(ModelProviderVendor.OpenAI);
    expect(saved.protocol).toBe(ModelProviderProtocol.ChatCompletions);
    expect(saved.apiKeyEncrypted).not.toContain('sk-plain-key-abcd');
    expect(cipher.decrypt(saved.apiKeyEncrypted)).toBe('sk-plain-key-abcd');
    expect(saved.apiKeyLast4).toBe('abcd');

    expect(result).toEqual(makeModelItem());
    // 明文与密文都不得出现在响应里
    expect(JSON.stringify(result)).not.toContain('sk-plain-key-abcd');
    expect(result).not.toHaveProperty('apiKeyEncrypted');
    expect(result).not.toHaveProperty('apiKey');
  });

  it('create 显式协议被尊重', async () => {
    await service.create('u1', {
      name: 'm',
      type: ModelProviderType.Llm,
      vendor: ModelProviderVendor.OpenAI,
      baseUrl: 'https://x/v1',
      protocol: ModelProviderProtocol.Responses,
      contextLength: 1,
      apiKey: 'k',
    });
    expect(repo.save.mock.calls[0]?.[0]).toMatchObject({
      protocol: ModelProviderProtocol.Responses,
    });
  });

  it('create ollama 省略 apiKey：存空串而非密文', async () => {
    const allowlisted = await buildService(['localhost']);
    await allowlisted.create('u1', {
      name: 'qwen2.5:7b',
      type: ModelProviderType.Llm,
      vendor: ModelProviderVendor.Ollama,
      baseUrl: 'http://localhost:11434',
      contextLength: 32768,
    });
    expect(repo.save.mock.calls[0]?.[0]).toMatchObject({
      vendor: ModelProviderVendor.Ollama,
      apiKeyEncrypted: '',
      apiKeyLast4: '',
    });
  });

  it('create 非 ollama 缺少 apiKey → 400', async () => {
    await expect(
      service.create('u1', {
        name: 'claude',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.Anthropic,
        baseUrl: 'https://api.anthropic.com',
        contextLength: 200000,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('create 拒绝链路本地/云元数据主机（外呼出口策略）', async () => {
    await expect(
      service.create('u1', {
        name: 'meta',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://169.254.169.254/latest/meta-data',
        contextLength: 1,
        apiKey: 'k',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('update 拒绝把 baseUrl 改到链路本地', async () => {
    txProviders.findOne.mockResolvedValue(makeModelProvider());
    await expect(
      service.update('u1', MODEL_ID, { baseUrl: 'http://169.254.169.254/' }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.save).not.toHaveBeenCalled();
  });

  it('create 拒绝未放行的私网/回环 baseUrl（SSRF：内网管理接口）', async () => {
    for (const baseUrl of [
      'http://127.0.0.1:8000/v1',
      'http://localhost:8000/v1',
      'http://10.0.0.5/v1',
      'http://192.168.1.10:8080/v1',
      'http://[::1]:8000/v1',
    ]) {
      await expect(
        service.create('u1', {
          name: 'cloud',
          type: ModelProviderType.Llm,
          vendor: ModelProviderVendor.OpenAI,
          baseUrl,
          contextLength: 1,
          apiKey: 'k',
        }),
      ).rejects.toThrow(BadRequestException);
    }
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('create ollama 也只在显式白名单内放行私网/回环（#127）', async () => {
    // vendor 是请求体里用户可自由选择的字段：ollama 不能成为绕过白名单的旁路
    await expect(
      service.create('u1', {
        name: 'qwen-private',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.Ollama,
        baseUrl: 'http://192.168.1.10:11434',
        contextLength: 1,
      }),
    ).rejects.toThrow(BadRequestException);

    const allowlisted = await buildService([
      'localhost',
      '127.0.0.1',
      '192.168.1.10',
    ]);
    for (const baseUrl of [
      'http://localhost:11434',
      'http://127.0.0.1:11434',
      'http://192.168.1.10:11434',
    ]) {
      await expect(
        allowlisted.create('u1', {
          name: 'qwen',
          type: ModelProviderType.Llm,
          vendor: ModelProviderVendor.Ollama,
          baseUrl,
          contextLength: 1,
        }),
      ).resolves.toBeTruthy();
    }
  });

  it('create 云端 vendor 经 OUTBOUND_ALLOW_PRIVATE_HOSTS 白名单放行内网网关', async () => {
    const allowlisted = await buildService(['vllm.lan', '192.168.1.20']);
    await expect(
      allowlisted.create('u1', {
        name: 'vllm',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://vllm.lan:8000/v1',
        contextLength: 1,
        apiKey: 'k',
      }),
    ).resolves.toBeTruthy();
    // 云端 vendor 命中全局白名单：落库成功后写结构化审计（只陈述命中白名单，不推断私网性）
    expect(loggerWarnWith).toHaveBeenCalledWith(
      { host: 'vllm.lan', ownerId: 'u1', vendor: 'openai' },
      'baseUrl 命中全局出站白名单',
      ModelProviderService.name,
    );
    await expect(
      allowlisted.create('u1', {
        name: 'vllm-ip',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://192.168.1.20:8000/v1',
        contextLength: 1,
        apiKey: 'k',
      }),
    ).resolves.toBeTruthy();
    expect(loggerWarnWith).toHaveBeenCalledWith(
      { host: '192.168.1.20', ownerId: 'u1', vendor: 'openai' },
      'baseUrl 命中全局出站白名单',
      ModelProviderService.name,
    );
    // 白名单之外的同网段地址仍拒绝
    await expect(
      allowlisted.create('u1', {
        name: 'other',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://192.168.1.21:8000/v1',
        contextLength: 1,
        apiKey: 'k',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('OUTBOUND_ALLOW_PRIVATE=true：私网/回环直接可保存，链路本地仍拒且不写白名单审计', async () => {
    const opened = await buildService([], true);
    for (const baseUrl of [
      'http://127.0.0.1:11434',
      'http://192.168.1.10:8000/v1',
      'http://[::1]:8000/v1',
    ]) {
      await expect(
        opened.create('u1', {
          name: 'lan',
          type: ModelProviderType.Llm,
          vendor: ModelProviderVendor.Ollama,
          baseUrl,
          contextLength: 1,
        }),
      ).resolves.toBeTruthy();
    }
    // 全局开关是部署级配置，不属于「命中白名单」：不写按 owner/vendor 的审计
    expect(loggerWarnWith).not.toHaveBeenCalledWith(
      expect.anything(),
      'baseUrl 命中全局出站白名单',
      ModelProviderService.name,
    );
    // 放行面只有私网/回环：云元数据地址依然拒绝
    await expect(
      opened.create('u1', {
        name: 'metadata',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.Ollama,
        baseUrl: 'http://169.254.169.254/',
        contextLength: 1,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('白名单命中但落库失败时不写审计日志（事务回滚不留假记录）', async () => {
    const allowlisted = await buildService(['192.168.1.20']);
    repo.save.mockRejectedValueOnce(new Error('db down'));

    await expect(
      allowlisted.create('u1', {
        name: 'vllm',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://192.168.1.20:8000/v1',
        contextLength: 1,
        apiKey: 'k',
      }),
    ).rejects.toThrow('db down');
    expect(loggerWarnWith).not.toHaveBeenCalled();
  });

  it('ollama 命中白名单同样写审计日志（所有 vendor 同口径）', async () => {
    const allowlisted = await buildService(['127.0.0.1']);
    await expect(
      allowlisted.create('u1', {
        name: 'qwen',
        type: ModelProviderType.Llm,
        vendor: ModelProviderVendor.Ollama,
        baseUrl: 'http://127.0.0.1:11434',
        contextLength: 1,
      }),
    ).resolves.toBeTruthy();
    expect(loggerWarnWith).toHaveBeenCalledWith(
      { host: '127.0.0.1', ownerId: 'u1', vendor: 'ollama' },
      'baseUrl 命中全局出站白名单',
      ModelProviderService.name,
    );
  });

  it('update 拒绝把 baseUrl 改到未放行的私网/回环', async () => {
    txProviders.findOne.mockResolvedValue(makeModelProvider());
    await expect(
      service.update('u1', MODEL_ID, { baseUrl: 'http://127.0.0.1:8000/v1' }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.save).not.toHaveBeenCalled();
  });

  it('update 只改 vendor（不传 baseUrl）时同样复检存量 baseUrl', async () => {
    // 存量 ollama 配置指向本地且未放行：附带改 vendor 的请求也不能绕开地址校验
    txProviders.findOne.mockResolvedValue(
      makeModelProvider({
        vendor: ModelProviderVendor.Ollama,
        baseUrl: 'http://127.0.0.1:11434',
        apiKeyEncrypted: '',
        apiKeyLast4: '',
      }),
    );

    await expect(
      service.update('u1', MODEL_ID, {
        vendor: ModelProviderVendor.OpenAI,
        apiKey: 'sk-new',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.save).not.toHaveBeenCalled();
  });

  it('update 只改无关字段时不复检存量 baseUrl（历史不合规行仍可改名）', async () => {
    // 本限制上线前创建的 openai + 私网地址：连接期守卫仍会拦，改名不该被 baseUrl 挡住
    const legacy = makeModelProvider({
      vendor: ModelProviderVendor.OpenAI,
      baseUrl: 'http://127.0.0.1:8000/v1',
    });
    txProviders.findOne.mockResolvedValue(legacy);

    await expect(
      service.update('u1', MODEL_ID, { name: 'renamed' }),
    ).resolves.toBeTruthy();
    expect(tx.save).toHaveBeenCalledWith(legacy);
    expect(legacy.name).toBe('renamed');
  });

  it('update 只改 vendor（baseUrl 未变）时不补写白名单审计', async () => {
    const allowlisted = await buildService(['192.168.1.20']);
    txProviders.findOne.mockResolvedValue(
      makeModelProvider({
        vendor: ModelProviderVendor.Ollama,
        baseUrl: 'http://192.168.1.20:8000/v1',
        apiKeyEncrypted: '',
        apiKeyLast4: '',
      }),
    );

    await expect(
      allowlisted.update('u1', MODEL_ID, {
        vendor: ModelProviderVendor.OpenAI,
        apiKey: 'sk-new',
      }),
    ).resolves.toBeTruthy();
    expect(loggerWarnWith).not.toHaveBeenCalled();
  });

  it('update 未实际改变 vendor/baseUrl 时不重复写白名单审计', async () => {
    const allowlisted = await buildService(['192.168.1.20']);
    txProviders.findOne.mockResolvedValue(
      makeModelProvider({ baseUrl: 'http://192.168.1.20:8000/v1' }),
    );

    await expect(
      allowlisted.update('u1', MODEL_ID, {
        vendor: ModelProviderVendor.OpenAI,
        baseUrl: 'http://192.168.1.20:8000/v1',
      }),
    ).resolves.toBeTruthy();
    expect(loggerWarnWith).not.toHaveBeenCalled();
  });

  it('update 换成需要 Key 的供应商却无 Key → 400', async () => {
    const existing = makeModelProvider({
      vendor: ModelProviderVendor.Ollama,
      apiKeyEncrypted: '',
      apiKeyLast4: '',
    });
    txProviders.findOne.mockResolvedValue(existing);

    await expect(
      service.update('u1', MODEL_ID, { vendor: ModelProviderVendor.OpenAI }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.save).not.toHaveBeenCalled();
  });

  it('list 按属主过滤，并透传类型/供应商/名称条件', async () => {
    const qb = makeModelQb();
    repo.createQueryBuilder.mockReturnValue(qb);

    const result = await service.list('u1', {
      type: ModelProviderType.Llm,
      vendor: ModelProviderVendor.OpenAI,
      name: 'gpt',
    });

    expect(qb.where).toHaveBeenCalledWith('m.ownerId = :uid', { uid: 'u1' });
    expect(qb.andWhere).toHaveBeenCalledWith('m.type = :type', {
      type: ModelProviderType.Llm,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('m.vendor = :vendor', {
      vendor: ModelProviderVendor.OpenAI,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('m.name ILIKE :name', {
      name: '%gpt%',
    });
    expect(result.list).toEqual([makeModelItem()]);
    expect(result.nextCursor).toBeNull();
  });

  it('list 无过滤条件时不追加 where', async () => {
    const qb = makeModelQb();
    repo.createQueryBuilder.mockReturnValue(qb);
    await service.list('u1', {});
    expect(qb.andWhere).not.toHaveBeenCalled();
  });

  it('list 做列投影，把 api_key_encrypted 挡在 SELECT 之外', async () => {
    const qb = makeModelQb();
    repo.createQueryBuilder.mockReturnValue(qb);
    await service.list('u1', {});

    const selected = qb.select.mock.calls[0]?.[0] as string[];
    expect(selected).toContain('m.apiKeyLast4');
    expect(selected).not.toContain('m.apiKeyEncrypted');
  });

  it('list 转义 name 里的 ILIKE 通配符（% / _ 不当通配符）', async () => {
    const qb = makeModelQb();
    repo.createQueryBuilder.mockReturnValue(qb);
    await service.list('u1', { name: '50%_off' });

    expect(qb.andWhere).toHaveBeenCalledWith('m.name ILIKE :name', {
      name: '%50\\%\\_off%',
    });
  });

  it('get 属主返回契约视图', async () => {
    repo.findOne.mockResolvedValue(makeModelProvider());
    await expect(service.get('u1', MODEL_ID)).resolves.toEqual(makeModelItem());
  });

  it('get 不存在或非属主统一 404', async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(service.get('u2', MODEL_ID)).rejects.toThrow(
      NotFoundException,
    );
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: MODEL_ID, ownerId: 'u2' },
    });
  });

  it('update 只改显式字段，省略 apiKey 时保留原密文', async () => {
    const existing = makeModelProvider();
    txProviders.findOne.mockResolvedValue(existing);

    await service.update('u1', MODEL_ID, { name: 'new-name' });

    expect(tx.save).toHaveBeenCalledWith(existing);
    expect(existing.name).toBe('new-name');
    expect(existing.apiKeyEncrypted).toBe('aXY.aXY.aXY');
    expect(existing.apiKeyLast4).toBe('abcd');
    expect(existing.type).toBe(ModelProviderType.Llm);
  });

  it('update 传入 apiKey 时重新加密并刷新尾号', async () => {
    const existing = makeModelProvider();
    txProviders.findOne.mockResolvedValue(existing);

    await service.update('u1', MODEL_ID, { apiKey: 'sk-new-key-9999' });

    expect(existing.apiKeyLast4).toBe('9999');
    expect(cipher.decrypt(existing.apiKeyEncrypted)).toBe('sk-new-key-9999');
  });

  it('resolveOwnedRerankInTransaction 成功返回 id，失败按原因抛 400', async () => {
    const rerank = { id: MODEL_ID, type: ModelProviderType.Rerank };
    txProviders.findOne.mockResolvedValue(rerank);
    await expect(
      service.resolveOwnedRerankInTransaction(tx as never, 'u1', MODEL_ID),
    ).resolves.toEqual({ id: MODEL_ID });

    txProviders.findOne.mockResolvedValue({
      id: MODEL_ID,
      type: ModelProviderType.Llm,
    });
    await expect(
      service.resolveOwnedRerankInTransaction(tx as never, 'u1', MODEL_ID),
    ).rejects.toThrow('该模型类型不是重排模型');

    txProviders.findOne.mockResolvedValue(null);
    await expect(
      service.resolveOwnedRerankInTransaction(tx as never, 'u1', MODEL_ID),
    ).rejects.toThrow('重排模型不存在或不属于当前用户');

    // 事务内共享锁 + 只取 id/type，不读凭证材料
    expect(txProviders.findOne).toHaveBeenCalledWith({
      where: { id: MODEL_ID, ownerId: 'u1' },
      select: { id: true, type: true },
      lock: { mode: 'pessimistic_read' },
    });
  });

  it('update 改类型时在同一事务里清除该模型的默认设置', async () => {
    const existing = makeModelProvider();
    txProviders.findOne.mockResolvedValue(existing);

    await service.update('u1', MODEL_ID, {
      type: ModelProviderType.TextEmbedding,
    });

    expect(tx.save).toHaveBeenCalledWith(existing);
    expect(txProviders.findOne).toHaveBeenCalledWith({
      where: { id: MODEL_ID, ownerId: 'u1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(defaults.clearForProvider).toHaveBeenCalledWith(tx, 'u1', MODEL_ID);
    // 知识库的重排模型引用也要在同一事务里清空（改类型不触发 FK SET NULL）
    expect(rerankReferences.clearForModel).toHaveBeenCalledWith(tx, MODEL_ID);
  });

  it('update 类型未变时不清理默认设置', async () => {
    const existing = makeModelProvider();
    txProviders.findOne.mockResolvedValue(existing);

    await service.update('u1', MODEL_ID, { type: ModelProviderType.Llm });

    expect(tx.save).toHaveBeenCalledWith(existing);
    expect(defaults.clearForProvider).not.toHaveBeenCalled();
    expect(rerankReferences.clearForModel).not.toHaveBeenCalled();
  });

  it('update 不存在或非属主 404', async () => {
    txProviders.findOne.mockResolvedValue(null);
    await expect(service.update('u2', MODEL_ID, { name: 'x' })).rejects.toThrow(
      NotFoundException,
    );
    expect(tx.save).not.toHaveBeenCalled();
  });

  it('remove 按属主删除，并在同一事务里清空知识库引用；未命中 404', async () => {
    txProviders.findOne.mockResolvedValue(makeModelProvider());
    txProviders.delete.mockResolvedValueOnce({ affected: 1 });
    await expect(service.remove('u1', MODEL_ID)).resolves.toBeNull();
    expect(rerankReferences.clearForModel).toHaveBeenCalledWith(tx, MODEL_ID);
    expect(txProviders.delete).toHaveBeenCalledWith({
      id: MODEL_ID,
      ownerId: 'u1',
    });

    txProviders.findOne.mockResolvedValue(null);
    await expect(service.remove('u1', MODEL_ID)).rejects.toThrow(
      NotFoundException,
    );
    expect(txProviders.delete).toHaveBeenCalledTimes(1);
  });

  it('create/get/list 字段集一致', async () => {
    repo.findOne.mockResolvedValue(makeModelProvider());
    const detail = await service.get('u1', MODEL_ID);
    const listed = await service.list('u1', {});
    for (const item of [detail, listed.list[0]]) {
      expect(Object.keys(item).sort((a, b) => a.localeCompare(b))).toEqual(
        MODEL_ITEM_KEYS,
      );
    }
  });

  it('别名解析兜底存在（列表分页依赖实体元数据）', () => {
    expect(
      modelAliasStub('m').metadata.findColumnWithPropertyName('id'),
    ).toEqual({ databaseName: 'id' });
  });
});
