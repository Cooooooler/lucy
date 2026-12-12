import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  publicOnlyBaseUrlPolicy,
  type BaseUrlPolicy,
} from './base-url-guard.js';
import {
  OUTBOUND_USER_BASE_URL_POLICY,
  parsePrivateHostAllowlist,
} from './outbound-allowlist.js';

/**
 * 用户可填写 baseUrl 的出站策略 provider。
 *
 * 一次解析、多处消费：`GuardedFetchService`（连接池策略）与
 * `ModelProviderService`（保存校验/审计）共同 import 本模块，避免两处各自
 * 推导白名单/开关语义导致策略漂移；领域层也不必再依赖出站请求的基础设施模块。
 *
 * 两项配置合成一个策略对象：显式白名单（`OUTBOUND_ALLOW_PRIVATE_HOSTS`）与
 * 全局开关（`OUTBOUND_ALLOW_PRIVATE`）。链路本地/云元数据不在这两项的可放行范围内。
 */
@Module({
  providers: [
    {
      provide: OUTBOUND_USER_BASE_URL_POLICY,
      inject: [ConfigService],
      useFactory: (config: ConfigService): BaseUrlPolicy =>
        publicOnlyBaseUrlPolicy(
          parsePrivateHostAllowlist(config.get('OUTBOUND_ALLOW_PRIVATE_HOSTS')),
          {
            allowPrivateHosts:
              config.get<boolean>('OUTBOUND_ALLOW_PRIVATE') === true,
          },
        ),
    },
  ],
  exports: [OUTBOUND_USER_BASE_URL_POLICY],
})
export class OutboundAllowlistModule {}
