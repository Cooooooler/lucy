import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { baseTest, coverageBase } from '../../vitest.shared.mjs';

export default defineConfig({
  plugins: [react()],
  test: {
    // React 19 的 act() 仅在 development 构建导出；外部 NODE_ENV=production 时
    // @testing-library/react 会因没有 act 直接报错（与 frontend 的 vitest 配置同因）
    env: {
      NODE_ENV: 'test',
    },
    environment: 'jsdom',
    globals: false,
    name: 'react-view-state',
    ...baseTest,
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.{test,spec}.{ts,tsx}'],
    coverage: {
      ...coverageBase,
      include: ['src/**/*.{ts,tsx}'],
      // index.ts 是纯 re-export；测试与测试环境桩不计覆盖率
      exclude: [
        'src/index.ts',
        'test/setup.ts',
        'src/**/*.{test,spec}.{ts,tsx}',
        '**/*.d.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
