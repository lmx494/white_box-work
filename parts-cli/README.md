# dsh-parts

需求拆零件、AI 评重要性、人拍板、方案对比的插件。核心是一个宿主无关的状态机，外面包三种壳：DSH、Claude Code、Codex，另提供 MCP 服务。

## 它解决什么

AI 写代码时常见两种失败：自己猜需求，以及把"看起来可行"当成"已经完成"。这个插件不试图让 AI 更聪明，而是把流程拆成可检查的步骤，并把最终决定权固定在人的手里：

1. **拆零件**（AI 做，代码校验结构）
2. **评重要性**（AI 做，必须写理由）
3. **人终审**（两步确认：打开门拿码 → 凭码记录决定）
4. **按可逆性分流**：改了不心疼的直接定；影响接口的看方案；涉及外部约束的人定
5. **方案对比**（AI 给事实，不排序、不推荐）
6. **人拍板**（记录选择和一句理由）

## 安装

### 命令行

```bash
cd parts-cli
npm link        # 之后全局可用 parts 命令
# 或直接 node src/cli.js <命令>
```

### DSH

把 `adapters/dsh` 链接进 `~/.dsh/local-plugins/dsh-parts`，并在 profile 的 `package.json` 里加：

```json
"dsh-parts": "link:C:/path/to/parts-cli/adapters/dsh"
```

再把 `dsh-parts` 加进 `dsh.profile.bundles`。重启 DSH 后会注册 9 个 `parts_*` 工具。

### Claude Code

把 `adapters/claude-code/commands/*.md` 复制到项目的 `.claude/commands/`，即可使用 `/parts-init`、`/parts-plan`、`/parts-gate`、`/parts-options`、`/parts-decide`、`/parts-status`。

### Codex

把 `adapters/codex/prompts/*.md` 复制到 `~/.codex/prompts/`。

### MCP（通用）

```json
{
  "mcpServers": {
    "parts": { "command": "node", "args": ["C:/path/to/parts-cli/src/mcp.js"] }
  }
}
```

DSH、Claude Code、Codex 都支持 MCP，一套服务三处可用。

## 用法

```bash
parts init "给设备加一个串口数据上报功能"
# 让 AI 拆零件，写成 parts.json
parts decompose --file parts.json
# 让 AI 评分，写成 ratings.json
parts rate --file ratings.json
# 逐个人工确认
parts gate --part p1
# 打印确认码后，由人执行：
parts gate --part p1 --confirm A1B2 --decision accept
# 需要看方案的零件
parts options --part p2 --file options.json
parts decide --part p2 --option "SQLite" --reason "已有依赖，团队熟悉"
parts status
parts report
```

## 结构校验规则

**零件**：id、title、goal、acceptance（至少一条）、reversible（cheap / interface / external），依赖必须存在且 id 不重复。

**评分**：每个零件 1-5 分，理由至少 6 个字，漏一个整批拒绝。

**确认门**：先 `gate --part` 拿确认码，再凭码关闭。确认码只能由本次操作提供，AI 拿到卡片也拿不到"人已经同意"这件事。

**方案卡片**：2-4 个；每个必须有 name、analogy、behavior、pros、cons、pays、not_suitable、source；来自 GitHub 的必须带 stars、last_commit、license。**不排序、不推荐、不评分**。

**拍板**：必须先通过人工确认；属于"看方案"的零件必须先有方案；理由至少 6 个字。

## 目录

```
src/core.js      状态与校验（纯函数）
src/state.js     .parts/state.json 读写（原子写）
src/render.js    零件表、方案卡片、确认门、报告
src/tools.js     9 个工具的定义（MCP 与各宿主共用）
src/cli.js       命令行
src/mcp.js       MCP 服务（stdio JSON-RPC）
adapters/dsh     DSH 插件壳
adapters/claude-code  Claude Code 斜杠命令
adapters/codex   Codex 提示
```

## 测试

```bash
node test/run.mjs
```

## 边界

- 代码能强制"没有确认记录就不能往下走"，但无法阻止 AI 自己写一个确认记录。所以确认码设计成两步：打开门时生成，关闭时校验。人自己执行关闭命令时，这条链才成立。
- 方案"好不好"仍然由人判断。插件只保证每张卡片字段齐全、缺点必填、来源可辨。
