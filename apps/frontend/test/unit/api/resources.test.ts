/** 知识库 / 模型供应商 / 用户 / 消息广播。vi.mock 是文件级 hoisted：三份源的
 *  vi.mock('@/stores/auth') 完全相同，此处即其超集；messages 不碰 fetch，共用 beforeEach 无影响。 */
import {
  addDocumentApi,
  createKnowledgeBaseApi,
  deleteDocumentApi,
  deleteKnowledgeBaseApi,
  getDocumentApi,
  getKnowledgeBaseApi,
  listDocumentsApi,
  listKnowledgeBasesApi,
  updateKnowledgeBaseApi,
  updateKnowledgeVisibilityApi,
} from '@/api/knowledge.js';
import { emitApiSuccessMessage, onApiSuccessMessage } from '@/api/messages';
import {
  createModelProviderApi,
  deleteModelProviderApi,
  getModelProviderApi,
  getModelProviderDefaultsApi,
  listModelProvidersApi,
  testModelProviderConnectionApi,
  updateModelProviderApi,
  updateModelProviderDefaultsApi,
} from '@/api/model-provider.js';
import type { KnowledgeBase, ModelProvider } from '@/api/types.js';
import {
  deleteUserApi,
  getUserApi,
  listUsersApi,
  updateUserRoleApi,
  updateUserStatusApi,
} from '@/api/users.js';
import {
  makeDocument,
  makeDocumentListItem,
  makeUser,
} from '@test/support/fixtures';
import { baseKb } from '@test/support/knowledge-test-fixture';
import { baseModel } from '@test/support/model-provider-test-fixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// 保留真实 http（走真实 fetch 与完整插件链），仅覆盖 authStore 以便注入 Bearer
vi.mock('@/stores/auth', () => ({
  authStore: { get: () => ({ accessToken: 'test-token' }) },
  applyTokens: vi.fn(),
  handleSessionExpired: vi.fn(),
}));

const fetchMock = vi.fn();
const okEnvelope = (data: unknown) =>
  new Response(JSON.stringify({ code: 0, message: 'ok', data }), {
    status: 200,
  });

// 与 test/support 的 baseKb / baseModel 同值，仅保留源用例的调用形状
const makeKnowledgeBase = (overrides: Partial<KnowledgeBase> = {}) => ({
  ...baseKb,
  ...overrides,
});
const makeModel = (overrides: Partial<ModelProvider> = {}) => ({
  ...baseModel,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});
describe('api/knowledge', () => {
  it('createKnowledgeBaseApi 调用 POST /knowledge', async () => {
    const kb = makeKnowledgeBase();
    fetchMock.mockResolvedValueOnce(okEnvelope(kb));
    const result = await createKnowledgeBaseApi({
      name: '产品文档',
      description: '这是一段描述',
      visibility: 'public',
    });
    expect(result).toEqual(kb);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          name: '产品文档',
          description: '这是一段描述',
          visibility: 'public',
        }),
      }),
    );
  });
  it('listKnowledgeBasesApi 携带游标/每页条数/过滤参数', async () => {
    const data = {
      list: [makeKnowledgeBase()],
      nextCursor: 'next-cursor',
    };
    fetchMock.mockResolvedValueOnce(okEnvelope(data));
    const result = await listKnowledgeBasesApi({
      limit: 10,
      cursor: 'abc',
      visibility: 'public',
      name: '产品',
    });
    expect(result).toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge?limit=10&cursor=abc&visibility=public&name=%E4%BA%A7%E5%93%81',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('getKnowledgeBaseApi 调用 GET 详情', async () => {
    const kb = makeKnowledgeBase();
    fetchMock.mockResolvedValueOnce(okEnvelope(kb));
    await expect(getKnowledgeBaseApi('kb1')).resolves.toEqual(kb);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('updateKnowledgeBaseApi 调用 PATCH', async () => {
    const kb = makeKnowledgeBase({ name: '新标题' });
    fetchMock.mockResolvedValueOnce(okEnvelope(kb));
    const result = await updateKnowledgeBaseApi('kb1', {
      name: '新标题',
      visibility: 'private',
    });
    expect(result).toEqual(kb);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: '新标题', visibility: 'private' }),
      }),
    );
  });
  it('updateKnowledgeVisibilityApi 调用独立的 PATCH /visibility', async () => {
    const kb = makeKnowledgeBase({ visibility: 'public' });
    fetchMock.mockResolvedValueOnce(okEnvelope(kb));
    const result = await updateKnowledgeVisibilityApi('kb1', 'public');
    expect(result).toEqual(kb);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1/visibility',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ visibility: 'public' }),
      }),
    );
  });
  it('deleteKnowledgeBaseApi 调用 DELETE', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(null));
    await expect(deleteKnowledgeBaseApi('kb1')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
  it('addDocumentApi 以 FormData 上传文件并去除 Content-Type', async () => {
    const doc = makeDocument();
    fetchMock.mockResolvedValueOnce(okEnvelope(doc));
    const file = new File(['hello'], 'intro.md', { type: 'text/markdown' });
    const result = await addDocumentApi('kb1', file);
    expect(result).toEqual(doc);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/knowledge/kb1/documents');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toEqual(file);
    expect(new Headers(init.headers).get('Content-Type')).toBeNull();
  });
  it('listDocumentsApi 携带页码/每页条数/关键字参数', async () => {
    const data = {
      list: [makeDocumentListItem()],
      total: 1,
      page: 2,
      pageSize: 20,
    };
    fetchMock.mockResolvedValueOnce(okEnvelope(data));
    const result = await listDocumentsApi('kb1', {
      page: 2,
      pageSize: 20,
      keyword: 'hello',
    });
    expect(result).toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1/documents?page=2&pageSize=20&keyword=hello',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('getDocumentApi 调用 GET 文档详情', async () => {
    const doc = makeDocument();
    fetchMock.mockResolvedValueOnce(okEnvelope(doc));
    await expect(getDocumentApi('kb1', 'd1')).resolves.toEqual(doc);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1/documents/d1',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('deleteDocumentApi 调用 DELETE 文档', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(null));
    await expect(deleteDocumentApi('kb1', 'd1')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/knowledge/kb1/documents/d1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
describe('api/model-provider', () => {
  it('createModelProviderApi 调用 POST /model-providers', async () => {
    const model = makeModel();
    fetchMock.mockResolvedValueOnce(okEnvelope(model));
    const created = await createModelProviderApi({
      name: 'gpt-4o-mini',
      type: 'llm',
      vendor: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      contextLength: 128000,
      apiKey: 'sk-secret',
    });
    expect(created).toEqual(model);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          name: 'gpt-4o-mini',
          type: 'llm',
          vendor: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          contextLength: 128000,
          apiKey: 'sk-secret',
        }),
      }),
    );
  });
  it('listModelProvidersApi 携带游标/每页条数/过滤参数', async () => {
    const data = { list: [makeModel()], nextCursor: 'next-cursor' };
    fetchMock.mockResolvedValueOnce(okEnvelope(data));
    const result = await listModelProvidersApi({
      limit: 10,
      cursor: 'abc',
      type: 'llm',
      name: 'gpt',
    });
    expect(result).toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers?limit=10&cursor=abc&type=llm&name=gpt',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('getModelProviderApi 调用 GET 详情', async () => {
    const model = makeModel();
    fetchMock.mockResolvedValueOnce(okEnvelope(model));
    await expect(getModelProviderApi('m1')).resolves.toEqual(model);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/m1',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('updateModelProviderApi 调用 PATCH', async () => {
    const model = makeModel({ name: '新名称' });
    fetchMock.mockResolvedValueOnce(okEnvelope(model));
    const result = await updateModelProviderApi('m1', { name: '新名称' });
    expect(result).toEqual(model);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/m1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: '新名称' }),
      }),
    );
  });
  it('deleteModelProviderApi 调用 DELETE', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(null));
    await expect(deleteModelProviderApi('m1')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/m1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
  it('getModelProviderDefaultsApi 调用 GET 默认模型设置', async () => {
    const data = {
      defaults: [{ type: 'llm', modelProviderId: 'm1' }],
    };
    fetchMock.mockResolvedValueOnce(okEnvelope(data));
    await expect(getModelProviderDefaultsApi()).resolves.toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/defaults',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('updateModelProviderDefaultsApi 调用 PUT 整体替换', async () => {
    const input = {
      defaults: [{ type: 'llm' as const, modelProviderId: null }],
    };
    const data = { defaults: [{ type: 'llm', modelProviderId: null }] };
    fetchMock.mockResolvedValueOnce(okEnvelope(data));
    await expect(updateModelProviderDefaultsApi(input)).resolves.toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/defaults',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    );
  });
  it('testModelProviderConnectionApi 调用 POST test-connection', async () => {
    const result = {
      ok: true,
      message: '连接成功',
      latencyMs: 120,
      detail: '回复：你好',
    };
    fetchMock.mockResolvedValueOnce(okEnvelope(result));
    await expect(testModelProviderConnectionApi('m1')).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/model-providers/m1/test-connection',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
describe('api/users', () => {
  it('listUsersApi 调用 GET /users 并透传查询参数', async () => {
    fetchMock.mockResolvedValueOnce(
      okEnvelope({ list: [makeUser()], total: 1, page: 1, pageSize: 20 }),
    );
    const result = await listUsersApi({
      page: 1,
      pageSize: 20,
      status: 1,
      keyword: 'ali',
    });
    expect(result.total).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users?page=1&pageSize=20&status=1&keyword=ali',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('getUserApi 调用 GET /users/:id', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(makeUser()));
    const result = await getUserApi('u1');
    expect(result.id).toBe('1');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users/u1',
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('updateUserStatusApi 调用 PATCH /users/:id/status', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(makeUser({ status: 0 })));
    const result = await updateUserStatusApi({
      id: 'u1',
      input: { status: 0 },
    });
    expect(result.status).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users/u1/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 0 }),
      }),
    );
  });
  it('updateUserRoleApi 调用 PATCH /users/:id/role', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(makeUser({ role: 'admin' })));
    const result = await updateUserRoleApi({
      id: 'u1',
      input: { role: 'admin' },
    });
    expect(result.role).toBe('admin');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users/u1/role',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ role: 'admin' }),
      }),
    );
  });
  it('deleteUserApi 调用 DELETE /users/:id', async () => {
    fetchMock.mockResolvedValueOnce(okEnvelope(null));
    await deleteUserApi('u1');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/users/u1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
describe('api/messages', () => {
  it('广播触达所有订阅者', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = onApiSuccessMessage(a);
    const offB = onApiSuccessMessage(b);
    try {
      emitApiSuccessMessage('登录成功');
      expect(a).toHaveBeenCalledWith('登录成功');
      expect(b).toHaveBeenCalledWith('登录成功');
    } finally {
      offA();
      offB();
    }
  });
  it('退订后不再收到', () => {
    const listener = vi.fn();
    const off = onApiSuccessMessage(listener);
    off();
    emitApiSuccessMessage('登录成功');
    expect(listener).not.toHaveBeenCalled();
  });
  it('重复退订不抛错', () => {
    const off = onApiSuccessMessage(vi.fn());
    off();
    expect(() => off()).not.toThrow();
  });
  it('单个订阅者抛错不影响其余订阅者，也不向外抛', () => {
    const bad = vi.fn(() => {
      throw new Error('toast boom');
    });
    const good = vi.fn();
    const offBad = onApiSuccessMessage(bad);
    const offGood = onApiSuccessMessage(good);
    try {
      expect(() => emitApiSuccessMessage('登录成功')).not.toThrow();
      expect(bad).toHaveBeenCalledWith('登录成功');
      expect(good).toHaveBeenCalledWith('登录成功');
    } finally {
      offBad();
      offGood();
    }
  });
  it('广播期间同步退订不跳过其余订阅者', () => {
    const order: string[] = [];
    let offFirst!: () => void;
    offFirst = onApiSuccessMessage(() => {
      order.push('first');
      offFirst();
    });
    const offSecond = onApiSuccessMessage(() => {
      order.push('second');
    });
    try {
      emitApiSuccessMessage('登录成功');
      expect(order).toEqual(['first', 'second']);
    } finally {
      offFirst();
      offSecond();
    }
  });
});
