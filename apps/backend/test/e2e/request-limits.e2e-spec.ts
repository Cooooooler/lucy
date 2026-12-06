import { BackendFileEntity } from '@/knowledge/entities/backend-file.entity.js';
import { KnowledgeBase } from '@/knowledge/entities/knowledge-base.entity.js';
import { KnowledgeDocument } from '@/knowledge/entities/knowledge-document.entity.js';
import { User } from '@/users/user.entity.js';
import { INestApplication } from '@nestjs/common';
import {
  type ApiBody,
  createE2eApp,
  registerAndLogin,
} from '@test/support/e2e-auth.helper.js';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * 请求上限的两类真实 HTTP 端到端用例：上传体积（413）与全局限流（429）。
 *
 * 为什么必须有：两者都是「在业务代码之前就返回」的行为，单测只能测到拦截器/守卫的
 * 桩，测不到真实链路——413 的状态码与中文文案来自 multer 的 `File too large` 经
 * `transformException` 变成 `PayloadTooLargeException`、再被 `AllExceptionsFilter`
 * 按 413 归一到 `HTTP_STATUS_MESSAGES[413]`；429 的计数键由 `ThrottlerGuard.generateKey`
 * 按「控制器名-处理器名-限流器名-IP」哈希，只有真实请求才能验证它落在同一条路由上。
 */

/** multer 硬顶（knowledge.controller 的 FileInterceptor limits.fileSize） */
const UPLOAD_LIMIT_BYTES = 10 * 1024 * 1024;

describe('Request size & rate limits (e2e)', () => {
  let app: INestApplication<Server>;
  let server: Server;
  let dataSource: DataSource;
  let token: string;
  let userId: string;
  let kbId: string;
  const suffix = randomUUID().slice(0, 8);

  const auth = () => ({ Authorization: `Bearer ${token}` });

  const countOf = async (
    sql: string,
    params: unknown[] = [userId],
  ): Promise<number> => {
    const rows = await dataSource.query<{ count: number | string }[]>(
      sql,
      params,
    );
    // 显式 Number()：node-pg 把 int8 解析成字符串，换列类型或 ::bigint 时
    // `'0' !== 0` 会让断言静默失真
    return Number(rows[0].count);
  };

  beforeAll(async () => {
    ({ app, server, dataSource } = await createE2eApp());
    // 限流用例要连发 100+ 次请求：先真实监听，避免 supertest 为每次请求临时 listen
    await app.listen(0);
    expect((server.address() as AddressInfo).port).toBeGreaterThan(0);

    const login = await registerAndLogin(server, `e2e_limit_${suffix}`);
    token = login.accessToken;
    userId = login.user.id;

    const created = await request(server)
      .post('/v1/knowledge')
      .set(auth())
      .send({ name: `${suffix}-limit`, description: '上传体积用例的容器' })
      .expect(201);
    kbId = (created.body as ApiBody<{ id: string }>).data.id;
  });

  afterAll(async () => {
    // 经仓储删除（而不是裸表名 + 手写级联顺序）：外键与级联由实体声明决定，
    // 将来新增关联表时这里不会漏删，也不会因为顺序写错而报 FK 冲突
    // beforeAll 可能在 registerAndLogin 之后、建库之前就失败：那时 kbId 仍是 undefined，
    // 直接 delete({ id: undefined }) 会抛错并把真正的失败盖掉，所以逐段判断
    if (kbId) {
      await dataSource
        .getRepository(KnowledgeDocument)
        .delete({ knowledgeBaseId: kbId });
      await dataSource.getRepository(KnowledgeBase).delete({ id: kbId });
    }
    if (userId) {
      await dataSource
        .getRepository(BackendFileEntity)
        .delete({ ownerId: userId });
      await dataSource.getRepository(User).delete({ id: userId });
    }
    await app.close();
  });

  it('未超限的小文件正常上传（证明下面的 413 只由体积触发，不是端点恒失败）', async () => {
    const small = Buffer.alloc(64 * 1024, 0x61);
    const res = await request(server)
      .post(`/v1/knowledge/${kbId}/documents`)
      .set(auth())
      .attach('file', small, 'small.txt')
      .expect(201);
    const doc = (res.body as ApiBody<{ id: string; size: number }>).data;
    expect(doc.size).toBe(small.byteLength);

    // 用例自清理：删掉这条文档，后续「超限不落库」的计数断言从 0 起算
    await request(server)
      .delete(`/v1/knowledge/${kbId}/documents/${doc.id}`)
      .set(auth())
      .expect(200);
    expect(
      await countOf(
        'SELECT count(*)::int AS count FROM knowledge_documents WHERE knowledge_base_id = $1',
        [kbId],
      ),
    ).toBe(0);
  });

  it('上传超过 10MB：413 + 中文文案，且不留下任何文档行或文件行', async () => {
    const oversize = Buffer.alloc(UPLOAD_LIMIT_BYTES + 1024, 0x61);

    const res = await request(server)
      .post(`/v1/knowledge/${kbId}/documents`)
      .set(auth())
      .attach('file', oversize, 'oversize.txt');

    // multer 的 `File too large` → PayloadTooLargeException(413)，文案由过滤器按状态归一
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      code: 413,
      message: '请求内容过大',
      data: null,
    });

    // 校验在处理器之前就失败：既没有文档行，也没有文件元数据行
    expect(
      await countOf(
        'SELECT count(*)::int AS count FROM knowledge_documents WHERE knowledge_base_id = $1',
        [kbId],
      ),
    ).toBe(0);
    expect(
      await countOf(
        'SELECT count(*)::int AS count FROM files WHERE owner_id = $1',
      ),
    ).toBe(0);
  });

  it('同一 IP 对同一路由超过配额的请求 → 429 + 中文文案', async () => {
    // 本文件独占该处理器（GET /v1/ai/conversations → AiController.list）：
    // 计数键含「控制器名-处理器名」，且 ThrottlerStorage 随本测试应用实例创建，
    // 因此既不会污染其它 e2e 文件，也不会被它们的历史请求带偏。
    //
    // 配额**从真实响应头取**，不把 CommonModule 里的 limit 抄第二份：配置调整时
    // 这条用例自动跟随；而每次请求都断言 200，被限流时能指出具体是第几次。
    const first = await request(server).get('/v1/ai/conversations').set(auth());
    expect(first.status).toBe(200);
    const limit = Number(first.headers['x-ratelimit-limit']);
    expect(Number.isInteger(limit) && limit > 0).toBe(true);

    for (let i = 1; i < limit; i += 1) {
      const res = await request(server).get('/v1/ai/conversations').set(auth());
      expect(res.status, `第 ${i + 1} 次请求（配额 ${limit}）不该被限流`).toBe(
        200,
      );
    }

    const blocked = await request(server)
      .get('/v1/ai/conversations')
      .set(auth());
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({
      code: 429,
      message: '请求过于频繁，请稍后再试',
      data: null,
    });
  });
});
