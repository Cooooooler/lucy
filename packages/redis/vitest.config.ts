import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { baseTest, coverageBase } from '../../vitest.shared.mjs';

export default defineConfig({
  // esbuild 不输出 design:paramtypes，NestJS DI 依赖该元数据，故用 SWC 转换
  plugins: [swc.vite()],
  test: {
    environment: 'node',
    globals: false,
    name: 'redis',
    ...baseTest,
    include: ['test/**/*.test.ts'],
    coverage: {
      ...coverageBase,
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/index.ts',
        'src/**/*.module.ts',
        '**/*.d.ts',
      ],
      // 全局 80 是合并门禁下限；集成测试（真实 Redis）在 CI 起服务后计入
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 85,
        statements: 90,
      },
    },
  },
});
