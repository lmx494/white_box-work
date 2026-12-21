# Whitebox Workflow (`whitebox-workflow`)

把 AI 编程决策从 `AGENTS.md` / `SKILL.md` 的"提示词软约束"升级为**代码强制状态机 + 真实回合防伪门禁 + 工具化 GitHub 检索过滤 + ArchUnitTS 验收守卫**。

> **让用户自己决定怎么到、到哪里，AI 只是代步者。**
> 无论你说得多么清楚，只有你自己才真正知道你要什么——那些说不出口的要求、那些只有你经历过的实际情况，模型猜不到，也不该替你猜。哪怕你的决定在 AI 看来不理性，甚至"想跳楼也得自己决定"，拍板权也必须在你手里。

> 当前为 **DSH（DeepSeek Harness）优先一期版本**（`/whitebox` 触发）；核心状态机与 MCP Server 已解耦，二期可直接挂载 Claude Code 与 Codex CLI 适配器。

---

## 设计理念

1. **AI 起草，人来定稿。** AI 负责拆零件、查资料、写方案卡；人负责看零件表、改等级、拍板选型。AI 永远不自问自答。
2. **零件和等级对人可见、可改。** 拆分不是 AI 的私事：每个零件的职责、边界、验收标准和重要性等级都摆在你面前，你可以改等级、删零件、加备注，改不了的就打回重拆。
3. **低等级 AI 自己定，高等级人来选。** 评完级后，低重要性零件直接锁定由 AI 实现；高重要性零件必须经过 GitHub 实证检索和 6 字段方案对比，由你最终拍板。
4. **fail-closed。** 查不到就是"未定义"，拒绝猜测；占位词（TBD/待定/略）直接拒收；普通聊天回复不产生任何审批授权。
5. **事实必须带来源。** GitHub 方案必须来自真实检索会话且星标数与工具记录一致，编造会被拒；自提方案必须写清验证方式。
6. **全程可审计。** `.whitebox/audit.jsonl` 是 SHA-256 哈希链，篡改任何一条都会被 `doctor` / `whitebox_status` 检出。

## 审批模式：停下来问，而不是替你做主

当流程走到人工节点时，AI 会**停下来**，向你呈现"当前情况 + 预设选项 + 其他"：

- **Step 3 人审**（AI 拆完零件、评完等级后）：DSH 桌面端会**自动弹出结构化审批对话框**——每个零件一个 `HIGH`/`LOW` 选项，"其他"栏可写自由文本（改等级说明、删除零件、打回重拆），用户作答后插件自动提交并继续流程；对话框不可用时退回命令模式：

  ```text
  /wb-approve ok                          批准当前拆分与等级
  /wb-approve P1=HIGH P2=up               改等级（up/提高→HIGH，down/降低→LOW）
  /wb-approve drop=P3                     删除零件
  /wb-approve P1=custom:备注               给零件加方案备注
  /wb-approve revise=要改什么              打回重拆（自由文本）
  ```

  任何无法识别的自由文本也会按 `revise` 处理：**你说什么就审计什么**，AI 不会替你解释或改写意图，只会带着你的原话回去重拆。
  注意：`custom:` 自由文本会吞掉其后到下一个零件键之前的内容，`drop` 等结构化指令请放在 `custom:` 之前（例如 `drop=P3 P1=up P2=custom:备注`）。

- **Step 6 拍板**（高重要性零件的方案对比出来后）：同样自动弹出对话框——每个高重要性零件列出候选方案单选 + "自定义方案"/"补充研究"选项，说明写在 Other 栏；对话框不可用时退回命令：

  ```text
  /wb-approve P1=A P2=B                    按方案编号选择
  /wb-approve P1=custom:自定义方案说明       记为用户指定方案
  /wb-approve P1=research:再找什么          退回补充研究（可带反馈）
  ```

**为什么对话框/命令都不是普通对话？** 因为普通聊天分不清"用户说的"和"AI 自己生成的"。`ctx.userQuestions.ask()` 的答案是宿主生成的结构化数据（AI 伪造不了），`/wb-approve` 则是一次性回合凭证（Turn-Nonce Receipt）：两者都会把答案哈希写进 receipt 后才解锁状态机。这是"连不理性的决定也要由人拍板"在代码层的落地。

## 核心能力（对应 10 个零件）

1. **`P1` 确定性状态机 + 哈希链审计日志**（[src/core/state-machine.ts](src/core/state-machine.ts)、[src/core/ledger.ts](src/core/ledger.ts)）：
   - 严格按 `CLARIFYING -> CLARIFIED -> DECOMPOSED -> WAITING_HUMAN_REVIEW -> REVIEWED -> OPTIONS_RESEARCH -> WAITING_HUMAN_DECISION -> DECIDED -> IMPLEMENTING -> VERIFIED` 流转。
   - `.whitebox/audit.jsonl` 采用 SHA-256 哈希链追加存证，篡改任何一条均可被 `doctor` / `whitebox_status` 检出。
2. **`P2` 人工裁决防伪门禁（Turn-Nonce Gate）**（[src/core/gatekeeper.ts](src/core/gatekeeper.ts)）：
   - 进入 Step 3 / Step 6 时生成一次性挑战码，AI 无法在同一回合自问自答解锁；必须由人工显式执行 `/wb-approve`（DSH）或 `whitebox confirm-turn`（CLI）写入一次性回合凭证后才允许流转。普通聊天回复不产生审批授权。
3. **`P3` GitHub 批量检索与硬过滤引擎**（[src/github/search.ts](src/github/search.ts)、[src/github/client.ts](src/github/client.ts)）：
   - 基于 `octokit`（REST Search + GraphQL 批量拉取 `README` 与 `package.json`/`pyproject.toml`），支持 `HTTPS_PROXY` / `WHITEBOX_GITHUB_PROXY`。
   - 硬删除 `stars < 100`、超过 6 个月未提交、或 `archived` 的仓库；达标方案 `< 3` 时才开放 AI 自提方案补充。
4. **`P4` 6 字段方案卡片强校验**（[src/core/solution-card.ts](src/core/solution-card.ts)）：
   - 强制校验 `这是什么`、`用起来是什么样`、`好处`、`代价`、`你要付出`、`不适合`，以及 GitHub 搜索会话/星标一致性或自提方案验证方法。
5. **`P5` 共享 MCP Server**（[src/mcp/server.ts](src/mcp/server.ts)）：
   - 基于 `@modelcontextprotocol/server` 暴露全部 `whitebox_*` 工具（stdio 模式）；人审/拍板节点会返回 `reviewPrompt` / `decisionPrompt` 提示卡。
6. **`P8` DSH 原生 Cordis 插件与 Skill**（[src/dsh/plugin.ts](src/dsh/plugin.ts)、[.dsh/skills/whitebox/SKILL.md](.dsh/skills/whitebox/SKILL.md)）：
   - 注册 `/wb-status`、`/wb-approve`、`/wb-verify`、`/wb-reset` 原生斜杠命令；
   - `/wb-approve` 按阶段解析：Step 3 支持等级调整/删除/备注/打回，Step 6 支持选方案/自定义/补研；
   - 在 `tools/pre-execute` 瀑布流物理阻断未拍板前的业务文件写入与 shell 执行，并永久禁止 AI 直接篡改 `.whitebox/`。
7. **`P9` 安装、卸载与体检 CLI**（[src/cli/installer.ts](src/cli/installer.ts)、[src/cli/doctor.ts](src/cli/doctor.ts)）：
   - 安全增量合并到项目级 `.dsh/` 或全局 `~/.dsh/`（自动备份旧文件，卸载不误伤原有配置）。
8. **`P10` 实施后 ArchUnitTS 与 AST 反正则守卫**（[src/verifier/verify.ts](src/verifier/verify.ts)）：
   - 基于 `archunit` 检查零循环依赖与模块边界，结合 TypeScript AST 扫描禁止在标记了 `forbidRegexFallback` 的路径中偷塞正则或空桩，并核验 Step 6 拍板依赖是否真实安装并导入。`src/` 下没有非声明源码文件或项目配置无法解析时，验收直接失败。

## 快速上手

```bash
# 1. 构建与全量测试
# ⚠️ 必须用 Windows 侧的 pnpm/npm 安装依赖：在 WSL 里对 /mnt/c 跑 pnpm install
# 会生成 WSL 风格符号链接，Windows node 无法解析，DSH 加载插件时直接
# "Cannot find package 'zod'" 静默失败（apply() 不执行，/wsr 报缺 planner）。
pnpm install
pnpm run build
pnpm test

# 2. 环境体检（若需联网检查 GitHub 连通性请加 --network）
node ./dist/cli/index.js doctor
node ./dist/cli/index.js doctor --network

# 3. 安装到当前项目或全局 ~/.dsh
node ./dist/cli/index.js install --scope project
node ./dist/cli/index.js install --scope global

# 4. 在 DeepSeek Harness (dsh) 中挂载插件运行
dsh web --patch ./.dsh/plugins/whitebox-cordis.patch.yml
```

### 网络与代理说明
- 建议配置 `GITHUB_TOKEN`（或 `WHITEBOX_GITHUB_TOKEN`），将 GitHub 搜索限流从 10 次/分提升至 30 次/分并启用 GraphQL 批量文件拉取。
- 若本机访问 GitHub 需走本地代理，请设置环境变量 `HTTPS_PROXY` 或 `WHITEBOX_GITHUB_PROXY`（例如 `http://127.0.0.1:7890`）。

## 设计取舍与已知边界

写给几个月后回来的自己，也写给想抄这个思路的人：

- **凭证绑定到哪一层？** 对话框答案是宿主生成的结构化数据，receipt 直接记录答案哈希（`source: dsh_dialog`）；`/wb-approve` 直接解析用户输入再进状态机，批准内容就是你说的内容。通用 MCP/CLI 路径（`confirm-turn` + `submit_*`）目前 receipt 只证明"有人批过"，不绑定答案内容，AI 理论上可在盖章后提交另一套 decisions——这是已知缺口，二期应让 receipt 绑定答案哈希。
- **为什么自由文本打回而不是 AI 代改？** "其他"里的话只有人自己知道完整含义。让 AI 现场猜怎么改，等于把决定权又还给了模型。所以无法结构化的输入一律 `revise`：原话进审计，AI 带着原话重拆，再停下来重新问你。
- **为什么还做不到逐零件异步等待？** 一期先保证"整批等但绝不自批"。Step 6 任一 `research` 会让整个流程回到方案研究；要做到"P1 已拍板、P2 还在等人时 P1 相关工作继续"，需要把决策改成逐零件锁定，是下一步的事。
- **澄清阶段目前没有同等级门禁。** `whitebox_confirm_clarification` 可由 AI 直接调用；如果目标/约束也是"说不出口的要求"，这一步也应留下用户来源，二期补。
- **初评仍是 AI。** 代码只能保证结构和流程，不能保证 AI 拆得对、评得对；风险提示是正则启发式。Step 3 人审是唯一实质纠错点，所以它的可编辑性（改等级/删零件/打回）是整个设计的安全阀。

## 与 workflow-engine 的协同（可选）

未安装 workflow-engine 时本插件完全独立：`/whitebox` 命令与 `whitebox_*` 工具照常工作。

检测到宿主 `workflowBus` 服务（即装了 `workflow-engine` 润滑层）时，本插件额外注册 `planner` 槽位：`/wsr`、`/wsrh` 命令会经润滑层的确定性 pipeline 调用 `buildPlan`——插件下发一段"只规划到 DECIDED"的 kickoff（复用同一套 `whitebox_*` 工具链与人工门禁），随后轮询 `.whitebox/` 状态文件直到 DECIDED，再把已锁定零件映射成 pipeline 的 `plan.steps`（零件名/职责/输入输出/验收标准/已锁定方案）。`.whitebox/` 状态持久化，规划中断或进程重启后重跑 `/wsr` 会续上而不是重拆；`/sr` 不受白盒安装影响，仍走自己的检索→执行→审查→门禁链路。

在生态里，本仓库是负责"先规划、人拍板"的 `planner` 零件。同一条 `workflowBus` 上还可以挂载：[dsh-memory-domains](https://github.com/lmx494/dsh-memory-domains)（记忆检索）、[dsh-ai-review](https://github.com/lmx494/dsh-ai-review)（异源审查）、[dsh-ai-history](https://github.com/lmx494/ai-history)（分步实录）；它们都能单独使用，组合起来才形成完整流水线。

## DSH Plugin 收录

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

安装：

```bash
dsh plugin --profile web add whitebox-workflow
```
