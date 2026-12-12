import { expect, test } from '@playwright/test';

/**
 * 跨栈黄金路径：真实浏览器 → 前端 dev server（/api 代理）→ 真实 NestJS → 真实 Postgres。
 *
 * 存在的理由：另一套 e2e（`test/e2e/smoke.spec.ts`）把 `/api/**` 全部拦成假信封，
 * 后端 e2e 又只用 supertest 自己发请求——两套永不相遇，于是「后端真实响应能否被前端
 * 正确渲染」没有任何测试覆盖。本文件只钉这一条链路，不求覆盖面。
 *
 * 数据：账号与知识库名带时间戳，可反复运行而互不冲突（库在跑之前已被重建）。
 */

// 与后端 PASSWORD_PATTERN 一致（大写 + 小写 + 数字 + 符号）
const password = 'Password1!';

test('注册 → UI 登录 → 真库写入 → 整页重载后列表由真实 API 渲染', async ({
  page,
  request,
}) => {
  // 账号后缀必须在**用例体内**取：Playwright 在 CI 下会重试，模块级常量在重试时不变，
  // 第二次会撞「用户名已存在」而把真实失败掩盖成假红。
  const suffix = `${Date.now()}`;
  const username = `stack${suffix}`;
  const email = `stack${suffix}@example.com`;
  const kbName = `跨栈知识库 ${suffix}`;

  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  // 1) 注册：经前端同源代理打到真后端，落真库（唯一账号，避免与既有数据冲突）
  const registered = await request.post('/api/v1/auth/register', {
    data: { username, email, password },
  });
  expect(registered.status(), await registered.text()).toBe(201);

  // 2) UI 登录：走真实表单与真实 HTTP（顺带把真实登录响应的信封形状钉在这里，
  //    而不是只信生成的类型）
  await page.goto('/login');
  await page.getByPlaceholder('用户名或邮箱').fill(username);
  await page.locator('input[type="password"]').first().fill(password);
  const loginResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/auth/login') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '登录' }).click();
  const loginBody = (await (await loginResponse).json()) as {
    code: number;
    data: { accessToken: string };
  };
  expect(loginBody.code).toBe(0);
  // 登录落到默认页：首页暂时下线，/ 会重定向到知识库（见 routes/_layout/index.tsx）
  await expect(page).toHaveURL(/\/knowledge$/, { timeout: 20_000 });
  const accessToken = loginBody.data.accessToken;
  expect(accessToken).toBeTruthy();

  // 3) 用真实登录拿到的 access token 写一条数据 —— 证明鉴权在 浏览器 → 代理 →
  //    后端 之间是贯通的（前端把 token 存在内存里，APIRequestContext 拿不到，只能这样带）
  const created = await request.post('/api/v1/knowledge', {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { name: kbName, description: '跨栈 e2e 写入' },
  });
  expect(created.status(), await created.text()).toBe(201);

  // 4) 关键断言：整页重载（无前端内存态）后列表项仍在 ⇒ 数据来自真实 GET，
  //    而不是乐观更新残留；同时钉住卡片对真实字段（name / id）的渲染
  await page.goto('/knowledge');
  await expect(
    page.getByRole('link', { name: `打开知识库：${kbName}` }),
  ).toBeVisible({ timeout: 20_000 });

  // 整链路上不允许出现未捕获异常（网络/信封/渲染任一处错位都会在这里现形）
  expect(pageErrors).toEqual([]);
});
