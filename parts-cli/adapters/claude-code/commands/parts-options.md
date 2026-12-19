---
description: 为某个零件写方案对比卡片
allowed-tools: Bash(parts:*), Read, Write
---
为零件 `$ARGUMENTS` 准备 2-4 个方案，写成 `options.json`：

每个方案必须有：name、analogy、behavior、pros、cons、pays、not_suitable、source（github 或 ai）。
来自 GitHub 的方案还要有 facts：stars、last_commit、license。

写法要求：
- behavior 要说清"给什么、还什么、什么时候不灵"。
- 必须写缺点，至少一条。
- 不排序、不推荐、不评分；顺序随机。
- 技术名词只出现在 name 里，正文用生活化语言。

执行：`parts options --part $ARGUMENTS --file options.json`

展示生成的卡片，然后提示用户自己选，再用 `parts decide` 记录。
