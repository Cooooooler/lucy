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

/**
 * 用指定阈值启动一个真实应用。
 *
 * ⚠️ 这个 helper **依赖 vitest 的按文件模块隔离**（默认开启，`vitest.e2e.config.ts`
 * 没关它）：只有在本文件首次 `import()` 时 `AppModule` 才重新求值、`ConfigModule.forRoot()`
 * 才会读到刚设的 env。若将来把 `isolate` 关掉（vitest 的性能提示会建议这么做），env 会
 * 静默不生效——所以返回前显式断言「阈值确实被读到了」，把静默退化变成可读失败。
 */
async function startAppWithTimeout(
  timeoutMs: number,
): Promise<Awaited<ReturnType<typeof createE2eApp>>> {
  process.env.REQUEST_TIMEOUT_MS = String(timeoutMs);
  const { createE2eApp } = await import('@test/support/e2e-auth.helper.js');
  const built = await createE2eApp();
  const effective = Number(
    built.app.get(ConfigService).get('REQUEST_TIMEOUT_MS'),
  );
  if (effective !== timeoutMs) {
    await built.app.close();
    throw new Error(
      `REQUEST_TIMEOUT_MS 未生效（期望 ${timeoutMs}，实际 ${effective}）：` +
        '说明模块求值早于 env 设置——检查 vitest 的 isolate 配置',
    );
  }
  return built;
}

async function readUntilTimedOut(
  server: Server,
  accessToken: string,
): Promise<{ status: number; body: unknown }> {
  const seen: number[] = [];
  let last = { status: 0, body: null as unknown };
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const res = await request(server)
      .get('/v1/ai/conversations?limit=20')
      .set('Authorization', `Bearer ${accessToken}`);
    last = { status: res.status, body: res.body as unknown };
    seen.push(res.status);
    if (res.status === 408) break;
  }
  if (last.status !== 408) {
    // 把「尝试了几次、每次都拿到什么」带进失败信息，便于区分
    // 「拦截器失效（全 200）」与「竞速恰好没触发（次数不够）」
    throw new Error(
      `${MAX_ATTEMPTS} 次读请求都没拿到 408：statuses=${JSON.stringify(seen)} last=${JSON.stringify(last.body)}`,
    );
  }
  return last;
}

it('读请求超过 REQUEST_TIMEOUT_MS：408 + 中文信封；同阈值的写请求不受影响', async () => {
  const { app, server } = await startAppWithTimeout(TIMEOUT_MS);
  const { registerAndLogin } = await import('@test/support/e2e-auth.helper.js');

  try {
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
