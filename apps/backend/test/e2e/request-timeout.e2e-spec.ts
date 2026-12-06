import { ConfigService } from '@nestjs/config';
import type { Server } from 'node:http';
import request from 'supertest';
import { expect, it } from 'vitest';

/**
 * 请求超时（408）的真实 HTTP 用例。
 *
 * 为什么必须单独成文件、且**顶部不 import 任何会引入 `AppModule` 的模块**：
 * `@nestjs/config` 的 `ConfigModule.forRoot()` 在**模块求值期**就把 `process.env`
 * 连同 validation 的默认值一起快照下来（实测：在 `beforeAll` 里改
 * `REQUEST_TIMEOUT_MS` 再 `compile()` 仍拿到默认 120s，请求返回 200）。
 * 因此这里的做法是：先把 env 设好，再**动态 import** 脚手架——vitest 对每个 e2e
 * 文件隔离 module graph，这次 import 会让 `AppModule` 重新求值并把 1ms 读进去。
 *
 * 覆盖两条契约：
 * 1. 读请求超过阈值 → 408 + 统一中文信封；
 * 2. 写方法不设超时（避免半途失败/重试重复写入）——同一个 1ms 阈值的应用里 POST 必须成功。
 */
const TIMEOUT_MS = 1;

/**
 * 读请求：重复直到拿到一次 408。
 *
 * 1ms 阈值是一场真实的竞速——实测同一条列表路由（`GET /v1/ai/conversations`，一次
 * Postgres 查询）连打 20 次，**10 次在 1ms 内就拿到首个值而返回 200**。所以单次断言必然
 * 抖动，必须重试；上界取 20 次（0.5^20 ≈ 1e-6），同时仍能钉住契约：拦截器被删或失效时
 * 20 次全是 200，断言照样红。
 */
const MAX_ATTEMPTS = 20;

async function readUntilTimedOut(
  server: Server,
  accessToken: string,
): Promise<{ status: number; body: unknown }> {
  let last = { status: 0, body: null as unknown };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const res = await request(server)
      .get('/v1/ai/conversations?limit=20')
      .set('Authorization', `Bearer ${accessToken}`);
    last = { status: res.status, body: res.body as unknown };
    if (res.status === 408) break;
  }
  return last;
}

it('读请求超过 REQUEST_TIMEOUT_MS：408 + 中文信封；同阈值的写请求不受影响', async () => {
  process.env.REQUEST_TIMEOUT_MS = String(TIMEOUT_MS);

  const { createE2eApp, registerAndLogin } =
    await import('@test/support/e2e-auth.helper.js');
  const { app, server } = await createE2eApp();

  try {
    // 显式确认阈值真的被读到。上面那套「先设 env 再动态 import」依赖 vitest 的按文件
    // 模块隔离；一旦隔离被关掉或求值顺序变了，env 会静默不生效、用例退化成「200 也算过」。
    // 这条断言把它变成可读的失败。
    expect(Number(app.get(ConfigService).get('REQUEST_TIMEOUT_MS'))).toBe(
      TIMEOUT_MS,
    );

    // 唯一账号：本用例可脱离「先重建库」单独重跑（固定名会在第二次注册时 409）
    const suffix = `${Date.now()}`;
    const { accessToken } = await registerAndLogin(server, `timeout-${suffix}`);

    // 1) 读请求：超时 → 408，且走统一信封（不是裸 408 文本）
    const timedOut = await readUntilTimedOut(server, accessToken);
    expect(timedOut.status).toBe(408);
    expect(timedOut.body).toEqual({
      code: 408,
      message: '请求处理超时',
      data: null,
    });

    // 2) 反向断言：写方法不在超时管辖内（TimeoutInterceptor 只覆盖 GET/HEAD/OPTIONS）。
    //    若有人把它扩到 POST，这里会从 201 变成 408——正是该回归要拦的。
    const created = await request(server)
      .post('/v1/knowledge')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: `超时用例写入 ${suffix}`,
        description: 'POST 不应被超时拦截',
      });
    expect(created.status).toBe(201);
  } finally {
    delete process.env.REQUEST_TIMEOUT_MS;
    await app.close();
  }
});
