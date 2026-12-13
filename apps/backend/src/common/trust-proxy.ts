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
