import type { ConfigService } from '@nestjs/config';

/** 模型外呼的默认超时（毫秒）：连接测试与本机模型目录查询共用一个缺省值 */
export const DEFAULT_MODEL_TEST_TIMEOUT_MS = 15000;

/**
 * 读取 `MODEL_TEST_TIMEOUT_MS`：非法值（负数、0、非整数）回落到默认值。
 *
 * 两处外呼共用这一份解释：默认值与「什么算合法」各写一份时，改一处就会让
 * 「连接测试 15s、目录查询 30s」这类漂移悄无声息地出现。
 */
export function resolveModelTestTimeoutMs(config: ConfigService): number {
  const configured = Number(
    config.get('MODEL_TEST_TIMEOUT_MS', DEFAULT_MODEL_TEST_TIMEOUT_MS),
  );
  return Number.isInteger(configured) && configured > 0
    ? configured
    : DEFAULT_MODEL_TEST_TIMEOUT_MS;
}
