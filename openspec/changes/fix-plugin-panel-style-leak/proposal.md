## Why

语义插件面板复用 `sw-diff` 与 `sw-snapshots` 两个视觉类，但它们只定义在全页 bundle 的样式表里。插件单独装入标准 DSH Web 时没有任何样式来源，阶段 3 交付的审阅路径里差异表退化成无边框、无表头底色的裸表格，快照折叠块同样失去边框和内边距。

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
