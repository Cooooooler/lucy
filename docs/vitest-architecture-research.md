# Vitest 测试架构调研（2026-12）

> **范围**：12 个在用 Vitest 的知名仓库，读的是各自默认分支上的**真实文件**（`gh api` / raw），不是二手文章。 **用途**：作为本仓测试框架重构的参照与决策依据。每条结论都带 `file` 路径，可复核。

---

## 0. 一页结论

1. **`projects` 已是标准编排单元**：11 个仓库里没有一家用「一个配置 + 改 `environment`」来表达多环境，全部改由 `projects` 表达。`environment` 降格为 project 的一个字段。
2. **测试代码放哪（colocated / 集中式）与怎么编排（projects / 每包一配置 / 多入口）是两件正交的事**，社区常把它们混为一谈。
3. **覆盖率门禁分三派**：vitest `thresholds`（只有本仓与极少数）、codecov 增量挡板（trpc / hono / storybook / element-plus / nuxt）、配了但不设门禁（vue / vite / kit / drizzle）。
4. **e2e 边界在向内收缩**：能用进程内的就不上 Playwright（vue 用 browser mode、storybook 用 addon-vitest、vite 用裸 playwright 库 + vitest runner、kit 同 app 内服务端回落 vitest）。真正留给 Playwright 的只有「多进程 + 真浏览器 + 跨页面」。
5. **CI 分片没那么普遍**：12 个仓库里只有 3 个用 `--shard`，其余靠 project 分组、分布式缓存（nx cloud），或者干脆串行（vite）。

---

## 1. 调研方法与证据等级

- 抓取方式：`gh api repos/<owner>/<repo>/contents/<path>` 与 `raw.githubusercontent.com`，只读，未 clone、未写入。
- 每个仓库记录：默认分支名、抓取 UTC 时间、`package.json` 里 vitest 的实际版本。
- **证据等级**：每条结构性结论附 `file` 路径；没有读到文件的维度统一写「未确认」，不做推测。
- **复核**：文档中 14 条关键断言由 lead 逐条对上游源码复核（见 §10）。
- 版本跨度值得注意：12 个仓库从 **vitest 3.1.3（drizzle）到 5.2.0-beta.1（vitest 自己）**，主流在 5.0.x ~ 5.1.x。

---

## 2. 两个正交维度

| 维度 | 问题 | 实际取值 |
| --- | --- | --- |
| **A. 测试代码放哪** | 与源码同目录，还是集中到 `test/`？ | colocated（多数）/ 集中式（本仓、drizzle、vite playground） |
| **B. 怎么编排运行** | 一个配置还是多个？靠什么分区？ | 单配置 + `projects`（主流）/ 每包一配置 / 多入口配置 / 后缀路由 / 换运行器 |

A 与 B 可以自由组合，例如：TanStack 是「colocated + 每包一配置 + nx 项目图」，vitest 自己是「集中式 + 单配置 + projects + 后缀路由」，本仓是「集中式 + 每包一配置 + turbo」。

---

## 3. 五种编排模式

### 3.1 单配置 + `projects`（事实标准）

| 项目 | 怎么切 project | 证据 |
| --- | --- | --- |
| vuejs/core | 5 个：`unit`(node)、`unit-gc`(`pool: forks` + `--expose-gc`)、`unit-jsdom`、`e2e`(jsdom)、`e2e-browser`(真 Chromium) | `vitest.config.ts:55,69,82,91,107` |
| nuxt/nuxt | 全形态皆 project；fixture 侧把 env×builder×context×manifest 生成为 12+ 个项目，**项目名即矩阵名** | `vitest.config.ts:296,308,322` |
| honojs/hono | 3 个内联 project + `runtime-tests/*/vitest.config.ts` | `vitest.config.ts:24,41,54,67` |
| sveltejs/kit | 根配置**只是清单**，含负向排除 `'!packages/adapter-bun'`、`'!packages/kit'`（防止误扫 20+ 个自带 `vite.config.js` 的测试 app） | `vitest.config.js:9,12` |
| storybook | `projects` 通配 `code/{addons,frameworks,lib,core,builders,presets,renderers}/*/vitest.config.ts` | `vitest.config.ts:34-41` |
| vite（e2e） | 按**运行模式**切：`serve` / `serve-bundled` / `build`，各带 `globalSetup` + `NODE_ENV` | `vitest.config.e2e.ts:23,33,34` |

**收益**：矩阵留在代码里，CI 只做分发（nuxt 的 12 个项目名由数组生成，CI 用 `--project "fixtures:vite-*"` 分组）。 **代价**：单文件会膨胀（nuxt 那份 354 行）。

### 3.2 每包一配置 + 项目图当分区器

- **TanStack/query**：配置塞进每个包的 `vite.config.ts`，`name: packageJson.name`、`dir: './src'`、`environment: 'jsdom'`、`typecheck: { enabled: true }`（`packages/query-core/vite.config.ts:17,18,20,27`）。**完全不用 `projects`**——分区交给 nx 项目图，并行交给 Nx Cloud（`nx-cloud start-ci-run --distribute-on`，按变更集 3~5 个 agent）。
- **trpc**：反过来，根配置**只声明** `projects: ['./packages/*', './tooling/*']`（`vitest.config.ts:8`，整个文件 233 字节），共享配置全在 `vitest.shared.ts`。
- **kit**：`packages/kit/vitest.kit.config.js` 用特名，注释写明「不让数十个子项目误拾」。

**前提**：必须已有 workspace 项目图（nx / turbo / pnpm）；否则「每包一配置」会退化成散落的重复配置。

### 3.3 多入口配置（按被测形态分流，不按包）

- **element-plus**：`vitest.config.mts`（`name: 'unit'`、jsdom）＋ `ssr-testing/vitest.config.ts`（puppeteer 跑 `**/*.puppeteer.{ts,tsx}`，对**构建产物**做 SSR 断言）。个别文件用 docblock 覆盖环境：`packages/components/select/__tests__/select.test.ts:3`。
- **drizzle-orm**：`drizzle-orm/vitest.config.ts`（单测）与 `integration-tests/vitest.config.ts`（集成）互不相干；集成侧用**显式 include 白名单**锁定 6 个数据库目录，再 `maxWorkers: 1` + `fileParallelism: false`（`:81,82`）——并发会打死同一个真实数据库。

### 3.4 文件名后缀 → project（最精巧）

**vitest 自己**（`test/coverage-test/vitest.config.ts`）：`*.v8.test.ts` / `*.istanbul.test.ts` / `*.custom.test.ts` / `*.browser.test.ts` / `*.unit.test.ts`。**同一套用例不必复制五份**就能验证五条 provider/runner 路径。这是「测试代码与运行配置解耦」的极限形态。

### 3.5 换运行器，而不是换 environment

**hono** 把跨运行时做成 **runtime × CI job 二维矩阵**：`node` / `workerd`（真起 wrangler `unstable_dev`）/ `fastly` 走 vitest project；`deno` 走 `deno test`、`bun` 走 `bun test`，最后 coverage job `needs: [main, bun, deno]` 聚合 artifact 出单一覆盖率。

**判据**：能用 project 表达的差异用 project；project 表达不了的（另一套运行时、另一个进程模型）才换运行器。

---

## 4. 12 仓对照总表

| 仓库 | 分支 | vitest | 配置形态 | 测试位置 | 环境分区 | e2e | 覆盖率门禁 | CI 并行 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vitest | main | 5.2.0-beta.1 | 无根配置，按子包下沉；unit 用 `test/unit/vite.config.ts` | `test/<类别>/test/**` | 3 个 pool project + workspaces 包 + browser 包 | vitest 自测自己（`test/e2e` 三 project，`groupOrder` 排序） | 不设 thresholds（阈值是被测特性） | matrix suite×node + browser `--shard=1/2` + `merge-reports` |
| vite | main | ^5.1.2 | 两份：`vitest.config.ts` / `vitest.config.e2e.ts` | `**/__tests__/**/*.spec.ts`（colocated）+ `playground/*/__tests__` | 无 jsdom；按运行模式 3 project + `groupOrder` | Vitest 当 runner + `playwright-chromium` 裸库注入 `page` | 无 | 单 job、四步串行 |
| vuejs/core | main | ^4.1.12 | 单根 + 5 projects | `packages/*/__tests__`（包内集中） | node / forks+expose-gc / jsdom / e2e / e2e-browser | jsdom+puppeteer 为主，Transition 走 browser mode | v8 无 thresholds | 4 job + `parallel:` 步骤 |
| nuxt/nuxt | main | 5.1.2(catalog) | 单根 + 全 projects | `packages/**/*.test.ts` + `test/nuxt` + `test/fixtures` | `environment: 'nuxt'` + 12+ fixture 矩阵 project | Playwright，7 条矩阵 project | 只有 exclude + codecov 上传 | `parallel:` 步骤 / `--project` 分组 / e2e `--shard` |
| sveltejs/kit | main | ^5.0.1(catalog) | 根仅清单 + 每包/子目录各自配置（含负向排除） | `src/**/*.spec.js`（colocated 82 个） | server-dev / sync-ts7(`groupOrder`) / client-runtime(jsdom+forks) | Playwright 13 个 app，**同 app 内服务端回落 vitest** | 无 | include 矩阵（30 行）+ basics `--shard` |
| TanStack/query | main | ^5.0.5 | 每包 `vite.config.ts`，无 projects | `packages/*/src/__tests__`（colocated 287 个） | 全 jsdom；angular 用多配置文件 | 无 | istanbul，无 thresholds，无 codecov.yml | 单 job + Nx Cloud 分布式 |
| trpc/trpc | main | ^5.0.5(catalog) | 根只声明 `projects`，共享在 `vitest.shared.ts` | 混合：`packages/tests/server` + 包内 colocated | 全 jsdom（仅 lint 插件 node） | 只在 examples，不进 CI | codecov `target: auto` + 1% + `patch: off` | 多 job 并行，test 不 shard |
| honojs/hono | main | 5.0.1 | 根 3 内联 project + `runtime-tests/*` | `src/**/*.test.ts`（colocated 125 个） | node/workerd/fastly 走 project；deno/bun 换运行器 | 无 e2e，跨运行时即集成层 | v8 + codecov project 75% / patch 80%(informational) | 按运行时切 job + coverage 聚合 |
| storybook | next | 5.0.5 | 根 `projects` 通配各包配置 | `src/*.test.ts`（colocated） | node project + 唯一 `storybook-ui` browser project（happy-dom + playwright） | Playwright `code/e2e-sandbox` | istanbul，无 thresholds；codecov 2% | CircleCI 动态配置 + tests run 拆分 + Nx Cloud |
| drizzle-orm | main | ^3.1.3(仅 integration-tests) | 两份互不相干配置 | `integration-tests/tests/<db>/` + `drizzle-orm/tests` | 无 projects，靠 pnpm 包边界 + CI matrix | 无（集成层即 e2e） | 无 | matrix shard 16 项 + 真库 services |
| element-plus | dev | ^5.1.2 | 两条入口：`vitest.config.mts` + `ssr-testing/vitest.config.ts` | `packages/components/*/__tests__` | jsdom 为主，个别 docblock 覆盖 happy-dom | 无；`ssr-testing` 用 puppeteer 对构建产物做 SSR | 无 thresholds；codecov 10% + PR 报告 action | Node 版本矩阵，不 shard |

---

## 5. 测试代码放哪：colocated 是默认，但不是唯一

| colocated（与源码同目录） | 集中式 |
| --- | --- |
| vite、hono、TanStack、storybook、kit(`src`)、element-plus、trpc(部分) | **本仓**、drizzle `integration-tests`、vite `playground`、nuxt `test/`、vue `packages/*/__tests__`、kit `app-*/` |

**必须说清的一点**：colocated 的直接后果就是 **spec 文件名与源文件名同名**——也就是本仓 `scripts/audit-tests.mjs` 定义的「影子 spec」。这些项目不看这个问题，是因为它们门禁目标只是「别让 PR 掉覆盖率」，不存在「测试规模随行为而非源文件数增长」的诉求。

**最狠的反例恰恰是 vitest 自己**：`test/<类别>/test/**` 全集中 + 后缀路由，完全不 colocated。

---

## 6. 覆盖率门禁三派

| 派别 | 项目 | 具体口径 |
| --- | --- | --- |
| **A. vitest `thresholds`（含分域）** | **本仓**（全局 80 + 分域 95/92/90/88） | 唯一能表达「核心域不许被胶水层平均」的形态 |
| **B. codecov 增量挡板** | trpc、hono、storybook、element-plus、nuxt | trpc `target: auto` + `threshold: 1%` + `patch: off`；hono project `75%`、patch `80%` 但 `informational: true`；storybook 2%；element-plus 10% |
| **C. 配了但不设门禁** | vue、vitest 自己、vite/kit/drizzle（完全无 coverage 配置） | — |

**解读**：B 派只回答「这个 PR 让覆盖率掉了多少」，回答不了「某一块测试整体被删了没有」。本仓要防的是后者，所以只有 A 能表达。 **别两派都上**：B 的 `target: auto` 与本仓 v8 分域阈值口径不同，同挂会在同一个 PR 给出相反结论（本仓现用 Sonar `new_coverage ≥ 80` 承担增量视角，已经够）。

---

## 7. e2e 边界向内收缩

| 做法 | 代表 | 机制 |
| --- | --- | --- |
| jsdom 跑 e2e，个别升级到真浏览器 | vue | `e2e`(jsdom+puppeteer, 22 文件) + `e2e-browser`(browser mode, 只 Transition) |
| 把 stories 变成测试 | storybook | `storybookTest()` + browser mode + happy-dom；Windows CI 上整项目不加载而非逐个 skip |
| 不用 `@playwright/test`，用 vitest 当 runner | vite | setup 里 `chromium.connect(wsEndpoint)` 把 `page` 注入用例 |
| 同 app 内分层 | kit | 浏览器层给 Playwright，服务端用 `vitest.server.config.js` |

真正留给 Playwright 的只剩「多进程 + 真浏览器 + 跨页面」：nuxt 的 7 条矩阵、kit 的 13 个 app、storybook 的 `e2e-sandbox`。

---

## 8. CI 并行四派

1. **`--shard`**：vitest browser `1/2`（还把占 28% 的 `runner.test.ts` 单列 Windows job）、nuxt e2e `1/3`、kit basics `1/2`。
2. **按 project 分组**：nuxt `--project "fixtures:vite-*"`；vue `pnpm run test-unit compiler` + job 内 `parallel:`。
3. **分布式缓存**：TanStack Nx Cloud（按变更集 3~5 agent）；storybook CircleCI 动态配置 + `circleci tests run` + Nx Cloud。
4. **什么都不做**：vite 单 job 四步串行；vue 四 job 不 shard。

**判据**：分片只在「单 job 排队/超时」时才有正收益。

---

## 9. 对本仓的取舍

### 9.1 采纳

| 采纳项 | 来源 | 理由 |
| --- | --- | --- |
| 升级 vitest 4.1.10 → 5.1.2 + 连带升测试栈 | 12 仓主流在 5.x | 4.x 已被上游抛在后面；v5 的 `clearMocks` 默认、覆盖率匹配口径变化必须先适配 |
| 抽 `vitest.shared.ts` 共享脚手架 | trpc 的 `vitest.shared.ts` | 9 份配置重复了同一套 v8/reporter/allowOnly 骨架 |
| 根 `vitest.config.ts` 用 `projects` 聚合 | tRPC / kit 根清单 | 本地可 `vitest --project backend-unit` 按需跑，统一报告；**turbo 逐包缓存保持不变** |
| 每个 project 命名 | nuxt 的矩阵命名 | CI 将来要按 `--project` 分组时无需再改结构 |

### 9.2 不采纳（负收益）

| 不采纳项 | 理由 |
| --- | --- |
| browser mode | 前端 e2e 冒烟已用 Playwright 覆盖「React Compiler 只在运行时炸」这类真实故障；再上 browser mode 就是两套浏览器栈 |
| codecov 双轨门禁 | 已有 v8 分域阈值 + Sonar `new_coverage ≥ 80`，再加 `target: auto` 会在同一 PR 给出矛盾结论 |
| CI `--shard` | 本仓套件规模属「什么都不做」那一派；分片只在单 job 排队/超时时才有正收益 |
| 每包换配置特名 / 负向排除那套 | 那是 kit 为了几十个自带 `vite.config.js` 的测试 app 才需要的，本仓没有这种形态 |

### 9.3 本仓要顶住的分歧点

- **集中式 + 按能力域命名 + 影子 spec 守卫**：这批项目里没有一家治理「测试随源文件数膨胀」，因为它们的门禁目标不同（§6）。
- **分域阈值**：tRPC / storybook / element-plus 的 codecov 阈值全部是**单一数字**，无法表达「这块不许退」。
- **`allowOnly: false`**：这批项目都靠 CI 侧 `forbidOnly`（Playwright）或根本不设（vitest 默认允许）。配置层禁用比 CI 兜底更早生效。

---

## 10. 已核验断言（逐条对上游源码复核）

vitest `test/unit/vite.config.ts` 三 pool projects + istanbul；vite `vitest.config.e2e.ts` 三 project + `NODE_ENV` 切换；TanStack `name: packageJson.name`/`typecheck`；tRPC `projects` 通配；hono 三内联 project + 两家 `codecov.yml` 阈值；vue 五 project + `execArgv`；nuxt `coverage` 只有 `exclude` + 三 project 名；kit 三 project + `pool: 'forks'` + `!packages/kit`；storybook `projects` 通配 + `storybook-ui` browser project；drizzle `maxWorkers: 1` + `fileParallelism: false`；element-plus `name: 'unit'` + jsdom。

---

## 11. 未坐实项（不要当结论用）

- **覆盖率是否进 required check 未确认**：vue 的 `test-coverage` 脚本在 workflow 里 grep 不到调用方；storybook 声明了 istanbul 与 codecov status，但 CircleCI 侧没找到 `--coverage` 调用（codecov orb 声明了却未见使用）。
- **element-plus 锁 `jsdom 16.4.0` 而 `happy-dom ^21`** 的原因未查。
- 测试文件总数只有 TanStack(287)/hono(125)/kit(82) 有准确计数，其余为路径存在性抽查。
- storybook / kit 的 `packages/*` 子包配置只读了根与少数几份，个别包可能自设阈值。
- 本仓的 vitest 4 ↔ 5 迁移影响面在本文档写作时只做了契约层面核对（`engines`/`peerDependencies`/破坏点清单），实测结论见重构提交。

---

## 12. 决策记录

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 重构深度 | **B 档**：升级 + 抽共享脚手架 + 根 projects 聚合 | 先把结构统一，类型级测试留作下一轮独立变更 |
| 覆盖率门禁 | **数字冻结，只许更严** | 防止重构顺手把门禁变松；需动 include/exclude 时逐条报批 |
| 依赖范围 | **连带升测试栈** | 用户选择；跨大版本项（jsdom 31、jest-dom 8、unplugin-swc 2）逐个验证 |

---

## 13. 落地记录（本次采纳 B 档之后）

### 改动清单

| 文件 | 作用 |
| --- | --- |
| `vitest.shared.mts`（新增） | 共享脚手架：`coverageBase`（v8 + text/json-summary/lcov + ./coverage）与 `baseTest`（`allowOnly: false`） |
| `vitest.config.ts`（新增） | 根 `projects` 聚合 7 个单测 project，供 `vitest --project <name>` / `pnpm test:projects` |
| 9 份包内配置 | 改为 `...coverageBase` / `...baseTest` 复用，并各自补 `name`；阈值与 include/exclude **一字未动** |
| `apps/backend/tsconfig.json` | `rootDir` 放宽到 `../..`（nodenext 跨包 import 共享文件所需；构建仍由 `tsconfig.build.json` 钉回 `./src`） |
| `package.json` | 新增 `test:projects` 脚本；vitest 家族 4.1.10 → 5.1.2，连带升级 jsdom 31 / jest-dom 8 / unplugin-swc 2 / @swc/core / @vitejs/plugin-react / vite |
| `apps/frontend/test/unit/` 两处夹具 | jsdom 31 行为适配（见下） |

### 验证结果

| 门禁 | 结果 |
| --- | --- |
| `pnpm test`（逐包） | backend 50 文件/838 用例，frontend 50/476，desktop 2/25，shared 2/57，redis 9/70，file-nest 4/12，react-view-state 3/16 全通过 |
| `pnpm test:projects`（根 projects） | 120 文件 / 1494 用例通过 |
| `pnpm test:cov`（门禁数字冻结） | 11/11 turbo 任务通过，**未下调任何阈值** |
| 门禁有效性变异测试 | frontend 全局 lines 临时抬到 99.9 → 立刻报 `Coverage for lines (94.76%) does not meet global threshold`；回落即绿，证明 v5 下阈值仍真实生效 |
| `pnpm typecheck` / `pnpm lint:ci` / `pnpm test:audit` | 11/11、7/7、0 问题 |
| `pnpm --filter @lucy/backend test:e2e` | 7 文件 / 45 用例通过（真 Postgres + Redis） |
| `pnpm --filter @lucy/frontend test:e2e` | 9/9 路由冒烟通过 |

### 升级时实际踩到的两个坑（均为 jsdom 31，非 vitest 行为）

1. **未挂载元素读不到内联样式**：`getComputedStyle(el).paddingLeft` 对未 `appendChild` 的元素返回 `""`（jsdom 30 返回 `"32px"`），导致「按内容盒宽度分档」的用例算出多一列。修法是把夹具元素挂进 `document.body`——真实滚动容器本来就在文档里。
2. **`calc()` 被解析重排**：`(100% - 32px) / 3` 经 DOM 往返后序列化为 `33.3333% - 10.6667px`，按字面量断言 `style.width` 的用例会假红。修法是让期望值也过一次 DOM 序列化再比对，断言强度不降（旧实现多扣一次 padding 时两者仍不等）。

### 类型级测试（原 C 档，已一并落地）

- `packages/shared/test/contract.test-d.ts`：响应信封三段式、`PageQuery`/`PageResult`/`CursorPageResult` 形状、`ErrorCodeValue` 收敛为数字、`AiStreamEvent` 按 `type` 收窄，以及四条**负向断言**——`UserListItemDto` 不得含 `passwordHash`、`ConversationItemDto` 不得含 `userId`、`ConversationDetailDto` 必须含 `messages`、`KnowledgeDocumentListItemDto` 不得含 `content`。
- `apps/frontend/test/unit/api/contract.test-d.ts`：`src/api/types.ts` 每个别名必须等于约定的那个 `components['schemas'][...]`（防止把 `User` 指回实体、或让列表项复用详情契约）。
- 开关是 `typecheck: { enabled: true }`，随 `pnpm test` / `test:cov` 跑；**前端必须显式 `typecheck.tsconfig: './tsconfig.app.json'`**，否则默认读只有 project references 的 `tsconfig.json`，会「检查零个文件」而永远绿。
- **门禁有效性已用变异测试证明**：把「不得泄漏 passwordHash」的期望翻成 `true`，立刻得到 `TypeCheckError: Type 'true' does not satisfy ... Actual literal boolean false`；前端同理。注意 vitest 汇总行里的 `Type Errors no errors` 是运行时计数，不能当作类型检查结论——看 `FAIL` 与退出码。

### 明确不做（与 §9.2 一致）

- browser mode、codecov 双轨门禁、CI `--shard`：判定负收益，不引入。
