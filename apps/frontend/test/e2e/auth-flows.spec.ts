import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * 认证流程 e2e：这两条分支在没有真实网络语义时测不出来。
 *
 * - 冒烟用例（smoke.spec.ts）把所有接口都 fulfill 成成功信封，于是「会话失效 → 被踢回
 *   登录页」这条守卫分支从没被真实驱动过；单测里对 _auth/_layout 的 beforeLoad 只有
 *   「导出的是函数」这种结构断言——把守卫改成空实现，整套单测仍然全绿。
 * - 401 → 刷新 → 重放同理：单测能 mock refreshTokens，但「真实浏览器里 401 触发一次
 *   刷新、重放带上新 token、页面恢复」这条串起来的行为只有 e2e 能钉住。
 *
 * 仍然不依赖后端进程：只在浏览器网络层拦请求，并按源码实际的分支形态（HTTP 401 +
 * 信封化业务码）响应。见 src/api/client.ts（refreshOn401 / doRefresh）与
 * src/routes/_layout.tsx（beforeLoad 守卫）。
 */

/** 只拦真正的后端请求：/api/v{n}/（dev 经 vite proxy）或 /v{n}/（生产形态） */
const API_PATH = /^https?:\/\/[^/]+\/(?:api\/)?v\d+\//;

const envelope = (data: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ code: 0, message: 'ok', data }),
});

/** 后端会话失效的真实形态：HTTP 401 + 信封化业务码（doRefresh 靠 status 判定过期） */
const unauthorized = () => ({
  status: 401,
  contentType: 'application/json',
  body: JSON.stringify({ code: 40101, message: '未登录' }),
});

const FAKE_USER = {
  id: 'e2e-user',
  username: 'lucy',
  nickname: '被刷新的用户',
  email: 'refreshed@example.com',
  // admin：/users 有 hasMinRole('admin') 的守卫，否则会被二次重定向到 /
  role: 'admin',
  status: 1,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const EMPTY_PAGE = {
  list: [],
  nextCursor: null,
  total: 0,
  page: 1,
  pageSize: 20,
};

/**
 * 收集控制台 error 与未捕获异常。
 *
 * 这两条用例**刻意**让接口返回 HTTP 401，浏览器会为它记一条 network 类 console error
 * （"Failed to load resource: the server responded with a status of 401"）。那是用例
 * 自己制造的噪声，按精确文案过滤；其余 console error 与页面上所有未捕获异常一律算失败。
 */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (
      /Failed to load resource: the server responded with a status of 401/.test(
        message.text(),
      )
    ) {
      return;
    }
    errors.push('[console] ' + message.text());
  });
  page.on('pageerror', (error) =>
    errors.push('[pageerror] ' + error.name + ': ' + error.message),
  );
  return errors;
}

test('未登录直接访问受保护路由会被重定向到 /login', async ({ page }) => {
  const errors = collectErrors(page);
  const apiCalls: string[] = [];

  await page.route(API_PATH, (route: Route) => {
    const url = route.request().url();
    apiCalls.push(new URL(url).pathname);
    // 无会话：刷新令牌已失效，doRefresh 见此 401 即清会话；守卫随后把人踢到 /login
    if (url.includes('/auth/refresh') || url.includes('/auth/me')) {
      return route.fulfill(unauthorized());
    }
    return route.fulfill(envelope(EMPTY_PAGE));
  });

  await page.goto('/knowledge');

  // 源码里守卫抛的是 redirect({ to: '/login' })，不带 redirect 之类 query
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByPlaceholder('用户名或邮箱')).toBeVisible();
  // 受保护页面根本没渲染：「新增知识库」是知识库页的固定入口
  await expect(page.getByText('新增知识库')).toHaveCount(0);
  // 守卫在渲染前就介入，除会话恢复外不应再打其它业务接口
  expect(apiCalls.filter((path) => !path.includes('/auth/')).length).toBe(0);

  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test('401 触发一次单飞刷新并用新 token 重放原请求', async ({ page }) => {
  const errors = collectErrors(page);
  // 刷新端点每次返回的 token：第 1 次是页面加载的会话恢复，第 2 次才是 401 触发的刷新
  const tokens = ['token-bootstrap', 'token-refreshed'];
  const refreshCalls: string[] = [];
  const listCalls: (string | undefined)[] = [];

  await page.route(API_PATH, (route: Route) => {
    const request = route.request();
    const url = request.url();
    if (url.includes('/auth/refresh')) {
      const token =
        tokens[refreshCalls.length] ??
        'token-unexpected-' + refreshCalls.length;
      refreshCalls.push(token);
      return route.fulfill(envelope({ accessToken: token }));
    }
    if (url.includes('/auth/me')) return route.fulfill(envelope(FAKE_USER));
    // 用户列表：只认刷新换来的新 token，旧 token 一律 401（= 后端认为它已过期）
    if (/\/users(\?|$)/.test(url) && request.method() === 'GET') {
      const authorization = request.headers()['authorization'];
      listCalls.push(authorization);
      if (authorization !== 'Bearer ' + tokens[1])
        return route.fulfill(unauthorized());
      return route.fulfill(
        envelope({ ...EMPTY_PAGE, list: [FAKE_USER], total: 1 }),
      );
    }
    return route.fulfill(envelope(EMPTY_PAGE));
  });

  // 首页暂时下线，/ 重定向到知识库；这里直接落在知识库，用工具条做「已渲染」判据
  await page.goto('/knowledge');
  await expect(page.getByText('新增知识库')).toBeVisible();
  // 会话恢复已完成，用掉第一次刷新
  expect(refreshCalls).toEqual([tokens[0]]);

  // 真实交互：点侧栏菜单进入用户管理，该页的列表请求才会 401
  const usersMenu = page.getByRole('link', { name: '用户管理' });
  await expect(usersMenu.first()).toBeVisible();
  await usersMenu.first().click();

  // 页面恢复正常渲染：说明 401 已被刷新 + 重放消化掉，而不是整页失败
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByText(FAKE_USER.email)).toBeVisible();

  // 401 只换来一次刷新（单飞），重放带的是刷新得到的新 token；首次请求带的是旧 token
  expect(refreshCalls).toEqual(tokens);
  expect(listCalls).toEqual(['Bearer ' + tokens[0], 'Bearer ' + tokens[1]]);
  // 没有刷新死循环，也没被踢回登录页
  expect(refreshCalls).toHaveLength(2);
  expect(new URL(page.url()).pathname).toBe('/users');

  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});
