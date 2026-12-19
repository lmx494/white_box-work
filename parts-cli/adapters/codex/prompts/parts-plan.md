# parts-plan

按 `.parts/state.json` 里的需求拆零件并评分：

1. 拆成零件写入 `parts.json`：每个零件要有 id、title、goal、acceptance（至少一条）、reversible（cheap/interface/external）。
2. 执行 `parts decompose --file parts.json`，报错就改到通过。
3. 每个零件写 1-5 分和至少 6 字理由，写入 `ratings.json`。
4. 执行 `parts rate --file ratings.json`。
5. 展示 `parts status` 输出，原样展示，不要总结。

不要替用户决定零件去留；那是 parts-gate 的事。
