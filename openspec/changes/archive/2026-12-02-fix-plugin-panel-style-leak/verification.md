# 修复插件面板样式泄漏 · 验收记录

2026-12-02，在 Windows 11、Node.js `24.13.1`、npm `11.8.0` 和本机 Google Chrome（`SEMANTIC_BROWSER_CHANNEL=chrome`）上验证。所有宿主使用新建的专用 DSH_HOME，浏览器测试按首次启动流程继续而不配置模型凭据。

## 实际命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过。工作区单一 TypeScript 程序内只保留一处 `declare module '*.css'` |
| `npm run build` | 通过。`dsh-semantic-plugin` 与 `dsh-semantic-fullpage` 两个客户端产物均重建 |
| `npm test` | 74 项通过，0 项失败。其中 2 项为新增的样式注入幂等单元测试 |
| `npm run test:browser` | 6 项通过，0 项失败。其中 2 项为本次新增的样式回归 |
| `node scripts/compare-stylesheets.mjs <拆分前样式表>` | 通过。42 个类各只在一处定义，原样式表的每条声明都随拆分保留 |
| `openspec validate fix-plugin-panel-style-leak --strict` | 通过 |

## 样式拆分核对

拆分前 `packages/semantic-fullpage/src/workbench.css` 共 81 条规则、42 个类。拆分后：

- 共享样式表 `packages/semantic-plugin/src/workbench.css` 53 条规则、26 个类
- 外壳样式表 `packages/semantic-fullpage/src/shell.css` 30 条规则、16 个类

26 个共享类与 16 个外壳类与设计文档第 2 条列举的清单逐项一致。`scripts/compare-stylesheets.mjs` 在给定拆分前样式表时逐条核对：每个类只在一处定义，原样式表每条声明都能在新样式表中按同类名找到相同属性与取值。

两处写法变化是有意的：

- 八个 `--sw-*` 变量原定义在 `.sw-frame` 上，只在全页外壳内生效。插件面板不在任何 `.sw-frame` 内，变量改挂到 `body`，与 DSH 自身主题变量 `--dsw-alias-*` 所在元素一致。`--sw-selected` 等派生值在明暗两种模式下与拆分前逐项相同。
- 深色覆盖的选择器由 `:root body[data-ds-dark-theme] .sw-frame` 改为 `body[data-ds-dark-theme]`，作用元素与原选择器等价。

构建产物核对：`packages/semantic-plugin/lib/client.js` 与 `packages/semantic-fullpage/lib/client.js` 各包含一份共享样式文本，`.sw-diff td:last-child`、`.sw-snapshots summary`、`body[data-ds-dark-theme]` 在两个产物中各出现一次；外壳规则只出现在全页产物中。

## 面板场景（任务 3.1）

`scripts/dev.mjs` 新增 `--profile` 选项，`semantic-workbench-panel` 在标准 DSH Web 装配 `dsh-semantic-plugin`，`ui-layout` 保持启用。浏览器回归 `tests/workbench-styles.browser.mjs` 的第一项核对：

- 面板内存在且只存在一个 `style[data-semantic-workbench-style]` 节点，其文本与 `packages/semantic-plugin/src/workbench.css` 逐字一致
- 面板内没有 `style[data-semantic-workbench-shell-style]` 节点，共享样式不依赖全页 bundle 注入
- 面板上下文内 `--sw-border` 解析出取值；共享类解析出表头底色、行分隔线（`border-bottom: 1px`）、快照块边框（`1px`）与内边距（`8px`）

面板当前不渲染资产前后差异表与快照折叠块：`ProposalReviews` 未向 `ProposalDetails` 传 `showAssetDiff`，这两个类只在全页资产审批里出现。面板内呈现差异与定位能力由 `port-review-interaction-patterns` 变更交付，其规格已写明"面板内的差异呈现 SHALL 与全页工作台使用同一套叶子级差异与定位能力"。因此本次面板回归用探针元素在同一面板上下文内核对共享样式的解析结果，未修改面板的渲染内容。

## 全页场景（任务 3.2）

浏览器回归的第二项在全页 profile 提交一条资产更新提案后核对：

- 资产前后差异表格的 `thead` 背景与 `--sw-surface` 解析值一致，单元格 `border-bottom` 为 `1px`
- 完整快照折叠块 `details.sw-snapshots` 边框为 `1px`，内边距为 `8px`
- 明暗两种模式各核对一次：浅色下 `--sw-accent` 为 `#176960`，深色下为 `#73cdbf`，两种模式下差异表与快照块的呈现规则一致
- 文档中有一个共享样式节点与一个外壳样式节点，共享节点文本与样式表源文件逐字一致

## 同时装配场景（任务 3.3）

当前框架无法把两个客户端入口装配到同一页面，实测证据：把 `dsh-semantic-plugin` 与 `dsh-semantic-fullpage` 同时写进一个 profile 的 `dsh.profile.bundles`，全页 bundle 的 `cordis.patch.yml` 会禁用 `ui-layout`，标准 Web 的客户端 bundle 随即停在 `waiting for service: layout`，页面报 `web boot: 2 required entries did not activate`；在 profile 用户层把 `ui-layout` 改回启用，两个语义 bundle 的客户端半体都不会被装配。

因此该场景按可达成的方式核对：

- 单元测试 `tests/style-injection.test.mjs` 用最小 DOM 桩覆盖生产代码 `injectStyle`：同一标识连续注入两次只产生一个节点，第二个调用不改动既有节点也不移除它，只有注入方能移除自己创建的节点
- 两个客户端入口都经由 `injectWorkbenchStyles` 写入同一标识的节点（`packages/semantic-plugin/src/workbench-styles.ts`），构建产物中该标识在两个客户端产物里各出现一次
- 浏览器回归分别核对两个入口各自只注入一个节点，且节点文本与同一份样式表源文件逐字一致，即"内容与单独装配时一致"

## 仍待验证

- 面板内真实渲染资产前后差异与快照折叠块后的呈现效果，随 `port-review-interaction-patterns` 变更一并验证
- 拆分后的样式表改动与后续 `align-workbench-theme-tokens`、`align-fullpage-shell-visuals` 变更的叠加效果
- 本次浏览器回归只在 Google Chrome 上执行，未覆盖其他浏览器引擎
