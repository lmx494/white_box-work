# parts-options

为零件 $ARGUMENTS 写 2-4 个方案，写入 `options.json`。

每个方案：name、analogy、behavior、pros、cons、pays、not_suitable、source。
来自 GitHub 的还要有 facts：stars、last_commit、license。

要求：必须写缺点；不排序、不推荐、不评分；技术名词只出现在 name 里。
然后执行 `parts options --part $ARGUMENTS --file options.json`，原样展示卡片。
