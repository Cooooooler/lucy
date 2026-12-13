/**
 * 从 TRUST_PROXY 解析 express 的 `trust proxy` 跳数；0 表示不信任任何 `X-Forwarded-*`。
 *
 * 入参由调用方经 `ConfigService` 取（`main.ts`），不在这里直读 `process.env`：理由同
 * `cors.ts`——env 的取值/校验集中在 `envValidationSchema` 一处。
 *
 * 非整数/负数/空串一律落成 0（不信任）而不是抛错：这一项配错的两种后果不对称，
 * 少信任只是把所有人算成网关那一个 IP（可见、可修），多信任会让客户端伪造
 * `X-Forwarded-For` 绕过限流。
 */
export function resolveTrustProxy(env: unknown): number {
  const hops = Number(env);
  return Number.isInteger(hops) && hops > 0 ? hops : 0;
}

/**
 * 把跳数应用到 express 上；0 表示不动（保持「不信任任何 `X-Forwarded-*`」的默认）。
 *
 * 抽成函数是为了让 e2e 与 `main.ts` 走同一条应用路径：e2e 的 app 由 TestingModule 直接
 * 创建，不经过 `bootstrap()`，否则「`main.ts` 里那两行被删掉」在测试里完全看不出来。
 */
export function applyTrustProxy(
  app: { set(setting: string, value: unknown): unknown },
  hops: number,
): void {
  if (hops > 0) app.set('trust proxy', hops);
}
