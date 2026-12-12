import { BadRequestException } from '@nestjs/common';
import { BaseUrlGuardError } from '../common/base-url-blocked.error.js';
import {
  assertBaseUrlHostAllowed,
  type BaseUrlPolicy,
} from '../common/base-url-guard.js';

/**
 * 用户可填写 baseUrl 的统一判据：守卫的领域错误在 API 边界一律映射成 400。
 *
 * 共用同一个策略对象（`OutboundAllowlistModule`）还不够——映射与状态码也要只写一处，
 * 否则「保存 400、查询 500」会从另一个入口重新长出来，正是本模块要杜绝的漂移。
 */
export function assertUserBaseUrlAllowed(
  baseUrl: string,
  policy: BaseUrlPolicy,
): void {
  try {
    assertBaseUrlHostAllowed(baseUrl, policy);
  } catch (error) {
    if (error instanceof BaseUrlGuardError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
