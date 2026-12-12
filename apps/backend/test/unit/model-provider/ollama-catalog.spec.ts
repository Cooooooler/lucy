import { AppLogger } from '@/common/app-logger.service.js';
import type { BaseUrlPolicy } from '@/common/base-url-guard.js';
import { OUTBOUND_FETCH_PUBLIC_ONLY } from '@/common/guarded-fetch.service.js';
import { OUTBOUND_USER_BASE_URL_POLICY } from '@/common/outbound-allowlist.js';
import { OllamaCatalogService } from '@/model-provider/ollama-catalog.service.js';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('OllamaCatalogService', () => {
  const fetchMock = vi.fn();
  // 持有 warnWith 的 mock 引用再断言：`expect(logger.warnWith)` 会触发 unbound-method
  const loggerWarn = vi.fn();
  const logger = {
    log: vi.fn(),
    warnWith: loggerWarn,
  } as unknown as AppLogger;
  const config = {
    get: (_key: string, fallback: number) => fallback,
  } as unknown as ConfigService;
  // 默认放行私网（与本地 Ollama 的部署一致）；需要时单条用例改成只许公网
  let policy: BaseUrlPolicy;

  let service: OllamaCatalogService;

  const okResponse = (body: unknown) => ({
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    policy = { allowPrivateHosts: true };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OllamaCatalogService,
        { provide: AppLogger, useValue: logger },
        { provide: ConfigService, useValue: config },
        { provide: OUTBOUND_FETCH_PUBLIC_ONLY, useValue: fetchMock },
        {
          provide: OUTBOUND_USER_BASE_URL_POLICY,
          useValue: policy,
        },
      ],
    }).compile();
    service = moduleRef.get(OllamaCatalogService);
  });

  it('请求 <baseUrl>/api/tags 并归一字段，容错缺字段与坏条目', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        models: [
          {
            name: 'qwen3.5:9b',
            size: 6_600_000_000,
            details: {
              parameter_size: '9.7B',
              quantization_level: 'Q4_K_M',
              context_length: 262144,
            },
            capabilities: ['completion', 'tools', 42],
          },
          // 老版本 Ollama：没有 details / capabilities
          { name: 'legacy:latest' },
          // 只有 model 字段
          { model: 'fallback:latest' },
          // 取不到名字：丢弃
          { size: 1 },
          null,
        ],
      }),
    );

    const result = await service.list('http://localhost:11434');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:11434/api/tags');
    expect(result.models).toEqual([
      {
        name: 'qwen3.5:9b',
        parameterSize: '9.7B',
        quantizationLevel: 'Q4_K_M',
        contextLength: 262144,
        capabilities: ['completion', 'tools'],
      },
      {
        name: 'legacy:latest',
        parameterSize: null,
        quantizationLevel: null,
        contextLength: 0,
        capabilities: [],
      },
      {
        name: 'fallback:latest',
        parameterSize: null,
        quantizationLevel: null,
        contextLength: 0,
        capabilities: [],
      },
    ]);
  });

  it('基址带子路径时保留前缀（反代挂在 /ollama 下）', async () => {
    fetchMock.mockResolvedValue(okResponse({ models: [] }));

    await service.list('http://host:11434/ollama/?token=x#frag');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://host:11434/ollama/api/tags',
    );
  });

  it('主机未被放行时 400 且不发起外呼（与保存期同一判据）', async () => {
    policy = { allowPrivateHosts: false };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OllamaCatalogService,
        { provide: AppLogger, useValue: logger },
        { provide: ConfigService, useValue: config },
        { provide: OUTBOUND_FETCH_PUBLIC_ONLY, useValue: fetchMock },
        { provide: OUTBOUND_USER_BASE_URL_POLICY, useValue: policy },
      ],
    }).compile();
    service = moduleRef.get(OllamaCatalogService);

    await expect(service.list('http://localhost:11434')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('非 2xx 与网络错误都归因为 502，且文案不含主机/栈', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    const notFound = await service
      .list('http://localhost:11434')
      .catch((error: unknown) => error);
    expect(notFound).toBeInstanceOf(BadGatewayException);
    expect((notFound as BadGatewayException).message).toBe(
      '该地址未返回模型列表（HTTP 404），请确认是 Ollama 地址',
    );

    fetchMock.mockRejectedValue(
      new Error('fetch failed: ECONNREFUSED 127.0.0.1'),
    );
    const offline = await service
      .list('http://localhost:11434')
      .catch((error: unknown) => error);
    expect(offline).toBeInstanceOf(BadGatewayException);
    expect((offline as BadGatewayException).message).toBe(
      '无法连接该地址的 Ollama 服务，请检查地址',
    );
    // 原始错误只进日志，不进入面向用户的文案
    expect(loggerWarn).toHaveBeenCalled();
  });

  it('应答不是 Ollama 结构时返回空列表而不是伪造模型', async () => {
    fetchMock.mockResolvedValue(okResponse({ detail: 'not found' }));
    const result = await service.list('http://localhost:11434');
    expect(result.models).toEqual([]);
  });
});
