# AGENTS.md

This file provides guidance to coding agents (Command Code / Claude Code) when working with code in this repository.

## 项目概览

pnpm + Turborepo monorepo（`pnpm-workspace.yaml` 声明 `apps/*` 和 `packages/*`），工作区包统一为 ESM（例外：`apps/desktop` 不声明 `type: module`，Electron main/preload 按 CJS 产出；根 `package.json` 未声明 `type`，`commitlint.config.js` 仍是 CJS）：

- `apps/backend` — NestJS 11（Express），TypeScript ESM（`type: module`，`nodenext`），Vitest 5（unplugin-swc 提供装饰器元数据），PostgreSQL + TypeORM + Redis（经 `@coool/redis-nest`，RedisBloom）+ 文件存储（经 `@coool/file-nest`）
- `apps/frontend` — Vite + React 19 + TypeScript，TanStack Router/Query/Store，antd 6 + ProComponents，Tailwind CSS 4，Vitest + jsdom
- `apps/desktop` — Electron 桌面端（electron-vite v6）：`main`/`preload` 在 `apps/desktop/src`，`renderer` 直接复用 `apps/frontend` 源码与 Vite 插件；后端仍是独立运行的 NestJS，不打进桌面端
- `packages/shared` — `@lucy/shared` 共享类型与常量，tsup 构建为纯 ESM（`dist/index.js` + `dist/index.d.ts`）
- `packages/redis` — `@coool/redis-nest` 自研 NestJS Redis 集成模块（ioredis：连接管理/序列化/DI/多数据源/统一异常/`RedisService.raw` 逃生舱），后端 `RedisModule` 消费它；`packages/redis/README.md` + VitePress 文档见 `packages/redis/docs/`
- `packages/file-nest` — `@coool/file-nest` 文件存储集成模块（`StorageDriver` 抽象 + `LocalStorageDriver`，`FileService` 只处理字节并返回 `StoredFile`，不落库任何元数据；`FileModule.forRoot/forRootAsync` 全局注册），后端 `FileModule` 消费它；tsup 构建双格式（esm + cjs），VitePress 文档见 `packages/file-nest/docs/`
- 仓库级目录：`scripts/`（dev 编排、clean、测试巡检、`pr:gate`）、`.github/{workflows,actions,skill-review}`（CI 与评审技能）、`designs/`（视觉稿）；测试组织与覆盖率口径见下文「测试组织约定」
- `packages/react-view-state` — `@coool/react-view-state` React 视图状态库：`PageStateCache`/`usePageState`（页面级 UI 状态缓存）+ `useScrollMemory`（滚动位置记忆，dom/delegate 两种恢复方式）+ `clearViewCaches`（登出统一清理）；tsup 构建双格式（esm + cjs），前端以 workspace 依赖消费（类型读 `src`，运行时走 `dist`，测试/构建前需先 build）；`packages/react-view-state/README.md` + VitePress 文档见 `packages/react-view-state/docs/`

## 常用命令（根目录）

| 命令 | 说明 |
| --- | --- |
| `pnpm install` | 安装依赖（CI 用 `--frozen-lockfile`） |
| `pnpm dev` | `scripts/dev.mjs`：先启动后端并等待 `/health/ready` 就绪，再启动 Electron 桌面端；关闭 Electron 时连同后端一并停止 |
| `pnpm dev:backend` / `pnpm dev:frontend` | 只启动某个应用（`--filter`） |
| `pnpm dev:web` / `pnpm dev:all` | 只跑浏览器端 / 后端就绪后同时启动浏览器端与 Electron（Web 5173、Electron renderer 5174），退出时全部停止 |
| `pnpm build` | Turbo 构建 |
| `pnpm lint` | Turbo 跑 lint |
| `pnpm test` | Turbo 跑测试（**turbo.json 中 test 依赖 build，会先构建**；不带覆盖率） |
| `pnpm test:cov` | Turbo 跑各包覆盖率门禁（全局 ≥80%，CI 与 pre-push 使用） |
| `pnpm test:projects` | 根 `vitest.config.ts` 一次跑完 7 个单测 project（统一报告、本地按需跑；CI 与 `pnpm test` 仍走 turbo 逐包） |
| `pnpm test:audit` | 测试巡检（零断言 / 纯委托 / `.only` / `.skip` / 碎片 / 影子 / 目录预算），已带 `--fail`，与 CI / pre-push 同语义 |
| `pnpm typecheck` | Turbo 跑 typecheck（依赖 `^build`，先构建依赖包） |
| `pnpm typegen` | 从后端 Swagger spec 重新生成共享契约类型（先 `gen:openapi` 出 spec，再 openapi-typescript） |
| `pnpm format` | 根目录 prettier 全量格式化 |
| `pnpm clean` | `scripts/clean.mjs` 清理各工作区 `dist/out/release/.umi/.umi-production/.mfsu/.swc/coverage/node_modules` 及 `.tsbuildinfo` |
| `pnpm commit` | commitizen 交互式提交（遵循 Conventional Commits） |

按包执行：

```bash
pnpm --filter @lucy/backend test                              # 后端全部单测（test/unit）
pnpm --filter @lucy/backend test test/unit/auth/auth.service.spec.ts   # 单个测试文件
pnpm --filter @lucy/backend test:cov                          # 覆盖率（CI 用）
pnpm --filter @lucy/backend test:e2e                          # 后端 e2e（test/e2e）
pnpm --filter @lucy/frontend test                             # 前端全部单测（test/unit）
pnpm --filter @lucy/frontend test test/unit/stores/auth.test.ts     # 单个测试文件
pnpm --filter @lucy/frontend test:e2e                         # 前端 e2e 冒烟（test/e2e；首次需先装浏览器）
pnpm --filter @lucy/desktop test:cov                          # 桌面端主进程测试
pnpm --filter @lucy/desktop dev                               # Electron 开发（main/preload 热重启 + renderer HMR）
pnpm --filter @lucy/desktop build                             # 构建 out/{main,preload,renderer}
pnpm --filter @lucy/desktop preview                           # 用构建产物启动（需后端已在 3000，或设 LUCY_BACKEND_URL）
pnpm --filter @lucy/desktop run pack                          # 打包为未压缩目录 release/win-unpacked（electron-builder --dir）
pnpm --filter @lucy/desktop run dist:win                      # 生成 NSIS 安装包 release/Lucy-<version>-x64-setup.exe
pnpm --filter @lucy/shared build                              # 构建 shared（消费方 build / 运行前先构建；typecheck 读 src 免构建）
pnpm --filter @lucy/backend db:migrate / db:revert / db:show  # 数据库迁移
```

**filter 名**：backend=`@lucy/backend`、shared=`@lucy/shared`、frontend=`@lucy/frontend`、desktop=`@lucy/desktop`、redis=`@coool/redis-nest`、file-nest=`@coool/file-nest`、react-view-state=`@coool/react-view-state`。

## 关键约定与注意事项

- **提交规范**：Conventional Commits。husky `pre-commit` 先跑 `pnpm typegen` 重新生成共享契约类型，再 `git add packages/shared/src/generated/openapi.ts`，随后 `lint-staged` + `pnpm typecheck` + `pnpm test`；`commit-msg` 跑 commitlint（header ≤120、subject ≤100、type 小写）。推送前的 `pre-push` 会跑 `pnpm typecheck && pnpm test:cov && node scripts/audit-tests.mjs --fail`，本地门禁与 CI 对齐（需要 Redis/Postgres，见 `docker compose up -d`）。
- **Node 版本**：以 `.nvmrc`（22.19.0）与根 `engines`（`^22.19.0 || ^24.0.0 || >=26.0.0`）为准。vitest 5 的 `engines` 排除了 node 25 这类奇数版，所以在 25 上 `pnpm install` 会报 `Unsupported engine`——是告警而非失败，CI 读 `.nvmrc` 不受影响，但本地建议切到 `.nvmrc` 的版本。
- **ESM**：所有工作区包 `"type": "module"`（根 `package.json` 未声明，`commitlint.config.js` 是 CJS）。后端 tsconfig 用 `module/moduleResolution: nodenext`，相对导入必须带 `.js` 后缀，`__dirname`/`__filename` 不存在，用 `import.meta.url` 派生（如 `src/db/data-source.ts`）。
- **不要改动生成文件**：`dist/`、`.turbo/`、前端 `src/routeTree.gen.ts`（TanStack Router 插件生成，已提交但勿手改）、`.tanstack/`、`packages/shared/src/generated/openapi.ts`（openapi-typescript 从后端 Swagger 生成，已提交但勿手改；改后端 DTO/实体后跑 `pnpm typegen` 重新生成）。
- **shared 是纯 ESM 包**：`exports.types` 指向 `src/index.ts`（类型直接读源码）、`exports.import` 指向 `dist/index.js`。backend（nodenext）与 frontend（bundler）**类型校验直接读源码，改动源码后 typecheck 无需先构建**；但消费方**构建/运行**（backend build、frontend build/test）仍须先 `pnpm --filter @lucy/shared build`（`import` 走 `dist`）。
- `pnpm lint` 各包都带 `--fix`（后端 `eslint "{src,test,scripts}/**/*.ts" --fix`，前端/桌面 `eslint . --fix`）；`lint:ci` 同范围、不带 `--fix`、加 `--max-warnings 0`。
- Prettier 配置在根目录 `.prettierrc`（单引号、printWidth 80、尾部逗号 all、organize-imports + packagejson + tailwindcss 插件），由 lint-staged 在提交时执行。

## PR 评审流水线

两条互补的评审链。仓库 Settings > Secrets 需配置：

- `DEEPSEEK_KEY` —— 仅 PR-Agent 用（DeepSeek BYOK）。
- `COMMAND_CODE_API_KEY` —— 仅 Skill Review 用，仓库 owner 的 Command Code 账号 key；headless 下 CLI 据此登录，模型调用走该账号额度、经网关（`SKILL_REVIEW_MODEL` 固定 `deepseek/deepseek-v4.1-flash`，不再走 BYOK）。在 Studio 生成。

- **PR-Agent**（`.github/workflows/pr-agent.yml` + `.pr_agent.toml`）：评论触发（`/review`、`/describe`、`/improve`、`/ask`），配置从默认分支读取。它原生支持 `[skills]`，但为单次模型调用、没有文件读取工具，技能只能静态内联、受 `max_skills_tokens` 限制，因此**未启用**。
- **Skill Review**（`.github/workflows/pr-skill-review.yml`）：**只有手动入口**——在 PR 上评论 **`/skill-review`** 触发（`issue_comment` 事件，限 `OWNER`/`MEMBER`/`COLLABORATOR` 且非 bot，避免外部贡献者用一句评论消耗 owner 的账号额度；该入口由默认分支的工作流响应，以 master 上的版本为准）。**曾经的 `pull_request`（`opened`/`ready_for_review`/`reopened`）自动触发连同同仓库 / fork 路径过滤都已删除**：SonarCloud 机器人在 PR 创建/更新后数分钟内会发一条质量门禁评论（#80 约 3–4 分钟，#104/#105 约 5–6 分钟），落进同一个 concurrency group，把正在跑的评审取消（一轮评审要 4–5 分钟，两者时间窗稳定重叠），于是整轮零产出（实测 #80）；job 级 `if` 拦不住——排队先发生、`if` 后求值，被取消的 run 只显示 `skipped`（更早还因每次 push 都评审会堆出重叠评论、实测 #53 五条 / #55 四条，刻意不订阅 `synchronize`）。**并发组现已按评论是否以 `/skill-review` 开头分桶（`-review` / `-skip`）**：机器人评论进 `-skip` 组，不再取消 `-review` 组里正在跑的评审；上面的竞态只影响「自动触发」的历史方案（手动补跑时仍撞过 #104/#105）。**评审结束时会在 head SHA 上写 `skill-review` commit status**（pending → success/failure；两侧补丁都为空时直接 success/N/A 并跳过 CLI 安装），master 的 ruleset 把它作为必需检查，因此「没评审」「评审的是旧 head」都无法合并。触发时机现由人决定（跑完 CI、看完 diff 再评），也不再消耗自动触发的额度；**没有路径过滤**——作业内部按 `git diff <base>...HEAD -- apps/frontend` 与 `-- apps/backend` 切出两侧补丁，某侧为空则跳过该侧评审，两侧都空则不发评论。用 Command Code CLI headless（`COMMAND_CODE_API_KEY` 鉴权，走账号额度、模型固定 `deepseek/deepseek-v4.1-flash`）**按路径加载完整技能**，模型先看 `name + description`，再按需读 `SKILL.md` 与 `rules/*.md`：前端 `vercel-react-best-practices`，后端 `nestjs-best-practices`；两侧**并行执行**（同一 job 内后台进程 + `wait`），整轮耗时取较长的一侧而不是相加（后端 84KB 补丁常需 5–18 分钟，串行时前端那段完全是白等）。结果**每次运行都新发一条评论**（不再编辑旧评论——编辑不产生通知，评审容易被漏看；marker `<!-- pr-skill-review -->` 保留仅作标识），评论末尾带本轮评审的 commit 与 run 链接以便区分。评审经 `.github/skill-review/scripts/review-with-retry.sh` 做早停校验：输出过短（<500 字节）或汉字过少（<30）判为模型早停，重试 1 次（第二次改为 `--effort off` 关掉推理——单次响应的输出预算会被 reasoning 吃光，失败轮次的 `message_end` 只有 thinking、没有 text，`outputTokens=0`、只剩一句英文旁白；`--effort low` 不够用，实测 #132 的 run 44941214672 / 44947769810），两次不合格判空、不发残缺评论；「未发现需要修改的问题」这类干净结论不算早停，并按规范句式照常写入评论（模型换个说法的“无问题”也会被识别并归一，避免明明没问题却什么都不发）。

技能放在 `.github/skill-review/skills/`（入库；`.commandcode/` 与 `.claude/` 已被 gitignore，CI 用不了）。该目录已加入 `.prettierignore`，上游规则文件保持原样。更新技能直接替换目录内容即可。

## PR 全流程协议（接到「提交 / 推送 / 合并 / 创建 PR」指令时按本节执行）

**协作约定**：

- 「提交 / 推送 / 合并 / 走完流程」= 授权按本节跑完整循环**直到合并**，不必逐步确认。
- 「创建 PR / 发起 PR」= 只做到 PR 创建并汇报，**默认不合并**；要合并请明确说「合并」或「走完流程」。
- 无论哪种措辞，合并前都必须满足「5. 合并与收尾」里的**评审前置**。只有下列情况停下来汇报：CI 或质量门禁红、评审存在未决的阻塞项、需要产品/契约决策、或要执行不可逆操作（强推、改 CI 流水线本身）。

### 0. 起手

- 从最新 `origin/master` 切分支（`git fetch origin --no-tags` 后 `git checkout -b <type>/<slug> origin/master`），不要直接在 `master` 上改；一个分支只做一件事
- 类型前缀与 commit type 对齐（`feat/` `fix/` `refactor/` `chore/` `ci/` …）

### 1. 推送前先在本地验完

推上去之后每一轮 push 都要付一次 CI + 评审的代价，本地跑一遍远比远端便宜：

- **先 `pnpm --filter @lucy/shared build`**：消费方「运行/构建」走 `exports.import` → `dist`，忘了构建会读到过期 `dist`，出现「常量是 undefined」这类假失败（typecheck 读 `src` 不受影响，所以更容易误判）
- `pnpm lint:ci` / `pnpm typecheck` / `pnpm test`（`lint:ci` 不带 `--fix`，与 CI 同语义；本地 `pnpm lint` 仍会顺手修）
- 改了 `apps/backend/test/**` 或后端启动装配 → **`pnpm --filter @lucy/backend test:e2e`**（真 Postgres + Redis；Build 的 `backend-e2e` job 也会跑，但要等 CI 一轮才知道结果；前端 e2e 另在 `frontend-e2e` job 跑）。本地服务用 `docker compose up -d` 起，Postgres 与 Redis 都在 `docker-compose.yml` 里
- 改了 `apps/frontend/**` 的页面、路由或组件 → **`pnpm --filter @lucy/frontend test:e2e`**（Playwright 冒烟，首次需 `playwright install chromium`；API 全部在网络层被拦截，不需要后端）
- 改了 DTO/实体 → `pnpm typegen`，生成物一并提交（勿手改，见上文「不要改动生成文件」）
- pre-commit 会跑 `typegen + lint-staged + typecheck + 全仓 test`，慢是正常的；**不要 `--no-verify`**
- commit 信息用 Conventional Commits；**合并 master 的提交也要合规**（`merge master: …` 会被 commitlint 拒，改写 `chore: 并入 master，…`）；结尾带 `Co-authored-by: CommandCodeBot <noreply@commandcode.ai>`

### 2. 推送 + 开 PR

- `git push -u origin <branch>`、`gh pr create --base master`
- 正文至少三节：**背景 / 改动 / 验证**；验证写实际跑过的命令与结果，不写「应该没问题」
- 有契约变化时显式标注，并说明消费方是否已同步

### 3. 监控（协议的核心，不能省）

一次 PR 会自动产出两类反馈（CI、Sonar）；技能评审**只在 PR 上评论 `/skill-review` 后**才跑（见「PR 评审流水线」）。用后台任务等它们落地（`gh run watch <id> --exit-status` + `shell_output wait:"exit"`），**不要 sleep 循环轮询**：

| 反馈 | 位置 | 判读 |
| --- | --- | --- |
| CI（Build：lint+typecheck+测试巡检、`build` 打包、backend/frontend/redis/shared/file-nest/react-view-state/desktop 的 test+coverage、backend e2e、frontend e2e、契约漂移、SonarCloud） | Actions `Build` | 全部 job 绿 |
| Sonar 质量门禁 | SonarCloud 检查 / `get_project_quality_gate_status` | 本仓门禁共 **6 条**：`new_reliability_rating ≤ 1`、`new_security_rating ≤ 1`、`new_maintainability_rating ≤ 1`、`new_coverage ≥ 80`、`new_duplicated_lines_density ≤ 3`、`new_security_hotspots_reviewed = 100%`。重复率的检测范围见 `sonar-project.properties` 的 `sonar.cpd.exclusions`——测试文件与后端 DTO 不参与重复率，但它们仍参与代码规范/漏洞扫描 |
| 技能评审 | PR **会话评论**（不是行内 review thread） | **仅手动触发**（PR 里评论 `/skill-review`）后才有，未触发时该行恒为空；`gh api repos/<owner>/<repo>/issues/<n>/comments --jq '.[-1].body'` 读**最新一条**，并核对其「评审 commit」是否等于当前 head |

要点：

- 评审评论**每次运行都新发一条、且不会自动关闭**，旧评论里的问题可能早已修好——以最新一条 + head 为准
- 新增了**没有覆盖率上报**的包内源文件会让门禁红：四个 `packages/*` 在 Build 里各有 `test:cov` job，lcov 也都接进了 `sonar.javascript.lcov.reportPaths`；新开一个包必须同时补这两处，否则包内代码在 Sonar 上是 0% 覆盖。`apps/desktop` 是**例外**：它有 `desktop-tests` 的 `test:cov`（自建 80% 门槛），但整块在 `sonar.coverage.exclusions` 里、lcov 不上报，不进 Sonar 覆盖率
- 用 `mergeable_state` 决定能否直接合：`clean` 可直接合；`dirty` 表示与 master 冲突，**在本地**合 master、解冲突、跑测试后再推；`unstable` 是检查未完成或失败

### 4. 处置评审（一轮改完，不要边审边改）

- 逐条给结论，只有三种：**修** / **转跟进**（另开 issue 或并入收口 PR，写明理由）/ **不采纳**（必须写理由——评审会来回摆动，例如「某条恰是上一轮评审明确要求的写法」；结论有事实错误时也在此列出，如「该规则在 JS 中不成立」）
- **把要改的攒齐一次 push**：每次 push 都可能引出新一轮评审，逐条改逐条推会把 PR 淹没在重叠评论里
- 需要评审时：push **不会**触发（`pr-skill-review.yml` 现**只有手动入口**），改完后在 PR 里评论 **`/skill-review`** 手动要一轮（限 `OWNER`/`MEMBER`/`COLLABORATOR`）；合并前必须完成这一步（详见「5. 合并与收尾」的评审前置）
- **Windows / MSYS2 下不要用命令行直接传 `/skill-review`**：以 `/` 开头的参数会被 shell 当路径转换，评论正文变成 `C:/Users/.../skill-review`，工作流的 `startsWith(body, '/skill-review')` 不成立，于是 run 只显示 `skipped`（实测撞过一次，且跳过时不给任何原因提示）。改用 `gh pr comment <n> --body-file <文件>`（文件内容不参与参数转换），或前置 `MSYS_NO_PATHCONV=1`。
- 评审轮次多、条目散时，补一条**处置表评论**（逐条：已修 / 转跟进 / 保留 + 理由，并指向跟进的 issue/PR），后来者不必翻评论历史

### 5. 合并与收尾

**评审前置（合并硬门槛，适用于所有 PR）**：

- **GitHub 侧硬约束**：`pr-skill-review` 会在 head SHA 上写 `skill-review` commit status；master 的 ruleset `lucy` 把它设为 required check。没有该状态、状态为 `failure`，或状态写在上一个 SHA 上，都无法合并。push 新提交会产生新 SHA、没有状态，必须重新触发评审。
- 改动涉及 `apps/frontend/**` 或 `apps/backend/**`：合并前必须有一轮针对**当前 head** 的 `/skill-review`。核对最新一条 `<!-- pr-skill-review -->` 评论里的「评审 commit」等于 `gh pr view <n> --json headRefOid`；**没有评审 ≠ 没有阻塞项**，未触发就不得合并。
- 评审发现问题的一轮：改完并 push 后重新触发 `/skill-review`，以最新一轮为准；旧评论里已修好的问题不算阻塞项。
- **禁止合并后补跑**：`pr-skill-review` 用 `origin/<base>` 做 diff 基准，合并后 base 已包含改动，补跑只会得到 0 字节补丁并被跳过。评审只能在合并前做。
- 只改 `.github/**`、文档、脚本等非 `apps/**` 路径的 PR：workflow 会直接写 `success`（N/A）并跳过评审；仍需在 PR 正文显式写「技能评审 N/A」，`pnpm pr:gate` 会核对这一点。不要把这个豁免扩大到 apps 改动。
- 触发评审后确认 run 成功；若被并发组取消（`cancelled`），等机器人评论落地后重触发（并发组已按 `-review` / `-skip` 分桶，正常情况下不会再撞）。

合并前跑自检（封装了 head / checks / `skill-review` status / 评审评论 / N/A 的全部核对）：

```bash
pnpm pr:gate <n>
```

需要手工排查时，原始命令是：

```bash
gh pr checks <n>                                                   # 全绿
gh pr view <n> --json headRefOid,mergeable,mergeStateStatus        # head / CLEAN
gh api repos/<owner>/<repo>/issues/<n>/comments --jq '.[-1].body'  # marker + 评审 commit = head
gh api repos/<owner>/<repo>/commits/<head>/status                  # skill-review = success
```

- 用 merge commit（与本仓历史一致）并**锁定 head SHA**：`merge_pull_request{merge_method:'merge', expectedHeadSha:<head>}`，避免合并窗口内被推新提交
- 合并条件：CI 全绿 + 门禁 OK + **满足上面的「评审前置」**。master 的 ruleset `lucy` 已启用，`skill-review` 是 required check；管理员只在紧急情况下 bypass，**不要用它跳过正常评审**
- 栈式 PR：先合底层，再把上层 PR 的 `base` **手动 retarget 到 master**（GitHub 不会自动改），随后把新 master 合进上层分支（生成物常需重跑 `pnpm typegen`）
- 合并后确认 master 的 `Build` 变绿（head SHA = 合并 commit）；随后**删除该分支**：远端 `git push origin --delete <branch>`、本地 `git branch -d <branch>`（被 worktree 占用时先 `git worktree remove`）。每个已合并分支都删，不留历史分支
- 转跟进的小项：开一个收口 PR，正文逐条注明来源 PR；需要独立迁移/设计决策的另开 issue
- Sonar 里处置过的误报/接受项要写明理由（`change_sonar_issue_status`）

## 测试组织约定（加测试前先读）

测试规模必须随**行为**增长，不能随源码文件数线性膨胀。判断标准只有一条：**新增测试时问「这条行为会独立地破坏吗」，而不是「这个源文件有没有 spec」。**

### 命名与文件边界

spec 文件按**职责域**命名，不按源文件命名。允许新建或拆分 spec 只有三种理由：

1. 单文件超过约 **450 行**（超出后阅读与定位成本压过组织收益）；
2. 需要**不同的运行环境或 setup**（如 node vs jsdom、真 undici vs mock）；
3. 需要**文件级 `vi.mock` 且与同域其它模块互斥**——`vi.mock` 是 hoisted 的，同一文件只能有一套；mock 冲突是唯一必须拆文件的硬理由。

反之，下列情况**不要**新建文件，直接并入同域 spec 的对应 `describe`：

- 被测对象是一个小 DTO、纯函数、常量表或单方法工具（< 40 行、< 3 个 `it`）；
- 只是把某个源文件的 spec 拆成更小的同名文件。

同域合并不用建目录树镜像 `src/`：`test/unit/common/` 不再有 `interceptors/`、`filters/`、`pipes/` 子目录，统一是 `pagination.spec.ts`、`http-envelope.spec.ts` 这类按职责命名的文件。

### 禁止清单

- **不测框架**：Nest 的模块装配、装饰器元数据、`Test.createTestingModule` 能否编译。唯一的例外是**顺序型契约**（如拦截器链顺序、守卫执行顺序）——顺序错了 e2e 也说不出原因，这类可以保留并只钉顺序本身。
- **不测纯转发**：controller 把参数原样交给 service、hook 把参数原样交给 API 的 `toHaveBeenCalledWith` 断言。这类行为由 e2e 覆盖。
- **不重复覆盖基类契约**：`PageQueryDto` / `CursorQueryDto` 的边界只在基类所在 spec 钉住，子类 spec 只覆盖自己新增的字段。
- **不提交 `.only` / `.skip`**：Vitest 配置已设 `allowOnly: false`，巡检脚本也会拦截。

### 门禁

`pnpm test:audit`（`scripts/audit-tests.mjs`）检查：零断言、纯委托 controller 断言、`.only`、`.skip`/`.todo`、**新增碎片 spec**（< 40 行或 < 3 个 `it`，e2e 除外）、**新增影子 spec**、**目录 spec 数量超预算**（默认 14）。根 `test:audit` 已带 `--fail`，与 CI、pre-push（`node scripts/audit-tests.mjs --fail`）同语义；脚本本身不带 `--fail` 时只报告、退出码 0。

**已知缺口**：`_auth` 路由的 `beforeLoad` 守卫只有一条「导出的是函数」的结构断言（`test/unit/routes/_auth.test.tsx`），改成空实现整套测试仍然全绿。补这条行为应该加在 Playwright 冒烟里（切一个「未登录」网络变体，断言落到 `/login`），而不是再堆一套 Router 单测夹具。

#### 影子 spec 是本仓防膨胀的主守卫

**影子 spec = spec 文件名与某个 `src/` 文件同名**（`foo.service.spec.ts` 对应 `src/**/foo.service.ts`）。实测每新增 1 个 src 文件会配套新增 1.19 个 spec，增速就来自这里：改代码时最省事的做法就是照着源文件名建一个新 spec，而覆盖率是**聚合口径**（未开 `perFile`），所以「每个新文件都要有专属 spec」从来不是门禁要求，只是习惯。

守卫对**新增**影子 spec 直接判失败，提示改成按能力命名并并入同域文件。确有必要的例外（如需要独立进程/环境）在文件里写 `audit-allow: shadow-spec` 并说明理由。

存量影子与碎片是棘轮式豁免，记在 `scripts/test-audit-baseline.json`，**每条都要有理由**；存量消失后必须删掉对应基线条目，否则会报「基线过期」。重建基线用 `node scripts/audit-tests.mjs --write-baseline`（只在明确接受当前全部存量时使用）。

#### 合并 spec 的正确姿势

按能力合并时，**把整个源文件正文包进一个 `describe` 块**，不要把 `describe` 块单独摘出来拼——文件级 helper（`makeXxx`、共享 `let` 变量、`vi.mock` 之后的 `await import`）都依赖文件作用域，单独摘块会得到一堆 `ReferenceError`。经验证可行的结构：

```ts
// 顶层 import 去重后上提
import { ... } from '...';

describe('<能力名>', () => {
  describe('<源文件名>', () => {
    // 原文件全部正文（helper + describe）整体缩进搬入
  });
});
```

注意：函数体内 `await import()` 配合 `vi.mock` 的写法无法安全嵌套，这类文件保持独立，不参与合并。

覆盖率与测试文件数无关（按 `src` 行统计），所以合并 spec 不存在覆盖率风险；但合并时**断言必须逐条搬移，不能顺手删减**——分区阈值（如 `src/common/**` 92% lines）就是为挡住这种退化而设的。

### 编排：根 `projects` + 共享脚手架

- **单一来源**：覆盖率 provider/reporter/报告目录与 `allowOnly: false` 收敛在根 `vitest.shared.mts`，9 份配置统一 `import { baseTest, coverageBase } from '../../vitest.shared.mjs'`。**分域阈值与 include/exclude 一律留在各包配置里**——门禁数字要能被单独 review，抽到共享层只会让人改错地方。
- **每个 project 都有名字**：`backend-unit`、`backend-e2e`、`backend-gen`、`frontend`、`desktop`、`shared`、`redis`、`file-nest`、`react-view-state`，可用 `vitest --project <name>` 单独跑。
- **根 `vitest.config.ts` 只聚合 7 个单测 project**，故意不收 e2e/gen：它们需要准备好的测试库与 `.env`，收进来会让「本地跑一下单测」直接失败。CI 与 `pnpm test` 仍走 turbo 逐包执行，缓存粒度不变。
- 共享文件用 `.mts` 而不是 `.ts`：根 `package.json` 没有 `"type": "module"`（`commitlint.config.js` 仍是 CJS），`.ts` 会被 tsc 判成 CJS 而报错。后端是 `nodenext`，相对导入必须写 `.mjs` 后缀，因此 `apps/backend/tsconfig.json` 把 `rootDir` 放宽到 `../..`；**真正的构建由 `tsconfig.build.json` 钉回 `./src`**，别以为那一项可以删。

### 类型级测试（契约漂移的唯一防线）

- **位置**：`packages/shared/test/contract.test-d.ts`（响应信封 / 分页 / 错误码 / SSE 联合收窄 / 出网字段的负向断言）、`apps/frontend/test/unit/api/contract.test-d.ts`（`src/api/types.ts` 别名 ↔ 生成契约一一对应）。
- **为什么需要**：后端改 DTO → `openapi.ts` 重新生成 → 消费方照样编译通过（只是少个字段或被放宽成可选），直到某个页面读到 `undefined` 才暴露。运行期断言看不出来，只有类型层能拦。
- **开关**：对应包的 vitest 配置 `typecheck: { enabled: true }`，随 `pnpm test` / `test:cov` 一起跑（吃 turbo 缓存），不需要额外 CI job。
- **前端必须写 `typecheck.tsconfig: './tsconfig.app.json'`**：默认读 `tsconfig.json`，而它只有 project references、`files: []`——指错会「检查零个文件」并永远绿。
- `.test-d.ts` 是纯类型文件（没有 `it` 阻塞断言），`scripts/audit-tests.mjs` 的 `TEST_FILE` 天然不收它们，碎片/影子守卫不会误报。
- **写法约定**：用条件类型把结论收成 `true`/`false` 再 `expectTypeOf<X>().toEqualTypeOf<...>()`；负向断言问「某字段是否在 `keyof` 里」。已用变异测试验证门禁有效（把期望翻成相反值 → `TypeCheckError` 立刻红）。

### jsdom 31 / Vitest 5 的坑（已踩过，别再踩）

- **未挂载元素没有 computed style**：jsdom 31 起 `getComputedStyle(el).paddingLeft` 对未 `appendChild` 的元素返回空串（30 时返回内联值）。凡是靠 padding 计算布局的用例，夹具必须把元素挂进 `document.body`。
- **`calc()` 会被解析重排**：同一表达式经 DOM 往返后序列化不同（`(100% - 32px) / 3` → `33.3333% - 10.6667px`），按字面量断言 `style.width` 会假红。正确姿势是让期望值也过一次 DOM 序列化（`probe.style.width = ...`）再比对。
- Vitest 5 默认开启 `clearMocks`；未 await 的异步断言直接失败；`vi.mock` 必须在顶层；覆盖率 glob 不再继承 `perFile`、include/exclude 匹配更精确。升级时先跑 `pnpm test:cov` 比跑 `pnpm test` 更容易暴露问题。

## 架构

### apps/backend（NestJS）

标准模块化结构，入口 `src/main.ts`，端口 `process.env.PORT ?? 3000`。测试集中管理：单测在 `test/unit/`（**按能力域组织，不镜像 `src/` 文件树**），e2e 在 `test/e2e/`，共享夹具/脚手架在 `test/support/`（配置见 `vitest.config.ts` / `vitest.e2e.config.ts`）。`AppModule` 装配：`ConfigModule`（全局）、`LoggerModule`（nestjs-pino）、`CommonModule`、TypeORM（`forRootAsync` 读 `DB_*`）、`UsersModule`（内含并 re-export `PasswordModule`）、`RedisModule.forRootAsync`（来自 `@coool/redis-nest`，`useFactory: redisModuleOptions` 读 `REDIS_*`）、`AuthModule`、`AiModule`（依赖 `ModelProviderModule`，按用户配置的模型解析对话客户端；Ollama 仅 tokenizer 计数用）、`FileModule.forRootAsync`（来自 `@coool/file-nest`，读 `FILE_STORAGE`/`UPLOAD_DIR`）、`KnowledgeModule`、`ModelProviderModule`、`HealthModule`。`DocsModule` 由 `main.ts` 挂载（仅非生产环境）。

- **ESM 约定**：见上文「ESM」。
- **tsx 仅用于 CLI 脚本**（typeorm 迁移、e2e prepare）；`nest build`/`nest start` 走 tsc，会输出 `design:paramtypes`。esbuild 不输出该元数据，因此**后端单测与 e2e** 经 SWC（`unplugin-swc`）转换；Nest 应用本身不经过 SWC。
- **Auth**：JWT access（`JWT_EXPIRES_IN`，默认 15m）+ refresh（`REFRESH_TTL_SECONDS`）；`DenylistService` 用 RedisBloom（`BF.ADD`/`BF.EXISTS`）做登出/换发后的令牌撤销，含双布隆过滤器轮换。
- 公共装饰器：`@Public()`（跳过 JWT 守卫）、`@CurrentUser()`；`AllExceptionsFilter` 统一异常为 `{code,message,data}` 信封；`ApiResponseInterceptor` 包裹成功响应。
- **Swagger 文档不解析 class-validator**：`@nestjs/swagger` 不读取 `@Min`/`@Max`/`@MinLength`/`@MaxLength`/`@Matches` 等装饰器（CLI 插件未启用），校验边界只在**同时**手写进 `@ApiProperty`/`@ApiPropertyOptional` 的 `minimum`/`maximum`/`minLength`/`maxLength`/`pattern`/`default` 选项时才进 `openapi.json` 与前端契约。分页参数的这组声明收敛在 `common/pagination/dto/` 的基类（`CursorQueryDto`/`PageQueryDto`），各列表 DTO 继承；其余请求 DTO 新增/修改校验时两处必须同步写，否则文档与实现静默漂移。`test/tooling/gen-openapi.spec.ts` 的「校验边界同步写进 Swagger」用例钉住了分页参数与主要请求体的文档边界，删注解会挂 CI。

#### 数据库（PostgreSQL + TypeORM）

连接配置走 `@nestjs/config`，从 `apps/backend/.env`（已 gitignore，参考 `.env.example`）读取。**完整变量以 `.env.example` 与 `common/env-validation.schema.ts` 为准**，下表只列常用项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `5432` | 数据库地址/端口 |
| `DB_USER` / `DB_PASSWORD` | `postgres` / `postgres` | 账号密码 |
| `DB_NAME` | `lucy` | 库名 |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis 地址/端口 |
| `JWT_SECRET` | 无 | JWT 密钥（`openssl rand -hex 32` 生成） |
| `JWT_EXPIRES_IN` / `REFRESH_TTL_SECONDS` | `15m` / `604800` | access / refresh 有效期 |
| `BLOOM_ERROR_RATE` / `BLOOM_CAPACITY` / `BLOOM_ROTATION_SECONDS` | `0.01` / `1000000` / `900` | 布隆过滤器参数 |
| `DB_STATEMENT_TIMEOUT_MS` / `DB_IDLE_TX_TIMEOUT_MS` | `30000` / `60000` | Postgres 语句 / 空闲事务上界（0=不限） |
| `MODEL_PROVIDER_SECRET_KEY` | 无 | 模型 API Key 加密密钥（**必填**，≥32 字符；缺失时启动与 `pnpm typegen` 都会失败） |
| `USER_STATUS_CACHE_TTL_SECONDS` | `30` | 用户状态缓存 TTL |
| `REFRESH_ROTATION_MS` / `REUSE_GRACE_SECONDS` | `600000` / `10` | refresh 轮换阈值 / 复用宽限期 |
| `REQUEST_TIMEOUT_MS` / `SHUTDOWN_GRACE_MS` | `120000` / `15000` | 读请求超时 / 停机宽限 |
| `FILE_MAX_SIZE` / `UPLOAD_DIR` / `FILE_STORAGE` | `10485760` / `uploads` / `local` | 文件存储 |
| `LOG_LEVEL` / `LOG_PRETTY` | `info` / 未设 | pino 日志 |
| `OLLAMA_*` / `AI_*` / `MODEL_TEST_TIMEOUT_MS` | 见 `.env.example` | tokenizer、上下文预算、模型连接测试 |

- `TypeOrmModule.forRootAsync` 读取上述变量，`synchronize: false`（schema 只由迁移改），`autoLoadEntities: true`；`uuidExtension: 'pgcrypto'` + `installExtensions: false` 让 uuid 主键默认值是内置的 `gen_random_uuid()` 而不是依赖 uuid-ossp 扩展的 `uuid_generate_v4()`。**这两项必须与 `src/db/data-source.ts` 保持一致**，否则 `migration:generate` 产出的 DDL 会和运行时实体对不上。
- **迁移一律由 `migration:generate` 从实体生成，不手写 DDL**：实体是 schema 的唯一来源，改实体 → 生成迁移 → 审查 `up`/`down` → `db:migrate`。事务模式用 TypeORM 默认的 `all`，生成的文件不需要手工补声明。
  - 基于实体 diff 生成（对**已迁移**的库跑，产出增量）：`pnpm --filter @lucy/backend exec tsx ./node_modules/typeorm/cli.js migration:generate src/db/migrations/Name -d src/db/data-source.ts`
  - 想要「一份描述当前完整结构的初始化迁移」时：删库重建一个空库，把 `DB_NAME` 指向它再按上面的命令生成（`DB_NAME=xxx` 会覆盖 `.env`，因为 dotenv 不覆盖已存在的环境变量）。
  - `migration:generate` 只比对**实体声明得到的信息**：索引方向只能是 ASC（keyset 的降序排序由 Postgres 反向索引扫描满足，不需要 DESC 索引）、列默认值取自实体上的 `default`（如时间列的 `date_trunc('milliseconds', now())` 必须写在实体里）。
- **e2e 跑在独立测试库上**：连接参数唯一定义在 `test/support/e2e-db-config.ts`（`E2E_DB_*`，缺省 `127.0.0.1:5432` / `lucy_test`；非 `*_test` 后缀、非本机 host 直接抛错，因此绕过 `pnpm --filter @lucy/backend test:e2e`、直接跑 vitest 也拦得住）。`test:e2e` 会先执行 `test/support/prepare-e2e-db.ts`：重建测试库 → `runMigrations()` → **验一次 `migrate → revert → migrate` 往返**；`test/support/require-e2e-db.ts` 作为 `setupFiles` 再做一次只读体检，直接跑 vitest 时会明确提示先跑 prepare。库名不能写在各 spec 顶部——ESM 提升会让赋值晚于 `ConfigModule` 读取 `.env` 并快照的时刻（实测会打到开发库）。

#### Redis（Docker + RedisBloom）

Redis 集成逻辑已抽到 `packages/redis`（`@coool/redis-nest`），后端经 `RedisModule.forRootAsync` 消费，`DenylistService` 用其 `RedisService.raw` 暴露的 client 执行 `BF.*`（登出/换发后的令牌撤销，含双布隆过滤器轮换）。改动该包源码后**类型校验直接读 `src` 免构建**（`exports.types`→`src/index.ts`）；但后端**构建/运行**前仍须先 `pnpm --filter @coool/redis-nest build`。

根目录 `docker-compose.yml` 起 `redis/redis-stack-server`（容器名 `lucy-redis`，加载 RedisBloom 模块），供 DenylistService 做令牌撤销/设备去重。

- 连接：`127.0.0.1:6379`，仅绑定本机、无密码（如需密码在 compose 中加 `requirepass`）。
- 持久化：命名卷 `redis-data` + AOF（`--appendonly yes`），`restart: unless-stopped`。
- 常用命令：`docker compose up -d`、`docker compose ps`、`docker compose logs -f redis`、`docker compose down`。

### apps/frontend（Vite + React）

Vite + React 19 + TS（strict），Tailwind 4。构建脚本 `tsc -b && vite build`（`tsconfig.json` 引用 `tsconfig.app.json` + `tsconfig.node.json`）。dev server 将 `/api` 代理到 `http://localhost:3000`（后端，`/api` 前缀在代理处 rewrite 去除），前端 dev 请求 baseURL 为 `/api/`。

- **`vite dev` 与 `NODE_ENV`**：外部 shell / CI / IDE 若带着 `NODE_ENV=production`，Vite 会把 `import.meta.env.DEV` 判成 false（`DEV = !(NODE_ENV === 'production')`），前端于是改用 `/${API_VERSION}/` 而不经 `/api` 代理，登录等写请求被 SPA fallback 拦成 404。`vite.config.ts` 已在 `serve` 时把 NODE_ENV 钉回 `development`（`vite build` 的 production 语义不受影响）。同理 e2e 用例（如 docs）也不能继承外部 NODE_ENV，要显式设定。

- **路由**：TanStack Router 文件式路由（`src/routes/`）：`_auth/login|register`；`_layout/{index,chat,integration,knowledge,users}`；`_layout/integration/model-provider`；`_layout/knowledge/$kbId`。`src/routeTree.gen.ts` 由 `@tanstack/router-plugin` 自动生成，勿手改。
- **状态/请求**：TanStack Store（`src/stores/auth.ts`）+ TanStack Query（`src/queryClient.ts`）；antd 6 + `@ant-design/pro-components` + ahooks。
- **别名**：`tsconfig.app.json` 定义 `@/*` → `./src/*` 与 `@test/*` → `./test/*`，由 Vite 8 内置的 `resolve.tsconfigPaths: true` 解析（没有 `vite-tsconfig-paths` 插件）；`@api`/`@bg`/`@components` 等短别名并不存在，统一用 `@/api/...` 这类路径。
- **目录**：`src/api`（hook-fetch HTTP 客户端）、`src/auth`（AuthProvider）、`src/backgrounds`（视觉特效）、`src/components`、`src/hooks`、`src/routes`、`src/stores`、`src/theme`、`src/assets`；测试集中到 `test/unit/`（**按能力域组织，不镜像 `src/` 文件树**）、`test/e2e/`、`test/support/`（fixtures + setup）。
- **测试**：Vitest + jsdom + Testing Library。覆盖率门禁 **全局 80%**（与 Sonar new_coverage 对齐），`src/api` / `src/hooks` / `src/stores` / `src/components` / `src/routes` 另有更高分域阈值（`apps/frontend/vitest.config.ts`）；后端全局 80% + 分域阈值（`apps/backend/vitest.config.ts`）。CI 用 `test:cov`，本地推送前由 `.husky/pre-push` 跑同一套门禁。
- **e2e 冒烟**（`test/e2e/smoke.spec.ts` + `playwright.config.ts`，CI 里是独立 job `frontend-e2e`）：逐个打开全部路由，断言文档标题 / 页面锚点 / 落地路径，并要求**控制台无 error、无未捕获异常**。全程在浏览器网络层拦掉 `/api/**`（连同 `/v1/**` 一起拦，以免隐式依赖上面那处 NODE_ENV 修正），不依赖后端进程。存在的理由：React Compiler 会把 `useCallback(fn, [])` 这类「不依赖响应式值」的回调提升到模块作用域，一旦它捕获了不该捕获的局部变量就只在运行时炸（`ReferenceError` + 整页白屏），而 tsc / lint / vitest 全都发现不了（前端 vitest 用 `@vitejs/plugin-react`，没有加载 React Compiler preset）。本地首次跑需 `pnpm --filter @lucy/frontend exec playwright install chromium`；webServer 显式绑 `127.0.0.1`——vite 默认绑 IPv6，用 `localhost` 探测会看不到已在跑的 dev server，转而自己再启一个并撞端口。

### apps/desktop（Electron）

electron-vite v6 三段构建：`main`/`preload` 在 `apps/desktop/src`，`renderer` 直接把 `apps/frontend` 作为 Vite root（插件/别名/`/api` 代理统一在 `apps/frontend/vite.shared.ts`，Web 与 Electron 共用一份）。入口 `src/main/index.ts`、`src/preload/index.ts`，产物 `out/main`、`out/preload`、`out/renderer`，`package.json#main` 指向 `out/main/index.js`。

- **后端独立运行**：桌面端不托管 NestJS（不改 Postgres/Redis 依赖）。dev 时 renderer 经 electron-vite 的 `/api` 代理访问 `localhost:3000`；build/preview 时 `src/main/server.ts` 起一个只绑 `127.0.0.1` 的本地 HTTP 服务，同时把 `/api`、`/v1` 反代到后端（`LUCY_BACKEND_URL` 可覆盖）。渲染进程始终是同源 HTTP，HttpOnly + SameSite=Lax 的 refresh cookie 正常生效，避免 `file://` 下登录失效。
- **renderer base 必须为 `/`**：electron-vite 在 production 强制 `base: './'`（file:// 设计），会让 `/knowledge/:id` 这类嵌套路由刷新后把 `./assets/*` 解析到 `/knowledge/assets/*`。配置里用 post 阶段的插件改回 `/`；静态服务器对无扩展名路径做 SPA fallback。
- **dev 端口**：Electron renderer 固定 5174（严格端口），与浏览器端 5173 错开，`pnpm dev:all` 可同时跑。
- **dev 生命周期**：`pnpm dev` / `dev:desktop` / `dev:all` 由 `scripts/dev.mjs` 编排——后端探测 `/health/ready` 通过后才启动 Electron（`--all` 时同时启动浏览器端）；Electron 窗口关闭（electron-vite 随 Electron 退出）或任一服务异常退出时，按进程树停止全部服务，避免后端与 `nest start --watch` 孙进程残留。就绪等待默认 120s，可用 `DEV_READY_TIMEOUT_MS` 调整；DB/Redis 未就绪时后端返回 degraded，脚本只告警不阻塞。
- **安全基线**（`src/main/security.ts` + `webPreferences`）：`sandbox`/`contextIsolation` 开，`nodeIntegration`（含 worker/subframe）关，`webSecurity` 开，`allowRunningInsecureContent`/`experimentalFeatures`/`webviewTag` 关；同时下发 CSP（prod 严格，dev 放行 Vite HMR 与内联脚本；`img-src` 额外放行 Unsplash 背景图）、默认拒绝所有权限请求（仅放行 `clipboard-sanitized-write`，供表格 copyable）、`will-navigate` 只允许同 origin、新窗口一律 deny 且仅把 http(s) 外链交给系统浏览器、禁止 `<webview>`。新增远程资源/外部能力时同步更新 `security.ts` 的 CSP 与权限白名单。
- **测试**（`apps/desktop/test/`）：Vitest + node 环境，覆盖 `src/main/server.ts`（静态服务、SPA fallback、路径越界、`/api` 反代与 502）与 `src/main/security.ts`（CSP、权限白名单、外链/导航加固）；覆盖率门槛 80%。`src/main/index.ts` / `src/preload/index.ts` 是 Electron 启动壳，测试中显式排除。
- **打包分发**（electron-builder 26，配置 `electron-builder.yml`）：`run pack` 产出未压缩目录 `release/win-unpacked`，`run dist:win` 产出 NSIS 安装包 `release/Lucy-<version>-x64-setup.exe`（非一键安装、允许改安装目录）。只打包 `out/**` + `package.json`：renderer 已全量打包并压缩（`minify: true`）、main/preload 已打成 CJS，生产依赖为空，因此不收集 `node_modules`（`npmRebuild: false`）。`publish: null` 防止误上传；`compression: maximum`。应用图标为 `apps/desktop/build-resources/icon.png`（由 `apps/frontend/public/favicon.svg` 经 Playwright 渲染为 512x512）。注意 `pnpm ... pack` 会命中 pnpm 内置命令，必须写成 `pnpm ... run pack`。代码签名未配置，Windows 会提示未知发布者；需要签名时设置 `CSC_LINK`/`CSC_KEY_PASSWORD`（macOS）或 `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD`（Windows）后重跑即可。
- **安装包不含后端**：NestJS/Postgres/Redis 仍需独立运行，桌面端启动后访问 `http://localhost:3000`（或设置 `LUCY_BACKEND_URL`），否则 API 请求返回 502。

### packages/shared（@lucy/shared）

前后端共享的基础设施类型与常量：`ApiResponse`、`ErrorCode`/`ErrorCodeValue`、`API_VERSION`、`PageQuery`、`PageResult`、`CursorPageResult`、查询参数类型与 `AiStreamEvent` 等（字段级常量在 `contract-limits.ts`）。接口契约类型（前端别名为 `User`/`LoginResult` 等，对应生成的 `UserListItemDto`/`LoginResultDto`）由后端 Swagger spec 经 openapi-typescript 生成到 `src/generated/openapi.ts`（已提交、勿手改），通过 `components['schemas']['xxx']` 消费；改后端 DTO/实体后跑 `pnpm typegen`（内部先 `gen:openapi` 产出 `openapi.json` 再生成类型，`openapi.json` 已 gitignore）。tsup 构建纯 ESM（`--format esm --clean`），`exports.import` → `dist/index.js`。改动后 typecheck 可直接读 `src`（`exports` 的 `types`→`src/index.ts`）免构建；**构建/运行**消费方（backend build、frontend build/test）前先 `pnpm --filter @lucy/shared build`。

### packages/redis（@coool/redis-nest）

自研 NestJS Redis 集成模块，基于 `ioredis`：连接管理（`forRoot`/`forRootAsync` 支持 standalone/sentinel/cluster）、统一 DI（`RedisService`，`global: true`）、统一异常（ioredis 错误包装为 `RedisException` 带稳定错误码）、序列化（默认 JSON，`setJson`/`getJson`）、多数据源（`forFeature` 命名客户端 + key 前缀命名空间）、`hashTag`/`pipeline` 工具，及 `RedisService.raw` 逃生舱（暴露底层 client 供 `BF.*`/`eval`）。tsup 构建双格式（`esm` + `cjs`，`dist/index.js` + `dist/index.cjs`），`@nestjs/common`/`@nestjs/core`/`ioredis` 为 peer/dev 依赖。完整文档见 `packages/redis/README.md` 与 `packages/redis/docs/`（VitePress，`pnpm --filter @coool/redis-nest docs:dev` 预览；file-nest、react-view-state 同样有 `docs:dev`/`docs:build`），含真实 Redis 集成测试。改动后 typecheck 可直接读 `src` 免构建；**运行/构建**后端验证前先 build。

### 数据流

前端 `src/api/` 基于 `hook-fetch`：只有一个 `http` 实例（`authHeader` 附加 Bearer，`refreshOn401` 在 401 时单飞刷新并带新 token 重放一次；登录/注册/刷新/SSE 等通过 `extra.skipAuthRefresh` 跳过刷新）；统一解包 `{code,message,data}` 信封，非 0 / 非 2xx 抛 `ApiError`。`src/api/types.ts` 将生成的 `components['schemas']` 导出为易用别名（`LoginRequest`/`LoginResult`/`User` 等）。dev 环境经 Vite proxy 到后端；新增接口时改后端 DTO/实体、跑 `pnpm typegen`，再在 `src/api/` 加客户端函数。

## MCP 工具

项目接入多套 MCP：**Codegraph**（代码理解，最高优先级）、**WebStorm**（IDE 能力，优先执行类操作）、**SonarQube**（代码质量）、**antd**（组件库 API）。按任务类型选用，详见各节。

### Codegraph MCP（代码理解，最高优先级）

仓库根有 `.codegraph/` 索引，提供符号查找、引用分析、调用链查询、结构浏览等能力。处理任何代码理解/搜索/重构/分析任务时，按以下优先级使用工具：

1. **Codegraph MCP（最高优先级）**：默认先调 `codegraph_explore`——可传自然语言问题或符号/文件名，一次返回相关符号的逐行源码、调用路径与影响面（blast radius）。优先于 grep + 读文件。
2. **直接文件系统读取（回退）**：仅当满足以下任一条件时使用 `Read`/`Glob`/`Grep`：
   - Codegraph 结果明显过期（如代码刚修改、索引未更新）；
   - Codegraph 未覆盖配置文件、非代码文本、生成文件等；
   - Codegraph 调用失败/超时且重试后仍不可用；
   - 需要文件的确切原始内容（完整拷贝、检查空白/注释）。
3. **其他 MCP 工具**：代码理解类任务仍优先 Codegraph。

### WebStorm MCP（IDE 能力，优先执行类操作）

WebStorm IDE 已接入 MCP。当 WebStorm 可用时，**执行类操作优先走 WebStorm 工具**而非 Bash/文件系统直接操作——利用 IDE 的索引、重构引擎与真实终端。判断可用性：`get_repositories` 或 `get_all_open_file_paths` 能否返回本项目；不可用则回退到 Bash/Read/Write。

常用工具：

- **定位/导航**：`search_symbol`、`search_file`、`search_regex`、`search_text`、`get_symbol_info`、`analyze_calls`、`open_file_in_editor`、`get_all_open_file_paths` — 查代码与跳转
- **构建/运行**：`build_project`、`execute_run_configuration`、`get_run_configurations`、`get_project_modules`、`get_project_dependencies` — 构建、跑配置、看模块/依赖
- **质量**：`lint_files`、`get_file_problems`、`reformat_file`、`execute_tool` — 即时检查与格式化
- **重构**：`rename_refactoring` — 使用 IDE 重构引擎（比手改更安全，自动更新引用）
- **Git**：`git_status`、`get_repositories` — 仓库状态
- **文件**：`read_file`、`create_new_file`、`apply_patch` — 读写/补丁（注意：读写正文仍以本机 Read/Write 为准，WebStorm 用于 IDE 同步/补丁）
- **数据库**：`list_database_connections`、`list_database_schemas`、`list_schema_objects`、`introspect_schema`、`execute_sql_query`、`fetch_query_result`、`preview_table_data`、`test_database_connection`、`create_database_connection`、`edit_database_connection` — 数据库导航与查询
- **终端**：`execute_terminal_command` — 在 IDE 内执行命令

优先级与注意：

- **执行类任务（构建、运行、lint、重构、数据库查询、终端命令）优先用 WebStorm**，能拿到 IDE 索引/引擎的结果；但生成文件、`dist/`、构建产物等仍以实际命令验证为准。
- **纯代码理解仍优先 Codegraph**（`codegraph_explore`）；WebStorm 侧重 IDE 状态与执行。
- **代码编辑正文**仍用本机 `Edit`/`Write`（保证逐字准确），WebStorm 的 `apply_patch` 用于需要 IDE 同步的场景。
- 涉及数据库操作（尤其写操作）前先确认连接与目标 schema，避免误写生产数据。

### SonarQube MCP（代码质量分析）

处理 SonarCloud/SonarQube 相关任务时使用——质量门禁、issues/漏洞/安全热点、覆盖率缺口、重复代码。项目 key 已固化在 `sonar-project.properties`：**`Cooooooler_lucy`**（org `cooooooler`）。

常用工具：

- `get_component_measures`（ncloc/complexity/violations/coverage）、`search_sonar_issues_in_projects` — 查指标与问题
- `get_project_quality_gate_status` — 质量门禁状态（提交/合并前确认未引入新问题）
- `get_file_coverage_details`、`search_files_by_coverage` — 覆盖率缺口
- `get_duplications`、`search_duplicated_files` — 重复代码
- `show_rule`、`analyze_code_snippet` — 规则详情 / 代码片段分析
- `search_security_hotspots`、`show_security_hotspot`、`change_security_hotspot_status` — 安全热点
- `change_sonar_issue_status` — 处置 issue
- `search_my_sonarqube_projects`、`search_metrics`、`list_branches`、`list_pull_requests` — 定位项目/指标/分支

关键注意：

- **分支 vs PR 上下文**：长/短命分支分析用 `branch`（可用 `list_branches` 发现，git 分支名也可用）；PR 分析用 `pullRequest`（key 来自 `list_pull_requests`，**绝不能传 git 分支名**）。两者不可同时传；都省略则查项目默认分支（本仓为 `master`）。
- **项目 key 解析**：直接使用 `Cooooooler_lucy`，无需搜索；不确定时再用 `search_my_sonarqube_projects`。
- 修改代码后、提交/合并前，可先查质量门禁与新增 issue，避免引入回归。
- **重复率只统计生产代码的「业务重复」**：`sonar-project.properties` 的 `sonar.cpd.exclusions` 把 migrations、测试文件（`*.spec.ts` / `*.test.ts` / `*.test.tsx`）与后端 `**/dto/**` 排除在 CPD 之外。测试的夹具与断言模板、以及「允许式白名单」DTO 的平铺字段声明天然成片重复，对它们设门槛只会逼出为过门禁而写的抽象；这份排除**不影响**代码规范、漏洞/安全热点与覆盖率（覆盖率另有 `sonar.coverage.exclusions`）。新增此类「结构性重复」的目录时，往 `sonar.cpd.exclusions` 里补一条并写清理由。

### antd MCP（Ant Design 官方 API 查询）

前端使用 antd 6.5.3 + `@ant-design/pro-components`。编写/调试 antd 组件、查询组件 API/props/设计 token/示例代码、版本升级时使用。

常用工具：

- `antd_info`（组件 API：props/类型/默认值）、`antd_doc`（完整文档）、`antd_demo`（示例源码）— 使用组件时查 API 与用法
- `antd_token`（全局或组件级设计 token）、`antd_semantic`（classNames/styles 语义化定制结构）— 样式定制/主题
- `antd_changelog`（版本变更、两版本间 API diff）— 升级或排查破坏性变更
- `antd_design_md`（v6 设计语言文档）— 整体设计语言参考

说明：项目当前为 antd v6，设计语言文档仅 v6 发布；如需版本间 API 差异用 `antd_changelog` 的 v1/v2 diff 模式。写 antd 代码时可同时参考 antd skill 与官方 MCP 查询。
