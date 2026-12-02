## Context

阶段 0 到阶段 4 交付了两套操作面：

| 形态 | 客户端入口 | 宿主 | 现状 |
| --- | --- | --- | --- |
| 语义插件面板 | `packages/semantic-plugin/src/client.tsx` | `packages/semantic-plugin/src/host.ts` | 标准 DSH Web 原生侧栏里的一个面板，审阅详情只有内联样式，没有差异表与快照折叠块 |
| 全页工作台 | `packages/semantic-fullpage/src/client.tsx` | `packages/semantic-fullpage/host.mjs` 再导出插件的 `apply` | 自建外壳 + 资产目录 + 资产审批 + 指标提案 + 人工编辑 + 差异呈现 |

两套操作面共用同一批审阅组件（`packages/semantic-plugin/src/proposal-reviews.tsx`、`asset-diff.tsx`），但插件的客户端入口与全页的客户端入口互斥装配：`packages/semantic-fullpage/cordis.patch.yml` 以 `- id: ui-layout, disabled: true` 加 `insert` 替换插件 bundle，因此全页 profile 从不装载 `packages/semantic-plugin/src/client.tsx`。

产品决定：全页工作台是唯一操作面，插件面板不再维护。

本变更的规格改动落在 `semantic-workbench` 能力上。该能力现有六条要求里，四条描述面板形态：`从宿主进入语义工作台`、`在工作台人工审阅和查询创建提案`、`DSH 会话中的指标提案和工作台审阅`，以及刚由 `fix-plugin-panel-style-leak` 加入的 `面板内的审阅内容沿用工作台视觉样式`。

## Goals / Non-Goals

**Goals:**

- 删除面板客户端入口与只被它引用的组件，插件包不再产出客户端 bundle。
- 删除只服务面板的就绪状态接口。
- 让插件包降级为全页工作台的实现库，不再作为可独立安装的 bundle。
- 清理为面板新增的开发装配路径与回归。
- 修订两个未开始变更的工件，去掉对面板形态的规格与任务。

**Non-Goals:**

- 不改动全页工作台的组装、外壳、领域契约、数据格式、写入规则与五条审阅接口路径。
- 不重命名 `dsh-semantic-plugin` 包。退役后它不再是"插件"，但改名会牵动全页包的清单、`host.mjs`、构建脚本与工作区，属于独立的打包整理。
- 不实现 `align-workbench-theme-tokens` 的主题覆盖层，只修订它的工件。
- 不引入面板的替代形态（例如把审阅做成全页的一个页签）。

## Decisions

1. **删除面板客户端入口与只被它引用的组件**：`packages/semantic-plugin/src/client.tsx` 与 `packages/semantic-plugin/src/asset-editor.tsx`。

   `asset-editor.tsx` 只被 `client.tsx` 引用；全页有自己的一套资产编辑（`packages/semantic-fullpage/src/asset-directory.tsx` 与 `asset-form.tsx`），功能覆盖相同。

   备选：保留入口但不装配。排除——留下无人装配、无人验证的代码，与退役的目的相反。

2. **就绪状态接口一并退役**：`api/semantic-workbench.status` 与 `packages/semantic-plugin/src/status.ts`。

   该路由与模块的唯一消费者是面板的"语义服务已就绪"提示。全页工作台不读取状态。规格里"面板读取状态"的场景随面板要求一并删除后，接口失去规格依据。

   备选：保留就绪探针供部署侧使用。排除——当前没有任何调用方，且它是本项目内部接口，不对外承诺。

   受影响的核对点改用 `api/semantic-workbench.assets`：`tests/host.test.mjs` 的"路由随插件挂载释放"用例改用资产列表路由，`tests/dev.test.mjs` 的端口占用用例改用资产列表路由做未认证 401 与认证后 200 的核对。

3. **插件包降级为全页工作台的实现库**：删除 `packages/semantic-plugin/cordis.patch.yml` 与 `package.json` 的 `dsh.bundle.patch`、`exports["./client"]`、`dsh.client` 段，以及只服务客户端入口的 `dsh-client-ui-layout`、`dsh-client-ui-renderer`、`dsh-client-ui-sidebar`、`dsh-client-ui-slots` 四个 peerDependency。

   全页包的 `host.mjs` 继续 `export { apply, inject, name } from 'dsh-semantic-plugin'`，领域工具与五条审阅接口随之保留。插件包仍是审阅组件与共享样式表的实现拥有者。

   备选：保留独立安装能力，只给工具不给界面。排除——没有审阅界面的插件包对使用者没有意义；README 记录的部署路径本就只列 `dsh-semantic-fullpage`。

4. **共享视觉样式的要求改名并改写，而不是删除**：`面板内的审阅内容沿用工作台视觉样式` 改名为 `审阅内容沿用工作台共享视觉样式`。

   面板退役后仍然成立的部分是"审阅内容沿用共享视觉样式"，且 `align-workbench-theme-tokens` 引入的 `workbench-visual-language` 能力描述的是 token 契约，与这条要求互补而非重复。改名用 RENAMED、改写用 MODIFIED，两步都由归档时的增量应用按 `RENAMED → REMOVED → MODIFIED → ADDED` 的顺序执行。

5. **两条面板形态的审阅要求直接删除，而不是改写**：`在工作台人工审阅和查询创建提案` 与 `DSH 会话中的指标提案和工作台审阅`。

   它们的覆盖范围已由 `fullpage-asset-workflow` 能力的 `审批和历史展示资产变更` 承担：该要求已包含资产创建与更新的列出、候选、理由、证据、会话来源、前后差异、批准与拒绝、待结算续做，以及"验证现有创建及指标入口"场景。

6. **清理开发装配路径**：`scripts/dev.mjs` 的 `semantic-workbench-panel` profile、`tests/support/dev-host.mjs` 的 `options.profile` 参数，以及 `tests/workbench-styles.browser.mjs` 里以面板为对象的第一项回归。

   `options.profile` 只被面板那条回归使用，随之删除。`fix-plugin-panel-style-leak` 归档的验收记录保留当时的实测结论，不因本次退役改写。

7. **修订两个未开始变更的工件**：`align-workbench-theme-tokens` 的主题覆盖层只由全页客户端入口注册，删除给插件包补主题依赖的任务；`port-review-interaction-patterns` 的 `semantic-workbench` 增量删除面板内的差异呈现与批准门控场景。

   理由：这两个变更的工件写在退役决定之前，若不修订，它们会按一个即将不存在的形态实现。修订只动工件，不动这两项变更的范围（主题 token 契约与审阅交互仍然要做）。

## Risks / Trade-offs

- **[全页未覆盖面板的某项审阅能力]** → 逐条比对被删要求与 `fullpage-asset-workflow` 的现有要求与场景；创建、更新、指标的批准与拒绝、待结算续做、证据与会话来源均有对应。浏览器回归继续覆盖全页的资产审批与指标提案路径。
- **[删除状态路由影响既有核对]** → `tests/host.test.mjs` 与 `tests/dev.test.mjs` 改用资产列表路由，保留未认证 401、认证后 200 与路由随插件挂载释放的断言。
- **[插件包不再是 bundle 后仍被当作 bundle 装配]** → 全页 profile 的 `dsh.profile.bundles` 只列 `dsh-semantic-fullpage`；插件包的 `dsh.bundle.patch` 与 `cordis.patch.yml` 一并删除，装配期不会再出现 `semantic-workbench` 指向插件包的条目。
- **[共享样式表的注入方只剩全页，幂等标记变成冗余]** → 保留 `style.ts` 的标记与幂等检查：全页客户端入口理论上仍可能被重复挂载，且后续变更可能再引入第二个入口，删除该保护会失去一层廉价保险。
- **[两个未开始变更的工件被改写可能丢失原始意图]** → 只删除面板相关的表述，主题 token 契约、差异呈现、定位反馈、兄弟冲突与批准门控的范围与任务保持不变；修订后重新运行各自的严格校验。

## Migration Plan

1. 先修订两个未开始变更的工件并重新校验，确认后续变更不再引用面板。
2. 删除面板客户端入口、只被它引用的组件与就绪状态接口，调整插件包清单。
3. 清理开发装配路径与面板回归，改写受影响的既有核对。
4. 同步 `semantic-workbench` 主规格并归档本变更。

回滚只需恢复被删文件与清单条目，无数据迁移、无领域契约改动、审阅接口路径不变。
