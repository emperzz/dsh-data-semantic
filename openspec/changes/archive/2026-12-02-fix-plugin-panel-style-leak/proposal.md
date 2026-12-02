## Why

工作台的内容视觉类（`sw-diff`、`sw-snapshots` 等）由插件包实现的审阅组件使用，却只定义在全页 bundle 的样式表里。组件与样式分属两个包：插件包后续新增共享组件时无处取得样式，改动全页样式表又牵动插件包。

面板在标准 DSH Web 中没有任何工作台样式来源。面板内呈现资产前后差异与完整快照折叠块的能力由 `port-review-interaction-patterns` 变更交付，那一项需要一份不依赖全页 bundle 的样式来源。

## What Changes

- 把跨 bundle 复用的工作台视觉类移到插件包拥有的共享样式表，全页与插件两个客户端入口各自注入同一份来源。
- 插件客户端构建支持样式表打包，不再依赖全页 bundle 注入。
- 全页样式表只保留外壳与布局专属类。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench`: 插件面板内的资产前后差异与完整快照 SHALL 沿用工作台共享视觉样式，且不依赖全页 bundle 注入。

## Impact

涉及插件客户端构建脚本、插件与全页两个客户端入口、两份样式表及受影响的审阅组件。不改动领域契约、数据格式、写入规则与已有接口路径。
