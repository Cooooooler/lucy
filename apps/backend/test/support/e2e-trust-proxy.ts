import { applyTrustProxy } from '../../src/common/trust-proxy.js';

/**
 * 在 e2e 的应用实例上应用 TRUST_PROXY（与 `main.ts` 同一条 `applyTrustProxy` 路径）。
 *
 * 为什么单独包一层：`createE2eApp` 返回的是适配器无关的 `INestApplication`，而 trust proxy
 * 是 express 专有设置。把 `getInstance()` 的断言收敛在这一个地方：将来换适配器时只需改这里，
 * 而不是让每处 `as unknown as` 都带着「set 还在、语义已不同」的假象继续跑。
 */
export function enableTrustProxy(
  app: { getHttpAdapter(): { getInstance(): unknown } },
  hops: number,
): void {
  const expressApp = app.getHttpAdapter().getInstance() as {
    set(setting: string, value: unknown): unknown;
  };
  applyTrustProxy(expressApp, hops);
}
