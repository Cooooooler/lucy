import { MODEL_BASE_URL_MAX_LENGTH } from '@lucy/shared';
import { applyDecorators } from '@nestjs/common';
import { IsUrl, MaxLength } from 'class-validator';

/**
 * 用户可填写的模型 baseUrl 的统一校验。
 *
 * `require_tld: false` —— validator.js 默认要求主机名带 TLD，会拒掉 Ollama 的
 * `http://localhost:11434`（IP 字面量不受该开关影响，故 `127.0.0.1` 本来就能过）；
 * 供应商地址允许本地/内网主机，这里只约束协议与形态。
 *
 * 保存（CreateModelProviderDto）与目录查询（OllamaModelListQueryDto）共用一处：
 * 两侧各写一份时，任一侧单独加 trim/长度调整都会变成「保存能过、查询被 400」。
 */
export function IsApiBaseUrl(): PropertyDecorator {
  return applyDecorators(
    IsUrl(
      {
        protocols: ['http', 'https'],
        require_protocol: true,
        require_tld: false,
      },
      { message: 'API Base URL 必须是 http/https 协议的合法地址' },
    ),
    MaxLength(MODEL_BASE_URL_MAX_LENGTH),
  );
}
