/**
 * 各 workspace 包共用的 Vitest 配置骨架。
 *
 * 只收敛「9 份配置逐字重复」的部分：覆盖率 provider + 三个 reporter + 报告目录，
 * 以及 `allowOnly: false` 这条策略。分域阈值、include/exclude、运行环境一律留在
 * 各包自己的配置里——门禁数字必须能被单独审阅与 review，抽到共享层只会让人改错地方。
 *
 * 形制参照 trpc（根配置只声明 projects，共享部分收敛到 vitest.shared.ts）与
 * TanStack/query（配置跟随包），详见 docs/vitest-architecture-research.md。
 */

/** 覆盖率骨架：provider 与报告位置；各包在此基础上补 include/exclude/thresholds */
export const coverageBase = {
  provider: 'v8' as const,
  // text 给人看；json-summary 供 Sonar 与 CI 的覆盖率阈值；
  // json 给 PR 覆盖率评论里的「未覆盖行」明细；lcov 给 SonarCloud
  reporter: ['text', 'json-summary', 'json', 'lcov'],
  reportsDirectory: './coverage',
};

/**
 * 测试骨架：提交 it.only 会让 CI 只跑被聚焦的用例却仍然全绿，
 * 因此在配置层禁用（Vitest 默认允许），比只在 CI 侧兜底更早生效。
 */
export const baseTest = {
  allowOnly: false,
};
