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
  // URL 里的 userinfo 不会被真正用上：undici 对带凭据的地址直接抛 TypeError，最后只会变成
  // 「无法连接该地址」。与其让用户以为网络坏了，不如在入口说清凭证该填 API Key。
  const url = new URL(baseUrl);
  if (url.username || url.password) {
    throw new BadRequestException(
      'API Base URL 不能带用户名/密码，请把凭证填到 API Key',
    );
  }
}
