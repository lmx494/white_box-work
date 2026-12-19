---
name: whitebox
description: "Code-enforced engineering decision workflow: clarify requirements -> decompose parts -> AI initial importance -> human review -> triage -> GitHub search (stars>=100, 6m active, non-archived) -> 6-field comparison -> human final decision -> verified implementation."
userInvocable: true
---

# Whitebox 强约束工程决策工作流

当用户通过 `/whitebox` 触发本工作流时，你**必须**严格调用下文列出的 `whitebox_*` 工具推进状态机（DSH 原生工具，直接按 `whitebox_init` 等名字调用）。`workspaceRoot` 可省略——默认取会话工作区，`.whitebox/` 状态落在该目录；仅当需要指定其他目录时才显式传绝对路径。写业务代码与修改 `.whitebox/` 的路径会被 DSH 插件在 `tools/pre-execute` 阶段物理拦截，直到全部人工裁决锁定。

## 必须遵守的铁律

1. **先澄清再动手**：调用 `whitebox_init` 检查/建立会话，向用户澄清目标、边界、非目标后，调用 `whitebox_confirm_clarification`。
2. **Step 1 拆零件（代码强制）**：调用 `whitebox_submit_parts` 提交带边界、输入输出与验收标准的零件清单（禁止 `TBD`/`待定`/`略` 等占位词，禁止偷懒把整个需求合并为 1 个大零件；若某模块不允许用正则糊弄，必须设 `forbidRegexFallback: true` 并填 `targetPaths`）。**给人看的字段必须用自然语言（中文）**：`name` 是用户看到的零件名（如"读取并校验输入帧"），`responsibility`/`nonResponsibility`/`acceptanceCriteria`/`inputs`/`outputs` 写清楚做什么、不做什么、怎么才算合格；`partId` 只是程序用的短标识（`p1`、`frame_reader` 这类），不要把它当名字展示给用户。
3. **Step 2 初评重要性（代码强制）**：调用 `whitebox_submit_importance` 为每个零件给出 `HIGH`/`LOW` 与具体理由。
4. **Step 3 人终审（硬停顿）**：调用完 Step 2、流程进入 `WAITING_HUMAN_REVIEW` 后，**调用官方 `ask_user_question` 工具**（`questions` 传一项占位问题即可，如 `[{"id":"wb_gate","question":"请确认"}]`）——插件会在 `tools/pre-execute` 把问题替换为标准审批卡（每个零件一个 HIGH/LOW 选项 + "其他"自由文本框），用户作答后插件在 `tools/post-execute` 自动校验并提交，你**不需要**展示提示卡，也**不要**调用 `whitebox_submit_human_review`。若 `ask_user_question` 工具不可用，退回命令路径：展示 `reviewPrompt` 并请用户用 `/wb-approve` 回复（`ok` / `P1=HIGH P2=up drop=P3` / `P1=custom:备注` / `revise=要改什么`）。
5. **Step 4 分流留痕**：调用 `whitebox_triage_parts` 锁定低重要性零件并生成高重要性队列。
6. **Step 5 GitHub 工具化搜索 + 6 字段方案卡片**：
   - 对队列中的每个高重要性零件，先由你生成多组中英文检索词调用 `whitebox_github_search`（工具会自动删掉 `stars < 100`、超 6 个月未提交或已归档的仓库，并拉取 README 与依赖清单）。
   - 若达标 GitHub 方案 **少于 3 个**（工具返回 `allowAiSupplement: true`），你可以自己提出新方案补充；每个自提方案必须填写落地验证方式。
   - 为每个候选方案调用 `whitebox_submit_candidate_options`，**严格按以下 6 字段填写**：
     - `这是什么`（本质 + 通俗类比）
     - `用起来是什么样`（使用后的真实实现状况与磨合代价）
     - `好处`
     - `代价`
     - `你要付出`
     - `不适合`
7. **Step 6 方案对比与用户拍板（硬停顿）**：调用 `whitebox_request_human_decision` 进入 `WAITING_HUMAN_DECISION` 后，**同样调用 `ask_user_question` 工具**（占位问题即可）——插件替换为拍板卡（每个高重要性零件列出候选方案单选 + "自定义方案"/"补充研究"选项，说明写在 Other 栏）并自动提交，你**不需要**展示 `decisionPrompt`，也**不要**调用 `whitebox_submit_human_decisions`。工具不可用时退回：展示 `decisionPrompt` 并请用户用 `/wb-approve P1=A` / `P1=custom:...` / `P1=research:...` 拍板。
8. **Step 10 实施与防降级验收**：调用 `whitebox_start_implementation` 后再写代码；写完必须调用 `whitebox_verify` 跑通 `ArchUnitTS` 与依赖/反正则校验才能宣布完成。
