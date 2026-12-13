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
import { enableTrustProxy } from '@test/support/e2e-trust-proxy.js';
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
  // 第二个用户（同一来源 IP）：用来验证分桶键是 userId 而不是 IP
  let token2: string;
  let userId2: string;
  let kbId: string;
  const suffix = randomUUID().slice(0, 8);

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const auth2 = () => ({ Authorization: `Bearer ${token2}` });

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

    const login2 = await registerAndLogin(server, `e2e_limit_b_${suffix}`);
    token2 = login2.accessToken;
    userId2 = login2.user.id;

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
    for (const owner of [userId, userId2]) {
      if (!owner) continue;
      await dataSource
        .getRepository(BackendFileEntity)
        .delete({ ownerId: owner });
      await dataSource.getRepository(User).delete({ id: owner });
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

  it('同一 IP 的两个用户各自分桶：超限者 429，另一用户不受牵连', async () => {
    // 本文件独占该处理器（GET /v1/ai/conversations → AiController.list）：
    // 计数键含「控制器名-处理器名」，且 ThrottlerStorage 随本测试应用实例创建，
    // 因此既不会污染其它 e2e 文件，也不会被它们的历史请求带偏。
    //
    // 配额**从真实响应头取**，不把 RateLimitModule 里的 limit 抄第二份：配置调整时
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

    // 分桶键是 userId 而不是来源 IP：user1 打满后，同一 IP 上的 user2 第一发必须仍可通行。
    // 若守卫退化成按 IP 分桶（或限流守卫跑在 JwtAuthGuard 之前读不到身份），这里会跟着 429。
    const other = await request(server)
      .get('/v1/ai/conversations')
      .set(auth2());
    expect(other.status).toBe(200);
  });

  it('并发的两个用户不串号：各 90 个请求全部 200（串号会越过单用户 100 的配额）', async () => {
    // 守卫是单例，身份来自 CLS（AsyncLocalStorage）——本补丁最核心的安全属性。
    // 交错发出 90+90 个请求：只要有任何一批被算进对方的桶，被多算的那个就会越过 100 而 429。
    // 用 GET /v1/knowledge（上一个用例用的是 /v1/ai/conversations，那里 user1 已被封 60s）
    const calls = Array.from({ length: 90 }).flatMap(() => [
      request(server).get('/v1/knowledge').set(auth()),
      request(server).get('/v1/knowledge').set(auth2()),
    ]);
    const results = await Promise.all(calls);
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
  });

  it('未登录端点按 IP 分桶，且 TRUST_PROXY 未配置时忽略 X-Forwarded-For', async () => {
    // 登录接口是公开端点（没有 userId），只能按 IP 分桶。TRUST_PROXY 未配置时
    // 后端不信任 X-Forwarded-For，所以轮换该头不会换到新配额——这正是「直接暴露时
    // 伪造 XFF 绕过限流」的防线。
    //
    // 注意这条**证明不了 main.ts 的配置挂对了**：本 app 由 TestingModule 直接创建、
    // 不经过 bootstrap()，express 默认为「不信任」，所以删掉那两行它照样绿。正向方向
    // 由文件末尾的「TRUST_PROXY 生效后……」用例覆盖（走同一条 applyTrustProxy 路径）。
    //
    // 断言「在有限次数内必然出现 429」而不是「第 11 次 429」：本文件的注册/登录
    // 也会计入同一 IP + 同一处理器的桶，写死序号会让用例随 beforeAll 的请求数漂移。
    const statuses: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const res = await request(server)
        .post('/v1/auth/login')
        .set('X-Forwarded-For', `203.0.113.${i + 1}`)
        .send({ account: `nobody_${suffix}`, password: 'WrongPassword1!' });
      statuses.push(res.status);
      if (res.status === 429) break;
    }
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.slice(0, -1).every((status) => status === 401)).toBe(true);
  });

  it('探针不进限流：/health/live 超过 IP 闸门额度也不 429', async () => {
    // 认证前的 IP 闸门是独立命名限流器（ip），而 @SkipThrottle() 默认只关 default ——
    // 探针一旦被这一层计入，600 次/分钟之后 /health/ready 就会 429，k8s 直接摘流甚至重启
    const statuses: number[] = [];
    for (let i = 0; i < 620; i += 1) {
      try {
        statuses.push((await request(server).get('/health/live')).status);
      } catch {
        // 连接层偶发错误不是限流证据：跳过，不计入 statuses
      }
    }
    // 断言「一次 429 都没有」而不是「全是 200」：本用例要钉的是限流跳过，
    // 探针自身偶发的连接层抖动不该把它变成假红
    expect(statuses.length).toBeGreaterThan(600);
    expect(statuses.filter((status) => status === 429)).toEqual([]);
  });
});

/**
 * 反向代理场景：TRUST_PROXY 生效后，未登录端点必须按真实客户端地址分桶。
 *
 * 为什么单起一个 app 实例：app.set('trust proxy', …) 是进程级 express 设置，
 * 没法在同一个实例里「先关再开」（而且会让本文件其它用例的分桶键漂移）。
 * 这条用例走的是 main.ts 同一条 applyTrustProxy 路径，因此「配置没挂上」会红。
 */
describe('TRUST_PROXY 生效后按真实客户端 IP 分桶（反向代理场景）', () => {
  let app: INestApplication<Server>;
  let server: Server;

  const badLogin = (xff: string) =>
    request(server)
      .post('/v1/auth/login')
      .set('X-Forwarded-For', xff)
      .send({ account: 'nobody_trust_proxy', password: 'WrongPassword1!' });

  beforeAll(async () => {
    ({ app, server } = await createE2eApp());
    // 与 main.ts 同一条路径（applyTrustProxy）：e2e 的 app 不经过 bootstrap()，
    // express 专有的类型断言收敛在 enableTrustProxy 里
    enableTrustProxy(app, 1);
  });

  afterAll(async () => {
    await app.close();
  });

  it('同一 X-Forwarded-For 连续超配额 → 429（说明这一跳确实被当成客户端地址）', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const res = await badLogin('198.51.100.7');
      statuses.push(res.status);
      if (res.status === 429) break;
    }
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.slice(0, -1).every((status) => status === 401)).toBe(true);
  });

  it('换 X-Forwarded-For 就是换桶：其它客户端不受上面那台影响', async () => {
    for (let i = 0; i < 12; i += 1) {
      const res = await badLogin('198.51.100.' + (100 + i));
      expect(res.status).toBe(401);
    }
  });
});

/**
 * 认证前的 IP 闸门必须在 JwtAuthGuard 之前执行：它唯一兜底的就是「认证失败」这类请求，
 * 挪到认证之后这些请求拿到 401 就结束、永远不会被计数。
 *
 * 单起一个 app 实例：计数桶随实例新建，这条用例才不依赖「本文件前面已经打了多少次」。
 */
describe('认证前 IP 闸门的位置', () => {
  let app: INestApplication<Server>;
  let server: Server;

  beforeAll(async () => {
    ({ app, server } = await createE2eApp());
    // 601 次请求要真实监听，避免 supertest 每次都临时 listen
    await app.listen(0);
  });

  afterAll(async () => {
    await app.close();
  });

  it('无效 token 洪泛已保护路由 → 401 … 401, 429（配额用完才放行 401）', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 620 && statuses.at(-1) !== 429; i += 1) {
      try {
        const res = await request(server)
          .get('/v1/knowledge')
          .set('Authorization', `Bearer not-a-real-token-${i}`);
        statuses.push(res.status);
      } catch {
        // 连接层偶发错误不是限流证据：跳过
      }
    }
    // 闸门是 600 次/分钟/处理器/IP：配额用完之前一律 401（认证失败），之后 429
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.slice(0, -1).every((status) => status === 401)).toBe(true);
    expect(statuses.length).toBeGreaterThan(600);
  });
});
