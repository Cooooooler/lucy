/**
 * 从 TRUST_PROXY 解析 express 的 `trust proxy` 跳数；0 表示不信任任何 `X-Forwarded-*`。
 *
 * 入参由调用方经 `ConfigService` 取（`main.ts`），不在这里直读 `process.env`：理由同
 * `cors.ts`——env 的取值/校验集中在 `envValidationSchema` 一处。
 *
 * 只认十进制整数（允许首尾空白）；空串、负数、小数、`0x10`/`1e3` 这类 `Number()` 会接受
 * 但明显不是跳数的写法一律落成 0（不信任）而不是抛错：配错的两种后果不对称，少信任只是把
 * 所有人算成网关那一个 IP（可见、可修），多信任会让客户端伪造 `X-Forwarded-For` 绕过限流。
 */
/** 跳数上界：写大了等于「信任任意转发头」。schema 与本函数共用这一个常量，避免两处边界漂移 */
export const MAX_TRUST_PROXY_HOPS = 10;

export function resolveTrustProxy(env: unknown): number {
  // 只认「十进制整数」：.env 里可能出现 ' 1 ' / '1\n'（true → 1），而 '0x10'、'1.5'、
  // '1e3' 这类 Number() 也会接受却明显不是跳数，一律按「不信任」处理
  const text =
    typeof env === 'string'
      ? env.trim()
      : typeof env === 'number'
        ? String(env)
        : '';
  if (!/^\d+$/.test(text)) return 0;
  const hops = Number(text);
  return hops > 0 && hops <= MAX_TRUST_PROXY_HOPS ? hops : 0;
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
