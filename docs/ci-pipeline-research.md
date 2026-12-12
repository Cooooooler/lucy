# CI 流水线调研与重构（2026-12）

> **范围**：上游仓库的真实 workflow 文件（`gh api` 直读，非二手文章）+ 本仓改造前后的实测数据。 **用途**：作为本仓 CI 的决策依据与维护手册——每条结构性结论都带上游路径或本仓可复跑的验证命令。 **姊妹文档**：`docs/vitest-architecture-research.md`（同一方法论的测试编排调研）。

---

## 0. 一页结论

1. **「产物正确性」与「发布」是两件事**：前者进 PR 门禁、不需要任何 token；后者才需要 OIDC/secret。上游主流两者分仓分 workflow，本仓此前两者都没有。
2. **只有经过任务图（turbo）才有缓存**：`pnpm --filter X test:cov` 不产生任务哈希，写了缓存也不会命中。这是本仓旧 CI「有缓存配置但零收益」的根因。
3. **job 级跳过 = 丢信号**：跳过测试换来的机器时间，会在某天以「回归上线」的形式还回来。上游的取舍是「job 照跑、让任务图内部无事可做」。
4. **必需检查要聚合**：14 个 job 逐个勾 required，等于每次增删 job 都要改仓库设置，漏一次就是「红着也能合」。聚合 job + `if: !cancelled()` 是目前唯一不踩坑的写法。
5. **钉 SHA 必须配自动更新**：没有 dependabot/renovate 的 SHA pin，会退化成「永不过期也永不更新」，比不钉更危险。
6. **merge queue 是独立事件**：只在 `pull_request` 上跑的门禁，一旦开队列就永远等不到上报，合并卡死在 Expected。
7. **覆盖率的价值在「看得见」**：门禁数字（Sonar）和「这一行没覆盖」（PR 注释）是两件事，后者决定人愿不愿意补测试。
8. **钉别人的 action，钉不住别人的 docker 镜像**：`uses: org/action@sha` 对 docker 型 action 只钉住外壳；真正执行的代码由 action 内部 `image:` 决定，可能是个滚动 tag。

---

## 1. 调研方法与证据等级

- **上游证据**：`gh api repos/<owner>/<repo>/contents/<path>`、`commits/<ref>`、`git/tree` 直读默认分支文件；docker 镜像 digest 从 registry manifest 解析。未 clone、未写入上游。
- **本仓证据**：所有「本仓如何」的判断都附可复跑命令与当次输出，见 §6。
- **证据等级**：结构性结论附上游 `file` 或 URL；没读到的一律写「未坐实」（§7），不做推测。
- **口径**：job 数、行号均指改造**前**的 `.github/workflows/build.yml`（375 行）与改造**后**的 `.github/workflows/ci.yml`（435 行）。

---

## 2. 上游怎么做的

### 2.1 增量与缓存

| 仓库 | 做法 | 证据 |
| --- | --- | --- |
| vercel/turborepo | `TURBO_CACHE: ${{ fork ? 'local:rw' : 'remote:rw' }}` + `--affected`；fork PR 降级本地缓存，否则拿空 token 全量 miss | `.github/workflows/test-js-packages.yml` |
| vercel/turborepo | 用 OIDC 换短期 Remote Cache token（`vercel/setup-turborepo-remote-cache-action`），不落长期 secret | `.github/workflows/turborepo-test.yml` |
| create-t3-turbo | 完全不做变更检测：三个 job 全量跑，靠缓存吸收成本 | `.github/workflows/ci.yml` |
| 官方文档 | 无远程缓存时的兜底配方：`actions/cache` 恢复 `.turbo`，key 用 sha、restore-keys 用前缀 | turborepo.dev/docs/guides/ci-vendors/github-actions |

两派取舍很清楚：**要么让「跳过」发生在任务图里（job 照跑、永远有真实结论），要么全量跑 + 缓存**。没有一家用 job 级 `if` 去跳测试再指望信号不丢。

GitHub 侧有一条硬约束：workflow 级路径过滤会让必需检查停在 Pending、永久阻塞合并（docs.github.com「skip-workflow-runs」）。所以「省机器」只能做在 job 级或任务图里。

### 2.2 PR 反馈

| 仓库 | 做法 | 证据 |
| --- | --- | --- |
| excalidraw | `davelosert/vitest-coverage-report-action` + `if: always()`，用 sticky 评论贴覆盖率表 | `.github/workflows/test-coverage-pr.yml` |
| next.js | 单一聚合 job（`if: always()` + `exit 1`）作为唯一必需检查 | `.github/workflows/build_and_test.yml` |
| cal.com | Playwright 8 分片 + `blob-report-<shard>` 上传；独立 merge job 用 `merge-reports` 汇总 | `.github/workflows/e2e.yml`、`merge-reports.yml` |
| microsoft/playwright | 自己的 blob 上传 action 先 `unzip -t` 校验完整性 | `.github/actions/upload-blob-report/action.yml` |

一个反直觉的坑（Jake Wharton 有专门一篇）：**只写 `needs:` 的聚合 job，在被依赖任务失败时会被判 `skipped`，而 skipped 的必需检查在 GitHub 上显示为成功** —— 聚合反而把红变绿。必须 `if: !cancelled()` + 显式失败步。

### 2.3 供应链与工作流自检

| 仓库 | 做法 | 证据 |
| --- | --- | --- |
| withastro/astro | 24 个 workflow、79 处 SHA pin、0 处 tag；updater 是 renovate `helpers:pinGitHubActionDigestsToSemver` | `.github/renovate.json5` |
| vitest-dev/vitest | 53 SHA / 18 tag 混合：刻意不 pin `actions/**`、`github/**` | renovate 配置 |
| vercel/turborepo | 64 SHA / 0 tag，但仓库里**没有任何** dependabot/renovate → 靠人工更新 | —— |
| libexpat / astral-sh/uv | zizmor action 进 CI（`zizmorcore/zizmor-action`），策略段用 `.github/zizmor.yml` | `.github/workflows/zizmor.yml` |

zizmor 的 `unpinned-uses` 默认就是全仓 hash-pin，理论上「引一个 zizmor 就够」。但它的安装只有两条路：`pipx` 或引一个第三方 action——对一个本该零依赖的门禁来说都是多一层信任，本仓因此没引（§5）。

### 2.4 发布产物

| 仓库 | 做法 | 证据 |
| --- | --- | --- |
| trpc/trpc | `verify-packed`：`pnpm pack` → 解包遍历 `exports/main/module/types/bin` 逐个断言文件存在 → 再在临时 consumer 目录 `npm i <tarball>` + `tsc` 多 resolution 模式 | `.github/workflows/main.yml`、`scripts/verify-packed.ts` |
| apollographql/apollo-client | 专用 `arethetypeswrong.yml`：`attw --pack dist` 输出到 `$GITHUB_STEP_SUMMARY` | `.github/workflows/arethetypeswrong.yml` |
| mswjs/msw | `publint` 紧跟 build，再跑 node/browser 解析测试 | `.github/workflows/compat.yml` |
| colinhacks/zod | 不用 publint/attw，自建多解析模式 fixture 包 | `test.yml` / `release.yml` |

共同点：**都在 PR 上跑、都不发布**。区别只在「用现成 linter」还是「真实安装 + 类型检查」——后者更硬（trpc/zod），前者更便宜（msw/apollo）。本仓采纳的是最便宜那一档的自研版本（§4）。

---

## 3. 本仓改造前的问题

| # | 问题 | 证据 |
| --- | --- | --- |
| 1 | 6 段逐字复制的 per-package 测试 job，只有包名/artifact/路径不同 | 旧 `build.yml:56-302`（约 180 行） |
| 2 | 测试走 `pnpm --filter X test:cov`，**绕过 turbo**，`turbo.json` 的 `test:cov` 任务形同虚设 | 旧 `build.yml:67,122,213,233,253,274,295` |
| 3 | composite setup 默认预构建 4 个内部包 → 6 个 job 各一遍 = 每轮 24 次 tsup | 旧 `setup/action.yml:38-45` + 7 处 `build-internal-packages: 'false'` |
| 4 | 13 个 job 全无 `timeout-minutes`（缺省 360 分钟） | 旧 `build.yml` 全文无该键 |
| 5 | `packages/redis` 的 `files` 只有 `["dist"]`，而 `exports.types` 指向 `./src/index.ts`；CI 里没有任何东西 pack 过它 | `packages/redis/package.json`（当时） |
| 6 | 无工作流自检、无 `merge_group`、action 全用 tag、无依赖更新 | 旧 `build.yml:3-8`、`.github/` 无 dependabot |

第 5 条是**真实发布缺陷**，不是理论风险：当时 `pnpm pack` 出来的 tarball 只有 6 个文件（`dist/*` + `package.json` + `README.md`），`src/` 不在里面，任何 `moduleResolution: node16|nodenext|bundler` 的消费者解析类型都会失败。

---

## 4. 改造后的结构

### 4.1 13 个 job

| job | 作用 | 关键点 |
| --- | --- | --- |
| `lint` | eslint + prettier `--check` | 格式化从「提交时顺手改」升级为门禁 |
| `typecheck` | `turbo run typecheck` + 测试巡检 | `^build` 负责构建依赖，composite 不必预构建 |
| `workflows-lint` | actionlint（官方 docker 镜像） | 零第三方 action |
| `build` | `turbo run build` | 打包期失败（React Compiler 提升、ESM 漏 `.js`）只有这里能拦 |
| `test` ×6 | 矩阵：backend / frontend / shared / file-nest / react-view-state / desktop | 全部 `turbo run test:cov --filter=<pkg>` |
| `redis-tests` | 同上，单独成 job | `services` 只能挂整个 job，矩阵腿挂不了 |
| `backend-e2e` | 真 PG + Redis，迁移往返 | `need_internal_builds: 'true'`（直接起真进程） |
| `frontend-e2e` | Playwright 冒烟（网络层拦截 `/api`） | 浏览器缓存 + 报告 `if: always()` |
| `frontend-stack-e2e` | 真浏览器 → dev server → 真 NestJS → 真 PG | 同上 + 两个 required secret |
| `contract-drift` | `pnpm typegen` 后比对生成物 | 挡住「忘了提交 openapi.ts」 |
| `pack-check` | `pnpm build` → `pnpm pack:verify` | 新增，见 4.2 |
| `sonarqube` | 收 6 份 lcov + 扫描 | 只依赖 `test` 与 `redis-tests` |
| `ci-success` | 聚合，唯一必需检查 | `if: !cancelled()` + 显式 `exit 1` |

### 4.2 九个设计决定与理由

1. **矩阵取代复制**：新增包时「再抄一段」这一步不存在了，也就不会漏。矩阵腿必须带 `cache_suffix`，否则 6 条腿共享同一个缓存键互相覆盖。
2. **`turbo run test:cov --filter=` 取代 `pnpm --filter`**：只有前者有任务哈希。这是「缓存是否有效」的总开关，比加不加 `.turbo/cache` 更关键。
3. **composite 默认不预构建内部包**：走 turbo 的 job 由 `^build` 自建；只有 e2e 这类直接起真进程的 job 显式开 `need_internal_builds`。
4. **`.turbo/cache` 用 `actions/cache`**：无远程缓存时的唯一跨 job 途径；key = 平台+workflow+job+suffix+lockfile hash+sha，restore-keys 用两级前缀。⚠️ 不要用 `key: ${{ github.sha }}` 单键——那等于永不命中。
5. **`ci-success` 而不是逐个勾 required**：理由见 §2.2 的 skipped 坑；以后增删 job 只改它的 `needs`。
6. **`merge_group` + `cancel-in-progress: ${{ event != 'merge_group' }}`**：队列的 run 正在做最终验证，不能被同 ref 的后续 run 取消。
7. **覆盖率评论只发 backend / frontend 两条**：7 个包各发一条是噪音；desktop 干脆不上传 artifact（它整块在 `sonar.coverage.exclusions` 里，传了没人消费）。fork PR 的 token 只读，写评论会失败，所以限定同仓 PR。
8. **`pack-check` 用零依赖脚本而不是 publint/attw**：`scripts/verify-packed.mjs`（143 行）做 attw/publint 的核心断言——manifest 声明的每个入口都在 tarball 内 + 依赖协议无 `catalog:` 泄漏。代价是自己维护 143 行，收益是不引依赖、规则可读、能顺手挡住本仓特有的「types 指向 src」写法。上 publint/attw 是它的下一步，不是替代。
9. **action 全钉 SHA + dependabot（仅 github-actions）**：SHA 保证不可变，dependabot 保证它会动。**npm 生态没开**——本仓依赖几乎全走 `catalog:`，dependabot 读不懂，只会产出改不动 lockfile 的 PR；依赖自动化该换 renovate（支持 pnpm catalog）。

### 4.3 顺手修掉的两处

- `packages/redis/package.json` 的 `files` 补上 `src`，与 `file-nest` / `react-view-state` 对齐。**没有改 `exports.types` 指向 dist**：那会推翻「类型直接读源码、typecheck 免构建」的既有约定，属于另一个决策。
- `pr-agent.yml` 的 `the-pr-agent/pr-agent@main` 换成 `docker://pragent/pr-agent@sha256:94c7134…`。理由见 §0-8：上游 action 的 `image:` 指向一个 `Dockerfile`，内容就是 `FROM pragent/pr-agent:github_action`（滚动 tag），钉 action SHA 钉不住真正执行的代码。升级方式（上游 SECURITY.md）：`docker buildx imagetools inspect pragent/pr-agent:<ver>-github_action --format '{{.Manifest.Digest}}'`。

---

## 5. 采纳 / 不采纳 / 待办

### 5.1 已采纳

矩阵测试、turbo 任务哈希、`.turbo/cache`、`need_internal_builds` 反默认、13 个 job 的 `timeout-minutes`、聚合必需检查、`merge_group`、actionlint、覆盖率 PR 评论、`pack:verify`、`format:check` 进门禁与 pre-push、SHA pin + dependabot(github-actions)、`globalEnv` 收敛、`pr-agent` 镜像 digest。

### 5.2 不采纳（负收益或前提不成立）

| 项 | 理由 |
| --- | --- |
| Turborepo 远程缓存 | 要账号侧开通 token；本仓先在 `ci.yml` 顶部留了两行注释，开通即生效 |
| 自建远程缓存（ducktors 等） | Vercel Remote Cache 所有计划免费（官方文档原句）；自建只增加运维面 |
| zizmor | 安装路径要么 `pipx` 要么第三方 action；SHA pin 这一条已被「全钉 SHA + dependabot」覆盖 |
| harden-runner | 公仓免费但 `block` 模式要逐个放行 pnpm/registry/Sonar/Playwright 域名，长期调试成本高于收益 |
| `pnpm audit` 阻塞 PR | 需要网络、结果与本 PR diff 无关，一个上游新披露就会把正常 PR 打红 |
| codecov | Sonar 已承担 `new_coverage ≥ 80`；trpc 自己的 `codecov.yml` 都把 `patch`/`comment` 关了 |
| Playwright 分片 | 当前只有一套冒烟 spec，3 片 = 3 倍 runner 换零收益 |
| junit 上报（mikepenz 等） | 没有报告消费者的话，artifact 就是下一个「desktop-coverage」；要用就连 action 一起上，属于另一个决定 |
| knip / size-limit | 误报源（tsup exports、vitest setupFiles、typedoc 入口）本仓全中；且三个包都是薄封装，没有独立体积契约 |
| `on.pull_request.paths` 过滤 | workflow 级路径过滤让必需检查停在 Pending，永久阻塞合并 |
| pinact / ratchet | 与 dependabot 的 SHA 更新路径重叠，双写会互相打架 |

### 5.3 待办

1. **远程缓存**：需要账号侧 `TURBO_TOKEN`/`TURBO_TEAM`；`ci.yml` 顶部注释标明补哪两行。
2. **缓存配额清理**：键按 lockfile hash 滚动、靠 LRU 淘汰；撑到 10GB 时需要「PR 关闭即清该 ref 缓存」的 workflow（vercel/turborepo 有 `pr-clean-caches.yml` 可抄）。
3. **旧 PR 会因 `CI success` 卡住**：旧分支里没有这个 job，必须 rebase 到新 master 才会出现该检查。

---

## 6. 已核验断言（可复跑）

| 断言 | 验证方式 | 结果 |
| --- | --- | --- |
| 三个 workflow 语法与引用无误 | `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.12`（Windows/MSYS2 下需前置 `MSYS_NO_PATHCONV=1` 并把 `$PWD` 换成 `F:/project/lucy` 这类原生路径，否则 `-w /repo` 会被改写成 Windows 路径） | exit 0，零告警 |
| 全仓格式一致 | `prettier --check --ignore-unknown .` | 通过 |
| `turbo run test:cov` 路径可用（矩阵腿真跑的命令） | 对 shared / desktop / frontend 各跑一次 | 通过；frontend 连带 `^build` 构建 2 个内部包 |
| turbo.json 改动不破坏任务图 | `node -e "require('./turbo.json')"` + 上一条实跑 | `globalEnv` 18 项，9 个任务 |
| 发布产物门禁有牙（正反双向） | `pnpm pack:verify`；再把 redis 的 `files` 改回 `["dist"]` 重跑 | 正向 3 包 12 入口通过；反向 exit 1 |
| 规则集必需检查 | `gh api repos/Cooooooler/lucy/rulesets/20225459` | `skill-review` + `CI success` |
| PR #151 全绿 | `gh run view 47623192213` | 18/18 通过，整轮 181s |
| PR #153 全绿 | `gh run view 47623878872` | 20/20 通过（含 SonarCloud Code Analysis） |
| 合并后 master 绿 | `bcd85ff`、`d542d1e` 两次 master run | 均 `success` |

---

## 7. 未坐实项（不要当结论用）

1. **「`turbo --dry=json` 生成矩阵」没有上游实例**：vercel/turborepo 的 `--dry=json` 用法只出现在 Rust crate 分片脚本里；5 个官方 example 的 `.github/workflows` 目录不存在（API 404）。本仓的矩阵是静态 `include`，若将来改成动态生成，需自证。
2. **`dependency-review-action` 在 `merge_group` 下的最小参数组合**未实测（本仓也未引入）。
3. **dependabot 与 `catalog:` 的兼容性**：依据是官方生态表（pnpm → npm）+ 推理，未做 A/B 实测。
4. **Vercel Remote Cache 的免费额度细节**：来自官方文档一句原文，未自测。
5. **job 级跳过在 GitHub UI 的最终上报语义**：只验证了 workflow 级路径过滤会导致 Pending 阻塞（官方文档原句），job 级 `skipped` 在必需检查里的显示未逐例取证。

---

## 8. 决策记录

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 是否保留 `build.yml` 文件名 | 改名 `ci.yml` + `name: CI` | 内容已整体替换，旧名字只会误导；检查名由 job 名决定，改名不影响规则集 |
| 必需检查粒度 | 只留 `ci-success`（+ `skill-review`） | 见 §2.2 的 skipped 坑；增删 job 不必再动仓库设置 |
| redis 的 types 指向 | `files` 加 `src` | 保住「类型读源码、typecheck 免构建」的约定；发布时多带源码，代价小于改契约 |
| pr-agent 的固定方式 | 镜像 digest | action 外壳里是滚动 tag，钉 SHA 无效 |
| 覆盖率评论范围 | 只 backend / frontend | 7 条评论是噪音；其余包靠 Sonar 与 artifact |
| 缓存粒度 | 每 job + 每矩阵腿独立键 | 任务图不同，混用只会互相覆盖 |
| 依赖自动化 | 只开 github-actions | `catalog:` 让 npm 生态不可用，见 §4.2-9 |

---

## 9. 落地记录

| PR | 内容 | 合并 commit |
| --- | --- | --- |
| #151 | CI 整体重构（`build.yml` 375 行 → `ci.yml` 435 行，13 job） | `bcd85ff` |
| #153 | `actions/cache` v4 → v6.1.0（Node 20 运行时弃用；v4 分支最后一个提交停在 2025-09） | `d542d1e` |

改动文件：

```
.github/workflows/ci.yml            新增（替换 build.yml）
.github/workflows/build.yml         删除
.github/workflows/pr-agent.yml      @main → 镜像 digest
.github/actions/setup/action.yml    默认不预构建 + turbo 缓存 + cache_suffix
.github/dependabot.yml              新增（github-actions）
scripts/verify-packed.mjs           新增（发布产物门禁）
turbo.json                          test/test:cov 的 env → globalEnv
vitest.shared.mts                   reporter 补 json
package.json                        format:check / pack:verify
packages/redis/package.json         files 补 src
.husky/pre-push                     +format:check
AGENTS.md                           CI 描述同步
```

### 9.1 维护手册：常见改动的落点

- **新增一个工作区包**：在 `ci.yml` 的 `test` 矩阵 `include` 加一行（`pkg`/`label`/`dir`/`artifact`/`path`/`sonar`/`comment`），并把它的 lcov 路径补进 `sonar.javascript.lcov.reportPaths`。`sonar: true` 才会上传 artifact。
- **新增一个 job**：只改 `ci-success.needs`；若它需要内部包 dist 且不经 turbo，加 `need_internal_builds: 'true'`；若它有矩阵，记得给 `cache_suffix`。
- **新增一个 action 引用**：必须钉 SHA（`gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`），并在后面写 `# vX.Y.Z` 注释（dependabot 靠它生成 CHANGELOG 链接）。
- **升 pnpm/Node/依赖**：只改 `.nvmrc`、`packageManager`、`pnpm-lock.yaml`；action 版本交给 dependabot。
- **本地复跑同一套门禁**：`pnpm format:check && pnpm lint:ci && pnpm typecheck && pnpm test:cov && node scripts/audit-tests.mjs --fail && pnpm pack:verify`。

### 9.2 与 `pnpm pr:gate` 的关系

`pnpm pr:gate` 读 `gh pr checks`（全量检查）+ head SHA 上的 `skill-review` 状态，因此 `ci-success` 自动被覆盖，无需在脚本里单独列举——这也是「聚合 job」相对「逐个 required」的一个隐性收益。
