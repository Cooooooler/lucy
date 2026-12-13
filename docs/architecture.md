# 架构明细

本文件承载 AGENTS.md §4 的完整明细（模块装配、环境变量表、desktop 打包、各 package API）。AGENTS.md 正文只留「不知道就会改坏」的不变量；改架构时两处同步。

以下小节号沿用迁移前的 AGENTS.md §4.x，方便对照历史讨论与 PR 记录。

## 4.1 apps/backend（NestJS）

入口 `src/main.ts`，端口 `process.env.PORT ?? 3000`。`AppModule` 装配：`ConfigModule`（全局）、`LoggerModule`（nestjs-pino）、`CommonModule`、TypeORM（`forRootAsync` 读 `DB_*`）、`UsersModule`（内含并 re-export `PasswordModule`）、`RedisModule.forRootAsync`（`@coool/redis-nest`，`useFactory: redisModuleOptions`）、`AuthModule`、`AiModule`（依赖 `ModelProviderModule`，按用户配置的模型解析对话客户端；Ollama 仅 tokenizer 计数）、`FileModule.forRootAsync`（`@coool/file-nest`，读 `FILE_STORAGE`/`UPLOAD_DIR`）、`KnowledgeModule`、`ModelProviderModule`、`HealthModule`。`DocsModule` 由 `main.ts` 挂载，仅非生产环境。

- **构建与测试的编译器不同**：`nest build`/`nest start` 走 tsc，输出 `design:paramtypes`；esbuild/SWC 不输出，所以后端单测与 e2e 必须经 SWC（`unplugin-swc`）。`tsx` 只用于 CLI 脚本（typeorm 迁移、e2e prepare）。
- **Auth**：JWT access（`JWT_EXPIRES_IN`，默认 15m）+ refresh（`REFRESH_TTL_SECONDS`）；`DenylistService` 用 RedisBloom（`BF.ADD`/`BF.EXISTS`）做登出/换发的令牌撤销，含双过滤器轮换。
- **限流**（两层，都在 `common/rate-limit.module.ts`）：
  - **认证前按 IP 的粗粒度闸门**（`IpBurstRateLimitModule`，挂在 `CommonModule`，600 次/分钟/**处理器**/IP；计数键含「类-方法」维度，不是全局 600）：给「认证失败/越权」这类到不了第二层的请求留一个洪泛上界。比原先的全局 100 次/分钟/处理器宽 6 倍是刻意的——同一 IP 之后可能是 NAT/反代下的多用户，收紧会退化成同 IP 互相挤占。用独立命名限流器 `ip`、`setHeaders: false`——`@Throttle({ default: … })` 只覆盖 `default`，两层不会互相顶掉；`@SkipThrottle` 要显式写 `{ default: true, ip: true }`（默认只关 `default`，探针被这层计入会让 k8s 摘流）。storage 挂在私有 token 上、由 Nest 托管（`onApplicationShutdown` 照常触发）；**多 Pod 部署必须换成 Redis 等共享实现**，否则每个 Pod 各算一份配额，洪泛上界随 Pod 数放大。
  - **认证后按 userId 的分桶**（`RateLimitModule`，默认 100 次/分钟/处理器）：分桶键 `u:<userId>`，未登录回退 `ip:<req.ip>`（`common/user-throttler.guard.ts`）。它读认证后写入 CLS 的 userId，因此**必须排在 JwtAuthGuard/RolesGuard 之后**：`app.module.ts` 里紧跟 `AuthModule`——全局守卫顺序 = 模块扫描顺序，挪进 CommonModule 或调换 imports 位置会静默退化成「按 IP 分桶」（反代后全员共享配额，issue #165）。
  - 两层都由 `test/unit/common/rate-limit.spec.ts`（模块图顺序、命名限流器）与 `test/e2e/request-limits.e2e-spec.ts`（同一 IP、不同用户不共享配额；TRUST_PROXY 生效后按真实地址分桶）钉住。
  - 公开端点（登录/注册/刷新）没有身份，只能按 IP 分桶：**部署在反向代理之后必须设 `TRUST_PROXY=<跳数>`**（默认不信任 `X-Forwarded-*`，`common/trust-proxy.ts` 的 `resolveTrustProxy`/`applyTrustProxy` 与 e2e 共用同一路径），否则这些端点的配额、日志里的 `req.ip` 都是网关那一个。
- **信封与装饰器**：`@Public()` 跳过 JWT 守卫、`@CurrentUser()` 取当前用户；`AllExceptionsFilter` 把异常统一成 `{code,message,data}` 信封，`ApiResponseInterceptor` 包裹成功响应。
- **Swagger 不读 class-validator**：校验边界必须**同时**手写进 `@ApiProperty`/`@ApiPropertyOptional` 的 `minimum`/`maximum`/`minLength`/`maxLength`/`pattern`/`default`，否则 `openapi.json` 与前端契约静默漂移。分页参数收敛在 `common/pagination/dto/` 的 `CursorQueryDto`/`PageQueryDto`，列表 DTO 继承；`test/tooling/gen-openapi.spec.ts` 钉住主要请求体的文档边界，删注解会挂 CI。
- **测试位置**：`test/unit/`、`test/e2e/`、`test/support/`（配置 `vitest.config.ts` / `vitest.e2e.config.ts`），按能力域组织，不镜像 `src/`。

### 数据库（PostgreSQL + TypeORM）

连接配置走 `@nestjs/config`，从 `apps/backend/.env` 读（已 gitignore，参考 `.env.example`）。**完整变量以 `.env.example` 与 `common/env-validation.schema.ts` 为准**，下表只列常用项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `5432` | 数据库地址/端口 |
| `DB_USER` / `DB_PASSWORD` | `postgres` / `postgres` | 账号密码 |
| `DB_NAME` | `lucy` | 库名 |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis 地址/端口 |
| `JWT_SECRET` | 无 | JWT 密钥（`openssl rand -hex 32`） |
| `JWT_EXPIRES_IN` / `REFRESH_TTL_SECONDS` | `15m` / `604800` | access / refresh 有效期 |
| `BLOOM_ERROR_RATE` / `BLOOM_CAPACITY` / `BLOOM_ROTATION_SECONDS` | `0.01` / `1000000` / `900` | 布隆过滤器参数 |
| `DB_STATEMENT_TIMEOUT_MS` / `DB_IDLE_TX_TIMEOUT_MS` | `30000` / `60000` | 语句 / 空闲事务上界（0=不限） |
| `MODEL_PROVIDER_SECRET_KEY` | 无 | 模型 API Key 加密密钥（**必填**，≥32 字符；缺失时启动与 `pnpm typegen` 都失败） |
| `USER_STATUS_CACHE_TTL_SECONDS` | `30` | 用户状态缓存 TTL |
| `REFRESH_ROTATION_MS` / `REUSE_GRACE_SECONDS` | `600000` / `10` | refresh 轮换阈值 / 复用宽限期 |
| `REQUEST_TIMEOUT_MS` / `SHUTDOWN_GRACE_MS` | `120000` / `15000` | 读请求超时 / 停机宽限 |
| `FILE_MAX_SIZE` / `UPLOAD_DIR` / `FILE_STORAGE` | `10485760` / `uploads` / `local` | 文件存储 |
| `LOG_LEVEL` / `LOG_PRETTY` | `info` / 未设 | pino 日志 |
| `OLLAMA_*` / `AI_*` / `MODEL_TEST_TIMEOUT_MS` | 见 `.env.example` | tokenizer、上下文预算、模型连接测试与本机模型目录查询（`GET /model-providers/ollama-models`） |
| `OUTBOUND_ALLOW_PRIVATE` / `OUTBOUND_ALLOW_PRIVATE_HOSTS` | `false` / 空 | 模型 baseUrl 出站策略：全局放行私网（链路本地/云元数据始终拒）或逐主机白名单 |

- 连接参数：`synchronize: false`（schema 只由迁移改）、`autoLoadEntities: true`、`uuidExtension: 'pgcrypto'` + `installExtensions: false`（主键默认值用内置 `gen_random_uuid()`，不是 uuid-ossp）。后两项必须与 `src/db/data-source.ts` 一致，否则生成的 DDL 与运行时实体对不上。
- **迁移只由实体生成，不手写 DDL**：改实体 → 生成迁移 → 审 `up`/`down` → `db:migrate`（事务模式用 TypeORM 默认 `all`）。增量生成（对已迁移的库跑）： `pnpm --filter @lucy/backend exec tsx ./node_modules/typeorm/cli.js migration:generate src/db/migrations/Name -d src/db/data-source.ts` 想要「描述当前完整结构的初始化迁移」时，删库重建一个空库、把 `DB_NAME` 指过去再生成。
- **生成器只看实体声明**：索引方向只能 ASC（keyset 的降序由反向索引扫描满足，不需要 DESC 索引）；列默认值只有写在实体的 `default` 上才会进迁移（时间列写 `date_trunc('milliseconds', now())`）。
- **dotenv 不覆盖已有环境变量**：`DB_NAME=other <cmd>` 真会切库——这也是切测试库、生成初始迁移的手段。
- **e2e 在独立测试库上跑**：参数唯一定义在 `test/support/e2e-db-config.ts`（`E2E_DB_*`，缺省 `127.0.0.1:5432` / `lucy_test`；库名不以 `_test` 结尾或 host 非 loopback 直接抛错，所以绕过 npm 脚本直接跑 vitest 也拦得住）。`test:e2e` 先跑 `test/support/prepare-e2e-db.ts`：重建库 → `runMigrations()` → 验一次 `migrate → revert → migrate` 往返；`require-e2e-db.ts` 作为 `setupFiles` 再做一次只读体检。
- **库名不要写在 spec 顶部**：`@nestjs/config` 在模块构造时快照 `process.env`，ESM 下顶层赋值提升在快照之后，会静默打到开发库。

### Redis（Docker + RedisBloom）

`docker-compose.yml` 起 `redis/redis-stack-server`（容器名 `lucy-redis`，带 RedisBloom），`127.0.0.1:6379`、仅绑本机、无密码（要密码在 compose 里加 `requirepass`）；命名卷 `redis-data` + AOF、`restart: unless-stopped`。常用：`docker compose up -d` / `ps` / `logs -f redis` / `down`。

- **宿主端口可覆盖**：compose 用 `${POSTGRES_HOST_PORT:-5432}` 发布端口。宿主已有 Postgres 占住 5432 时 `docker compose up` 会报 `ports are not available ... bind`，此时 `POSTGRES_HOST_PORT=5433 docker compose up -d postgres`，并让**每个消费方**一起改：后端 `DB_PORT`、e2e `E2E_DB_PORT`、迁移 CLI。Redis 固定 6379。
- 后端 `DenylistService` 经 `RedisService.raw` 执行 `BF.*`。改 `packages/redis` 源码后 typecheck 可直接读 `src`，但后端**构建/运行**前要先 `pnpm --filter @coool/redis-nest build`。

## 4.2 apps/frontend（Vite + React）

构建 `tsc -b && vite build`（`tsconfig.json` 引用 app/node 两份）。dev server 把 `/api` 代理到 `http://localhost:3000` 并在代理处去掉前缀，前端 dev 的 baseURL 是 `/api/`。

- **`vite dev` 与 `NODE_ENV`**：`import.meta.env.DEV` 就是 `!(NODE_ENV === 'production')`。外部 shell/CI/IDE 带着 `NODE_ENV=production` 时，dev server 会走生产 baseURL 逻辑、绕过 `/api` 代理，写请求被 SPA fallback 拦成 404。`vite.config.ts` 已在 `serve` 里把 NODE_ENV 钉回 `development`（`vite build` 的 production 语义不受影响）；e2e 用例同样不能继承外部 NODE_ENV。
- **路由**：TanStack Router 文件式，`src/routes/` 下 `_auth/{login,register}`、`_layout/{index,chat,integration,knowledge,users}`、`_layout/integration/model-provider`、`_layout/knowledge/$kbId`。`src/routeTree.gen.ts` 由插件生成，勿手改。`_layout/index`（`/`）当前只是落地重定向到 `/knowledge`——首页暂时下线。默认页只在这一处决定：登录成功、已登录访问 `_auth`、非 admin 访问 `users` 仍然跳 `/`，由这条重定向落到知识库；`/` 也只能由这个文件承接（删掉就落到默认 404）。
- **状态与请求**：TanStack Store（`src/stores/auth.ts`）+ TanStack Query（`src/queryClient.ts`）、antd 6 + ProComponents + ahooks。
- **别名**：`@/*` → `./src/*`、`@test/*` → `./test/*`（`tsconfig.app.json`，由 Vite 8 的 `resolve.tsconfigPaths` 解析，没有 `vite-tsconfig-paths` 插件）。不存在 `@api`/`@bg`/`@components` 这类短别名。
- **目录**：`src/{api,auth,backgrounds,components,hooks,routes,stores,theme,assets}`；测试在 `test/unit/`、`test/e2e/`、`test/support/`（按能力域，不镜像 `src/`）。
- **e2e 冒烟**（`test/e2e/smoke.spec.ts` + `playwright.config.ts`，CI job `frontend-e2e`）：逐个打开全部路由，断言标题/锚点/落地路径，并要求控制台无 error、无未捕获异常；浏览器网络层拦掉 `/api/**` 与 `/v1/**`，不依赖后端。存在理由：React Compiler 会把 `useCallback(fn, [])` 提升到模块作用域，一旦捕获了不该捕获的局部变量就只在运行时炸（`ReferenceError` + 白屏），tsc/lint/vitest 都发现不了（前端 vitest 没有加载 React Compiler preset）。首次运行需 `pnpm --filter @lucy/frontend exec playwright install chromium`。
- **跨栈 e2e**（`test/stack/golden-path.spec.ts` + `playwright.stack.config.ts`，命令 `pnpm --filter @lucy/frontend test:e2e:stack`）：不拦请求，Playwright 同时拉起真后端（`DB_NAME=lucy_test`、端口 3100）与 dev server（端口 5175、`LUCY_DEV_API_TARGET` 指到 3100），跑「注册 → UI 登录 → 建知识库 → 整页重载后列表由真实 GET 渲染」。它补的是冒烟与后端 e2e 永不相遇的死角（后端真实响应能否被前端正确渲染）。前置本机 Postgres/Redis（脚本先跑 `prepare-e2e-db.ts` 重建 `lucy_test`）；端口刻意避开 3000/5173/5174。CI job `frontend-stack-e2e` 带 PG + Redis services，两个 required secret 由 job 环境提供。

## 4.3 apps/desktop（Electron）

electron-vite v6 三段构建：`main`/`preload` 在 `apps/desktop/src`，renderer 以 `apps/frontend` 为 Vite root（插件/别名/`/api` 代理共用 `apps/frontend/vite.shared.ts`）。产物 `out/{main,preload,renderer}`，`package.json#main` → `out/main/index.js`。

- **后端独立运行**：桌面端不托管 NestJS（不改 Postgres/Redis 依赖）。dev 时 renderer 经 electron-vite 的 `/api` 代理访问 `localhost:3000`；build/preview 时 `src/main/server.ts` 起一个只绑 `127.0.0.1` 的本地 HTTP 服务，把 `/api`、`/v1` 反代到后端（`LUCY_BACKEND_URL` 可覆盖）。渲染进程始终是同源 HTTP，HttpOnly + `SameSite=Lax` 的 refresh cookie 才正常，避免 `file://` 下登录失效。
- **renderer base 必须是 `/`**：electron-vite 在生产强制 `base: './'`（file:// 设计），嵌套路由刷新后会把 `./assets/*` 解析到 `/knowledge/assets/*` 并白屏。配置里用 post 阶段的插件改回 `/`，静态服务对无扩展名路径做 SPA fallback。
- **端口与生命周期**：renderer 固定 5174（严格端口），与浏览器端 5173 错开，`pnpm dev:all` 可同时跑。`dev`/`dev:desktop`/`dev:all` 由 `scripts/dev.mjs` 编排：等 `/health/ready`（默认 120s，`DEV_READY_TIMEOUT_MS` 可调）后再起 Electron；窗口关闭或任一服务异常退出时按进程树停全部，避免 `nest start --watch` 孙进程残留；DB/Redis 未就绪只告警不阻塞。
- **安全基线**（`src/main/security.ts` + `webPreferences`；新增远程来源时同一提交内更新）：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`（worker/subframe 同）、`webSecurity: true`；`allowRunningInsecureContent`/`experimentalFeatures`/`webviewTag` 全 `false`，禁 `<webview>`；CSP 生产严格，dev 只放开 HMR 与内联脚本；权限默认拒绝、单一能力白名单（本仓只放 `clipboard-sanitized-write`，供表格 copyable）；`will-navigate` 限同源、禁新窗口、`http(s)` 链接交系统浏览器；`img-src` 额外放行 Unsplash 背景图。
- **测试**（`apps/desktop/test/`）：Vitest + node 环境，覆盖 `src/main/server.ts`（静态服务、SPA fallback、路径越界、`/api` 反代与 502）与 `src/main/security.ts`（CSP、权限白名单、外链/导航加固）；`src/main/index.ts`、`src/preload/index.ts` 是启动壳，测试显式排除。
- **打包**（electron-builder 26，`electron-builder.yml`）：`pnpm --filter @lucy/desktop run pack` 出未压缩目录 `release/win-unpacked`；`run dist:win` 出 NSIS 安装包 `release/Lucy-<version>-x64-setup.exe`（非一键安装、可改目录）。只打包 `out/**` + `package.json`：renderer 已压缩、main/preload 已打成 CJS、生产依赖为空，所以 `npmRebuild: false` 不收集 `node_modules`；`publish: null` 防误上传，`compression: maximum`；图标 `apps/desktop/build-resources/icon.png`（由 `apps/frontend/public/favicon.svg` 经 Playwright 渲染 512×512）。未配签名，Windows 会提示未知发布者；需要签名时设 `CSC_LINK`/`CSC_KEY_PASSWORD`（macOS）或 `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD`（Windows）后重跑。
- **安装包不含后端**：桌面端启动后仍需访问 `http://localhost:3000`（或设 `LUCY_BACKEND_URL`），否则 API 请求返回 502。

## 4.4 packages

- **`@lucy/shared`**：`ApiResponse`、`ErrorCode`/`ErrorCodeValue`、`API_VERSION`、`PageQuery`/`PageResult`/`CursorPageResult`、`AiStreamEvent` 等基础类型（字段级常量在 `contract-limits.ts`）；接口契约由后端 Swagger 经 openapi-typescript 生成到 `src/generated/openapi.ts`（已提交、勿手改，按 `components['schemas'][...]` 消费）。tsup 出纯 ESM，消费边界见 §3。
- **`@coool/redis-nest`**：ioredis 封装——`forRoot`/`forRootAsync`（standalone/sentinel/cluster）、全局 `RedisService`、`RedisException` 带稳定错误码、默认 JSON 序列化（`setJson`/`getJson`）、`forFeature` 命名客户端 + key 前缀命名空间、`hashTag`/`pipeline`、`RedisService.raw` 逃生舱。tsup 出 esm + cjs；文档见 `packages/redis/README.md` 与 `packages/redis/docs/`。
- **`@coool/file-nest`**：`StorageDriver` 抽象 + `LocalStorageDriver`；`FileService` 只处理字节、返回 `StoredFile`，不落库任何元数据；`FileModule.forRoot/forRootAsync` 全局注册。tsup 出 esm + cjs；文档见 `packages/file-nest/docs/`。
- **`@coool/react-view-state`**：`PageStateCache`/`usePageState`（页面级 UI 状态缓存）、`useScrollMemory`（滚动位置记忆，dom/delegate 两种恢复方式）、`clearViewCaches`（登出统一清理）。tsup 出双格式；前端以 workspace 依赖消费（类型读 `src`、运行时走 `dist`），测试/构建前需先 build。文档见 `packages/react-view-state/docs/`。
- 三个 package 的文档站：`pnpm --filter <pkg> docs:dev` / `docs:build`（VitePress）。

## 4.5 数据流

前端 `src/api/` 基于 `hook-fetch`：单个 `http` 实例，`authHeader` 附加 Bearer，`refreshOn401` 在 401 时单飞刷新并带新 token 重放一次（登录/注册/刷新/SSE 走 `extra.skipAuthRefresh` 跳过刷新）；统一解包 `{code,message,data}` 信封，非 0 / 非 2xx 抛 `ApiError`；`src/api/types.ts` 把生成的 schema 导出成 `LoginRequest`/`LoginResult`/`User` 等别名。新增接口的顺序：改后端 DTO/实体 → `pnpm typegen` → 在 `src/api/` 加客户端函数。
