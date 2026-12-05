import { defineConfig } from 'vitest/config';

/**
 * 本地统一入口：把各包的**单测**配置聚合成 projects。
 *
 * 用途只有一个——按需跑、统一报告：`pnpm vitest --project backend-unit`、
 * `pnpm test:projects`。CI 与 `pnpm test` 仍走 turbo 逐包执行，缓存粒度不变。
 *
 * 这里**故意不收** e2e / gen 两份配置：它们需要准备好的测试库与 .env，
 * 放进默认 projects 会让「本地跑一下单测」直接失败。
 */
export default defineConfig({
  test: {
    projects: [
      'apps/backend/vitest.config.ts',
      'apps/frontend/vitest.config.ts',
      'apps/desktop/vitest.config.mts',
      'packages/shared/vitest.config.ts',
      'packages/redis/vitest.config.ts',
      'packages/file-nest/vitest.config.ts',
      'packages/react-view-state/vitest.config.ts',
    ],
  },
});
