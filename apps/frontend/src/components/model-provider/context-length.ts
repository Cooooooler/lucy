import {
  MODEL_CONTEXT_LENGTH_MAX,
  MODEL_CONTEXT_LENGTH_MIN,
} from '@lucy/shared';

/**
 * 上下文长度在 UI 上以 k（一千 token）为单位录入与展示，接口与数据库仍是 token 数：
 * 换算只发生在这一层，前后端不各持一套单位。
 */
const TOKENS_PER_K = 1000;

/** k 的录入上下界由契约里的 token 上下界换算，不另写一套数字 */
export const CONTEXT_LENGTH_K_MIN = MODEL_CONTEXT_LENGTH_MIN / TOKENS_PER_K;
export const CONTEXT_LENGTH_K_MAX = MODEL_CONTEXT_LENGTH_MAX / TOKENS_PER_K;

/**
 * token 数 → 整数 k（回填表单）。
 *
 * UI 只用整数 k：向下取整而不是四舍五入，32768 这类常见值读作 32k（与默认值同口径），
 * 也避免四舍五入把窗口报大（大了会让上下文预算超发）。低于 1k 的存量值钉到 1。
 */
export function toContextLengthK(tokens: number): number {
  return Math.max(1, Math.floor(tokens / TOKENS_PER_K));
}

/** 整数 k → token 数（提交前换算；k 已是整数，这里只抹浮点尾差） */
export function fromContextLengthK(k: number): number {
  return Math.round(k * TOKENS_PER_K);
}

/** 卡片展示：128000 → "128k"，32768 → "32k" */
export function formatContextLengthK(tokens: number): string {
  return `${toContextLengthK(tokens)}k`;
}

// ==== 滑块（拖动选择上下文长度）==========================================
// 上下文长度跨 4 个数量级（1k → 10000k）：线性刻度会把 8k/32k/128k 全挤在最左端，
// 拖一格就跳几十 k，故位置取对数刻度。位置本身是 0..SLIDER_STEPS 的整数，
// 再由下面的换算得出 k——拖动精度在半档处约 1%，要精确值就用同一行的输入框。

/** 位置上限：1200 级足够细，又不会让拖动手感变卡 */
const SLIDER_STEPS = 1000;
/** 滑块下界取 1k：再小的值（契约允许 0.001k）只能靠输入框填 */
const SLIDER_MIN_K = 1;
const LOG_SPAN = Math.log(CONTEXT_LENGTH_K_MAX / SLIDER_MIN_K);

/** 滑块位置上限（供 Slider 的 max 用） */
export const CONTEXT_SLIDER_MAX = SLIDER_STEPS;

/** k → 滑块位置（0..CONTEXT_SLIDER_MAX）；空值与小于下界的值都落在最左端 */
export function contextLengthKToSlider(k: number | undefined): number {
  if (!k || k <= SLIDER_MIN_K) return 0;
  const clamped = Math.min(k, CONTEXT_LENGTH_K_MAX);
  return Math.round(
    (Math.log(clamped / SLIDER_MIN_K) / LOG_SPAN) * SLIDER_STEPS,
  );
}

/** 滑块位置 → 整数 k（UI 不出现小数）；位置精度按对数刻度决定，32k 附近约 4 格 1k */
export function sliderToContextLengthK(position: number): number {
  const raw = SLIDER_MIN_K * Math.exp((position / SLIDER_STEPS) * LOG_SPAN);
  return Math.max(1, Math.round(raw));
}

/** 刻度标签：1024k 起改用 M，避免 "1024k" 这类不直观的写法 */
function markLabel(k: number): string {
  return k >= 1024 ? `${k / 1024}M` : `${k}k`;
}

/** 常用档位刻度：8k / 32k / 128k / 256k / 1M / 4M */
export const CONTEXT_SLIDER_MARKS = Object.fromEntries(
  [8, 32, 128, 256, 1024, 4096].map((k) => [
    contextLengthKToSlider(k),
    { label: markLabel(k) },
  ]),
);
