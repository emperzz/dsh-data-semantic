## Why

阶段 0 到阶段 4 交付了两套操作面：语义插件面板（`packages/semantic-plugin/src/client.tsx`，装进标准 DSH Web 后从原生侧栏打开）和全页工作台（`packages/semantic-fullpage`）。全页工作台已覆盖资产目录、资产审批、指标提案、人工编辑与差异呈现，面板只剩一套更弱的呈现：它的审阅详情没有差异表与快照折叠块，没有分区目录，没有定位反馈，样式全是内联。两条操作面共用同一批审阅组件，行为却分叉。

未来的知识工作台唯一操作页面是全页工作台并在其基础上优化，面板不再维护。

## What Changes

- **BREAKING** 退役语义插件面板客户端入口：删除 `packages/semantic-plugin/src/client.tsx` 与只被它引用的 `asset-editor.tsx`，插件包不再产出客户端 bundle。
- **BREAKING** 移除只服务面板的就绪状态接口 `api/semantic-workbench.status` 及其 `status.ts`。
- 插件包 `dsh-semantic-plugin` 降级为全页工作台的实现库：删除 `cordis.patch.yml` 与 `dsh.bundle.patch`，不再作为可独立安装的 bundle；保留宿主入口、工具、审阅组件与共享样式表。
- 删除为面板新增的开发装配路径：`scripts/dev.mjs` 的 `semantic-workbench-panel` profile、`tests/support/dev-host.mjs` 的 profile 参数与面板那条浏览器回归。
- 修订 `align-workbench-theme-tokens` 与 `port-review-interaction-patterns` 两个未开始变更的工件，去掉对面板形态的规格与任务。
- `semantic-workbench` 能力删除三条描述面板形态的要求，并把共享视觉样式的要求改写为面向全页工作台。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench`: 删除"从宿主进入语义工作台""在工作台人工审阅和查询创建提案""DSH 会话中的指标提案和工作台审阅"三条面板形态要求；把"面板内的审阅内容沿用工作台视觉样式"改写为全页工作台沿用共享视觉样式。

## Impact

涉及语义插件包的客户端入口、宿主状态路由与包清单，涉及开发启动脚本与浏览器回归，涉及 `openspec/specs/semantic-workbench/spec.md` 的要求集合，以及两个未开始变更的工件。全页工作台的组装、领域契约、数据格式、写入规则与五条审阅接口路径不变。
