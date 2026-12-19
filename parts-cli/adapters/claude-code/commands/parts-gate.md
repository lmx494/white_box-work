---
description: 请人确认某个零件（打开确认门）
allowed-tools: Bash(parts:*)
---
对零件 `$ARGUMENTS` 打开确认门：

执行：`parts gate --part $ARGUMENTS`

把输出的确认卡片原样展示给用户。确认码必须由用户自己使用，你不得代跑 `--confirm` 命令。
用户完成确认后，用 `parts status` 查看最新状态并原样展示。
