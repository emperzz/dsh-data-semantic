
## Why

全页工作台的颜色和字体部分写死。明暗切换后，选中、变更前后、待审和校验失败的视觉含义不够清楚。

## What Changes

- 统一工作台内容和外壳自有元素的主题、字号、边框和焦点反馈。
- 差异、结果状态和列表选中使用各自的语义 token。
- 在同一页面核对 DSH 会话、侧栏、设置和语义工作区的明暗呈现。

## Capabilities

### New Capabilities

- `workbench-visual-language` 规定工作台的主题跟随和差异、状态呈现。

### Modified Capabilities

无。

## Impact

全页客户端、共享工作台样式和锁版 DSH 浏览器回归。
