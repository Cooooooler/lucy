import { defineConfig, devices } from '@playwright/test';

/**
 * 跨栈 e2e（真后端 + 真浏览器）。与 `playwright.config.ts`（全网络拦截的冒烟）互补：
 *
 * 冒烟那套把 `/api/**` 全拦成假信封，于是「后端真实响应 → 前端真实渲染」这条接缝
 * 从来没被任何测试跑过——字段名、信封形状、分页游标、错误文案、HttpOnly refresh
 * cookie 的真实浏览器语义，全部只在类型层（`pnpm typegen`）挡着。本配置补上这一段：
 * 不拦任何请求，前端 dev server 的 `/api` 代理打到真实 NestJS，NestJS 连真 Postgres。
 *
 * 依赖：本机 Postgres（可用 `E2E_DB_*` 指向别处，见 test/support/e2e-db-config.ts）与
 * Redis。库由 `test:e2e:stack` 脚本先用 `prepare-e2e-db.ts` 重建为 `lucy_test`，
 * 因此这里让后端 `DB_NAME=lucy_test` 启动——绝不指向开发库。
 */
export default defineConfig({
  testDir: './test/stack',
  // 共享一个数据库与一份后端进程：串行跑，避免互相看到对方的写入
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    // 5175 而不是 5173/5174：那两个分别是浏览器 dev 与 Electron renderer 的固定端口，
    // 本机一旦开着 `pnpm dev`，跨栈套件就会和它们抢端口。
    baseURL: 'http://127.0.0.1:5175',
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // 真后端：nest start（走 tsc，保留 design:paramtypes；tsx/esbuild 会丢装饰器元数据）。
      // 固定 3100 而不是默认的 3000：3000 上常驻着开发用的后端，抢端口会 EADDRINUSE，
      // 而"复用"它等于让用例往开发库写数据。
      command: 'pnpm --filter @lucy/backend start',
      url: 'http://127.0.0.1:3100/health/ready',
      env: { DB_NAME: 'lucy_test', PORT: '3100' },
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      stderr: 'pipe',
      // nest start 会再 fork 一个 node 子进程；只 SIGKILL 父进程会留下孤儿占住端口
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    {
      command: 'pnpm exec vite --host 127.0.0.1 --port 5175 --strictPort',
      url: 'http://127.0.0.1:5175',
      // 代理目标由本行 env 注入；复用本机已在跑的 dev server 会沿用**它自己**的目标
      // （默认 3000），于是请求打到空端口变 502 —— 这里必须自己拉起。
      env: { LUCY_DEV_API_TARGET: 'http://127.0.0.1:3100' },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
  ],
});
