import { AppLogger } from '@/common/app-logger.service.js';
import type { BaseUrlPolicy } from '@/common/base-url-guard.js';
import { OUTBOUND_FETCH_PUBLIC_ONLY } from '@/common/guarded-fetch.service.js';
import { OUTBOUND_USER_BASE_URL_POLICY } from '@/common/outbound-allowlist.js';
import { OllamaCatalogService } from '@/model-provider/ollama-catalog.service.js';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
} from '@nestjs/common';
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

  // 用真实 Response：服务端按字节上限流式读取，桩对象拿不到 headers/body.getReader()
  const okResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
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

    const result = await service.list('http://localhost:11434', 'owner-1');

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

    await service.list('http://host:11434/ollama/?token=x#frag', 'owner-1');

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

    await expect(
      service.list('http://localhost:11434', 'owner-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('地址带 userinfo 时 400 且不外呼（undici 不接受带凭据的 URL）', async () => {
    await expect(
      service.list('http://user:pass@localhost:11434', 'owner-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('条目数超过上限时 502，不做同步大循环', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        models: Array.from({ length: 1001 }, (_, index) => ({
          name: `m${index}`,
        })),
      }),
    );

    const error = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).message).toBe(
      '该地址返回的模型数量异常，请确认是 Ollama 地址',
    );
  });

  it('非 2xx 与网络错误都归因为 502，且文案不含主机/栈', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 404 }));
    const notFound = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((error: unknown) => error);
    expect(notFound).toBeInstanceOf(BadGatewayException);
    expect((notFound as BadGatewayException).message).toBe(
      '该地址未返回模型列表（HTTP 404），请确认是 Ollama 地址',
    );

    fetchMock.mockRejectedValue(
      new Error('fetch failed: ECONNREFUSED 127.0.0.1'),
    );
    const offline = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((error: unknown) => error);
    expect(offline).toBeInstanceOf(BadGatewayException);
    expect((offline as BadGatewayException).message).toBe(
      '无法连接该地址的 Ollama 服务，请检查地址',
    );
    // 原始错误只进日志，不进入面向用户的文案
    expect(loggerWarn).toHaveBeenCalled();
  });

  it('200 但不是 Ollama 结构时报 502，不用空列表掩盖地址写错', async () => {
    fetchMock.mockResolvedValue(okResponse({ detail: 'not found' }));
    await expect(
      service.list('http://localhost:11434', 'owner-1'),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('200 但 body 不是 JSON（反代回了 HTML）同样报「不是 Ollama 模型列表」', async () => {
    fetchMock.mockResolvedValue(
      new Response('<!doctype html><title>404</title>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );

    const error = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).message).toBe(
      '该地址返回的不是 Ollama 模型列表，请确认是 Ollama 地址',
    );
  });

  it('应答体超过上限时直接 502，不把整份 JSON 读进内存', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(9 * 1024 * 1024) }),
      body: null,
    });

    const error = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).message).toBe(
      '该地址返回的内容过大，请确认是 Ollama 地址',
    );
  });

  it('超时归因为 504「连接超时」，与网络错误分开', async () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    fetchMock.mockRejectedValue(timeout);

    const error = await service
      .list('http://localhost:11434', 'owner-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GatewayTimeoutException);
    expect((error as GatewayTimeoutException).message).toBe(
      '连接该地址超时，请检查地址与服务状态',
    );
  });

  it('失败日志只记主机：用户填的 baseUrl 可能带查询串凭证', async () => {
    fetchMock.mockRejectedValue(new Error('boom'));

    await service
      .list('http://host.lan:11434/ollama?token=abc', 'owner-1')
      .catch(() => undefined);

    const fields = loggerWarn.mock.calls[0][0] as {
      host: string;
      ownerId: string;
    };
    expect(fields.host).toBe('host.lan');
    // 白名单是全局的：失败日志必须留下「谁在用这条外呼」
    expect(fields.ownerId).toBe('owner-1');
    // 原始地址（含查询串）不进日志
    expect(JSON.stringify(loggerWarn.mock.calls[0])).not.toContain('token');
  });
});
