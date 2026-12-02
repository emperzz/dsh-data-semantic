## 1. 共享样式归属

- [ ] 1.1 在 `packages/semantic-plugin/src/workbench.css` 建立共享工作台视觉样式，把 `sw-diff`、`sw-snapshots` 及其后代规则从全页样式表迁入
- [ ] 1.2 把 `sw-split`、`sw-index`、`sw-sheet`、`sw-row`、`sw-metadata`、`sw-description`、`sw-tags`、`sw-column-table`、`sw-history`、`sw-history-entry`、`sw-field`、`sw-form`、`sw-form-fields`、`sw-form-section`、`sw-fields`、`sw-entries`、`sw-entry`、`sw-entry-heading`、`sw-actions`、`sw-remove`、`sw-error`、`sw-page-title`、`sw-record-title`、`sw-id` 及其后代规则一并迁入共享样式表，连同 `--sw-bg`、`--sw-surface`、`--sw-border`、`--sw-text`、`--sw-muted`、`--sw-accent`、`--sw-selected`、`--sw-risk` 变量定义
- [ ] 1.3 把全页样式表重命名为 `packages/semantic-fullpage/src/shell.css`，只保留 `sw-frame`、`sw-sidebar`、`sw-nav`、`sw-native-sidebar`、`sw-top`、`sw-content`、`sw-main`、`sw-panes`、`sw-pane`、`sw-native-panel`、`sw-chat`、`sw-rightbar`、`sw-bottom`、`sw-overlay`、`sw-page`、`sw-metric` 及 `--sw-sidebar`、`--sw-rightbar` 两个由布局计算的内联变量
- [ ] 1.4 逐条比对拆分前后两份样式表的规则集合，确认每个类只在一处定义且无遗漏

## 2. 插件客户端样式注入

- [ ] 2.1 为 `packages/semantic-plugin/build.mjs` 的客户端构建加入 `loader: { '.css': 'text' }`
- [ ] 2.2 新增 `packages/semantic-plugin/src/css.d.ts`，声明 `*.css` 导出字符串
- [ ] 2.3 在 `packages/semantic-plugin/src/client.tsx` 注入共享样式，样式节点带 `data-semantic-workbench-style` 标识并在已存在时跳过
- [ ] 2.4 在 `packages/semantic-fullpage/src/client.tsx` 引入共享样式表与 `shell.css`，共享样式沿用同一标识去重，并删除原 `workbench.css` 导入
- [ ] 2.5 构建后核对 `packages/semantic-plugin/lib/client.js` 与 `packages/semantic-fullpage/lib/client.js` 都包含共享样式文本

## 3. 验证

- [ ] 3.1 在标准 DSH Web 装配语义插件 bundle，打开工作台面板，核对资产前后差异表格与快照折叠块带样式
- [ ] 3.2 在全页 profile 打开资产目录、资产审批和指标提案，核对共享类样式与拆分前一致
- [ ] 3.3 在同一页面同时装配两个客户端入口，核对共享样式节点只有一个
- [ ] 3.4 运行 `npm run typecheck`、`npm run build`、`npm test`
