# PR 评审流水线

本文件承载 AGENTS.md §6.1 的完整机理。操作流程（何时触发、怎么判读、怎么处置）留在 AGENTS.md §6.2/§6.3。

两条互补链路，都不随 push 自动跑：

- **PR-Agent**（`.github/workflows/pr-agent.yml` + `.pr_agent.toml`）：PR 评论 `/review`、`/describe`、`/improve`、`/ask` 触发，配置从默认分支读，用 `DEEPSEEK_KEY`（DeepSeek BYOK）。它原生支持 `[skills]` 但是单次模型调用、没有文件读取工具、受 `max_skills_tokens` 限制，因此未启用。
- **Skill Review**（`.github/workflows/pr-skill-review.yml`）：**只有手动入口**——在 PR 上评论 `/skill-review`（`issue_comment`，限 `OWNER`/`MEMBER`/`COLLABORATOR` 且非 bot，避免外部贡献者消耗 owner 账号额度）。headless 跑 Command Code CLI（`COMMAND_CODE_API_KEY`，模型固定 `deepseek/deepseek-v4.1-flash`），按路径加载完整技能：前端 `vercel-react-best-practices`、后端 `nestjs-best-practices`；两侧并行（同一 job 后台进程 + `wait`），整轮耗时取较长一侧。某侧补丁为空就跳过该侧，两侧都空则 N/A 直接 success。
  - 结果**每次新发一条评论**（marker `<!-- pr-skill-review -->` 仅作标识）；读评审要读**最新一条**，并核对其「评审 commit」是否等于当前 head。
  - 结束时在 head SHA 上写 `skill-review` commit status（pending → success/failure）；master 的 ruleset 把它设为必需检查——没状态、失败、或写在旧 SHA 上都合不了。
  - 早停防护在 `.github/skill-review/scripts/review-with-retry.sh`：输出 < 500 字节或汉字 < 30 判早停、重试一次（第二次改 `--effort off`，单次输出预算会被 reasoning 吃光，`--effort low` 不够），两次不合格就不发残缺评论；「未发现需要修改的问题」不算早停。
  - 为什么只有手动入口：SonarCloud 机器人会在 PR 创建/更新后数分钟发质量门禁评论，与自动触发落进同一 concurrency group，把正在跑的评审取消（job 级 `if` 拦不住——排队先发生、`if` 后求值，被取消的 run 只显示 `skipped`）。并发组现已按评论是否以 `/skill-review` 开头分桶（`-review` / `-skip`），机器人评论不再取消评审；自动触发入口已删除。
- 技能放在 `.github/skill-review/skills/`（入库，已进 `.prettierignore`；`.commandcode/`、`.claude/` 被 gitignore，CI 用不了）。更新技能直接替换目录内容。
