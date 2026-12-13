import Joi from 'joi';
import { isValidAllowlistHost } from './outbound-allowlist.js';
import { MAX_TRUST_PROXY_HOPS } from './trust-proxy.js';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  DB_HOST: Joi.string().default('127.0.0.1'),
  DB_PORT: Joi.number().default(5432),
  DB_USER: Joi.string().default('postgres'),
  DB_PASSWORD: Joi.string().default('postgres'),
  DB_NAME: Joi.string().default('lucy'),
  REDIS_HOST: Joi.string().default('127.0.0.1'),
  REDIS_PORT: Joi.number().default(6379),
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_EXPIRES_IN: Joi.string().default('15m'),
  USER_STATUS_CACHE_TTL_SECONDS: Joi.number().default(30),
  // 本次**新增**的可选项只做类型/取值校验、不设 default：默认值由各消费方（config.get 的第二参）
  // 持有，schema 再写一份会让两处默认值各自漂移。带 default 的只有消费方用 `getOrThrow` 的几项
  // （REQUEST_TIMEOUT_MS / SHUTDOWN_GRACE_MS / DB_*），默认值只此一处。
  // 注：FILE_MAX_SIZE / UPLOAD_DIR / USER_STATUS_CACHE_TTL_SECONDS 等既有项的 default 属历史遗留，
  // 本次不动以缩小改动面；后续可单独收敛为单一来源。
  // 刷新令牌轮换（见 AuthService）
  REFRESH_TTL_SECONDS: Joi.number().integer().positive().optional(),
  // 0 = 每次刷新都轮换（AuthService.rotationMs 的 `< rotationMs()` 判定），故允许 0
  REFRESH_ROTATION_MS: Joi.number().integer().min(0).optional(),
  // 0 = 无复用宽限期（AuthService.reuseGraceSeconds 的 `< grace*1000` 判定），故允许 0
  REUSE_GRACE_SECONDS: Joi.number().min(0).optional(),
  // RedisBloom（登出/换发后的令牌撤销）：误报率须严格 0 < rate < 1
  // （BF.RESERVE 拒绝 1；rate=1 还会让过滤器恒判「存在」，令牌撤销退化为全部拒绝）
  BLOOM_ERROR_RATE: Joi.number().greater(0).less(1).optional(),
  BLOOM_CAPACITY: Joi.number().integer().positive().optional(),
  BLOOM_ROTATION_SECONDS: Joi.number().integer().positive().optional(),
  CORS_ORIGIN: Joi.string().allow('').optional(),
  // 反向代理跳数（express `trust proxy`）：不配 = 不信任任何 `X-Forwarded-*`，客户端 IP 取
  // 直连地址。部署在 nginx 等反代之后须设为实际跳数（通常 1），否则未登录端点（登录/注册/刷新）
  // 的限流与日志都把所有人算成网关那一个 IP（issue #165）。上界 10：跳数写大了等于「信任任意
  // 转发头」，超出这个量级的配置几乎必然是误配，启动期拦下。默认值由消费方（main.ts 的
  // resolveTrustProxy，按 0 处理）持有，本文件不设 default（见下方约定）。
  // allow('')：compose 模板里的 `TRUST_PROXY=` 空值不能被判成非法而启动失败，
  // 空值由 resolveTrustProxy 按「不信任」处理（与 CORS_ORIGIN 的 allow('') 同口径）
  TRUST_PROXY: Joi.number()
    .integer()
    .min(0)
    .max(MAX_TRUST_PROXY_HOPS)
    .allow('')
    .optional(),
  // 读请求处理超时（毫秒）：0 表示禁用（由 TimeoutInterceptor 判定）。下限 0 拒绝负值——
  // -1 之类几乎必然是误配，应在启动期拦下，而不是被当成「禁用」静默吞掉；上界取 setTimeout
  // 的 32 位上限（2^31-1），超过会触发 TimeoutOverflowWarning 并按 1ms 处理。
  REQUEST_TIMEOUT_MS: Joi.number()
    .integer()
    .min(0)
    .max(2_147_483_647)
    .default(120000),
  // 停机宽限期（毫秒）：超过仍未停机完成则强制退出（见 ShutdownService）
  // 上界同 setTimeout 的 32 位上限：超出会被按 1ms 处理（TimeoutOverflowWarning），
  // 于是停机一开始就强退，等于没有优雅停机 —— 必须在启动期拦下
  SHUTDOWN_GRACE_MS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .default(15000),
  // Postgres 语句 / 空闲事务上界（毫秒）：0 表示不限（Postgres 语义）。落在运行时连接上
  // （app.module 的 TypeORM extra），给「挂住的查询」一个 DB 侧上界；CLI 迁移连接不设，避免长 ALTER 被中断
  // 上界是这两个 GUC 的合法范围（int32）：超出会在**建连时**报 outside the valid range，
  // 表现为运行期连不上库而不是启动期拦下
  DB_STATEMENT_TIMEOUT_MS: Joi.number()
    .integer()
    .min(0)
    .max(2_147_483_647)
    .default(30000),
  DB_IDLE_TX_TIMEOUT_MS: Joi.number()
    .integer()
    .min(0)
    .max(2_147_483_647)
    .default(60000),
  // 文件存储
  FILE_MAX_SIZE: Joi.number().default(10485760),
  UPLOAD_DIR: Joi.string().default('uploads'),
  // 目前仅有本地驱动（@coool/file-nest 的 resolveStorageDriver 只认 local），
  // 写成别的值只会在文件元数据里静默错配，故限定取值；将来真支持多驱动再放开
  FILE_STORAGE: Joi.string().valid('local').optional(),
  // 日志（见 logger-options.ts）：等级限 pino 的合法取值，非法值在启动期即失败
  LOG_LEVEL: Joi.string()
    .valid('trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent')
    .optional(),
  LOG_DIR: Joi.string().allow('').optional(),
  LOG_FILE_RETENTION_DAYS: Joi.number().integer().positive().optional(),
  // 接受常见真值写法（'1'/'true'），避免把一直可用的 LOG_PRETTY=true 升级成启动失败
  LOG_PRETTY: Joi.string().valid('0', '1', 'true', 'false').optional(),
  // Ollama / LangChain AI 对话（仅 tokenizer 计数仍用 OLLAMA_BASE_URL；
  // 对话模型改为按用户在「模型管理」中配置的 ModelProvider 解析，不再有全局默认模型）
  OLLAMA_BASE_URL: Joi.string().uri().optional(),
  // 上界与 REQUEST_TIMEOUT_MS 同口径：都要喂给 setTimeout，超过 2^31-1 会按 1ms 处理
  OLLAMA_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .optional(),
  AI_OUTPUT_MAX_TOKENS: Joi.number().integer().positive().optional(),
  AI_CONTEXT_TOKEN_LIMIT: Joi.number().integer().positive().optional(),
  AI_CONTEXT_SAFETY_MARGIN: Joi.number().integer().min(0).optional(),
  AI_TOKENIZER_CACHE_SIZE: Joi.number().integer().positive().optional(),
  // tokenizer 请求总超时（毫秒）：与聊天空闲超时分开，默认由消费方持有
  AI_TOKENIZER_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .optional(),
  // 系统提示可留空（= 不注入系统提示）
  AI_SYSTEM_PROMPT: Joi.string().allow('').optional(),
  // 标题提示非空：空串同样不会触发 `??` 回退，标题生成会失去指令
  AI_TITLE_PROMPT: Joi.string().min(1).optional(),
  // 模型供应商 API Key 的加密密钥（AES-256-GCM）。required：缺失时若静默放行，加密会退化成
  // 用默认/空密钥，等于明文入库——与「加密存储」的目标相悖，故在启动期拦下（类比 JWT_SECRET）。
  // 长度对齐 JWT_SECRET 的口径（32 字符），实际密钥由 sha256 派生成 32 字节。
  MODEL_PROVIDER_SECRET_KEY: Joi.string().min(32).required(),
  // 连接测试的超时（毫秒）：上界同 setTimeout 的 32 位上限，超过会被按 1ms 处理
  MODEL_TEST_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .optional(),
  // 出站模型请求的连接池（undici Agent）：缺省走 undici 默认值。
  // 注意 undici 的 `connections` 是**每 origin** 上限，不是进程总连接数
  OUTBOUND_MAX_CONNECTIONS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .optional(),
  OUTBOUND_CONNECT_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .max(2_147_483_647)
    .optional(),
  // 模型供应商（含 ollama）的 baseUrl 不接受未显式放行的私网/回环地址；此处逗号分隔的
  // 主机名或 IP 字面量（不含协议/端口）是本进程唯一的放行依据。本地 Ollama 需把
  // `localhost` / `127.0.0.1` 写进来。
  // 逐条校验格式：写成 `http://vllm.lan` 或 `vllm.lan:8000` 会被解析时静默丢弃，
  // 表现为「明明配了白名单还是被拒」，故在启动期直接拦下。
  // 全局开关：一次放行所有私网/回环出站地址（localhost、192.168/10.x 等），
  // 省掉逐台维护白名单。链路本地（169.254/云元数据）在任何策略下仍然拒绝，
  // 详见 base-url-guard 的 BaseUrlPolicy。放行面是「用户可自由填写的 baseUrl」，
  // 开启即等于把服务端当作内网跳板，自托管/本地模型场景才打开；缺省关闭由
  // OutboundAllowlistModule 的 `=== true` 承担（本文件约定：新增项不设 default）。
  // allow('')：compose 模板里的 `OUTBOUND_ALLOW_PRIVATE=` 空值不能被判成非法而启动失败
  OUTBOUND_ALLOW_PRIVATE: Joi.boolean().allow('').optional(),
  OUTBOUND_ALLOW_PRIVATE_HOSTS: Joi.string()
    .allow('')
    .custom((value: string, helpers) => {
      const invalid = value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry && !isValidAllowlistHost(entry));
      return invalid.length === 0
        ? value
        : helpers.error('any.invalid', { value: invalid[0] });
    })
    .messages({
      'any.invalid':
        '{{#value}} 不是可生效的主机名/IP 字面量：不接受协议、端口、路径，不能是链路本地/云元数据地址；纯数字点分写法必须是合法 IP',
    })
    .optional(),
});
