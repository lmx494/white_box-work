---
description: 记录人选的方案与理由
allowed-tools: Bash(parts:*)
---
记录用户对零件 `$ARGUMENTS` 的选择。

先问用户两件事（不要替他答）：
1. 选哪个方案？
2. 为什么？（至少 6 个字，一句话即可）

然后执行：
`parts decide --part $ARGUMENTS --option "<方案名>" --reason "<理由>" --by human`

把输出原样展示。
