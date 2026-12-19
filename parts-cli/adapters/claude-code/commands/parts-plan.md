---
description: 拆零件并评重要性（AI 起草，结构由代码校验）
allowed-tools: Bash(parts:*), Read, Write
---
按需求拆零件，然后评分。步骤：

1. 读 `.parts/state.json` 里的 requirement。
2. 拆成零件，写成 `parts.json`，每个零件必须有：
   id、title、goal、acceptance（至少一条）、reversible（cheap / interface / external）。
   reversible 的判断标准：改起来不心疼=cheap；影响接口或数据格式=interface；涉及外部审批、账号、第三方=external。
3. 执行 `parts decompose --file parts.json`。报错就按错误改，直到通过。
4. 给每个零件评 1-5 分并写理由（至少 6 个字），写成 `ratings.json`。
5. 执行 `parts rate --file ratings.json`。

规则：
- 不要替用户决定零件要不要保留，那是 gate 这一步的事。
- 展示 `parts status` 的输出，不要自己改写。
- 提示用户下一步是逐个 `parts-gate <id>`。
