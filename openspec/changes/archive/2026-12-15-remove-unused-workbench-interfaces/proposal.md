## Why

页面与助手已经直接使用模型清单、统一变更列表和经过核验的 BIRD 总览。为测试另维护展示结构、报告拼装与通用写入口，会让生产规则分叉，增加每次新增工作流的维护和验证成本。

## What Changes

- **BREAKING** 覆盖检查只返回路径统计和差集，去掉派生展示字段。模型覆盖与校验提示共用本地引用解析。
- **BREAKING** 删除重复历史查询及无业务调用的分类列表和编辑读取。五类提案的 GET 只按 ID 返回详情。
- **BREAKING** 退掉 BIRD 的 `view=result` 和 `view=compare`，由总览与已有页面计算提供成绩和对照。
- **BREAKING** 去掉通用创建与替换，收起仓储内部发布方法。样例准备与正式写入分开，写入测试走受审计的工作流。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `knowledge-contract-validation` 核对清单路径和定位诊断。
- `knowledge-storage` 通过专用工作流发布与回查历史。
- `knowledge-object-workflows` 恢复人工编辑并保护审计。
- `metric-proposal-review` 保留指标提案的输入与决定约束。
- `review-comparison` 统一提案列表与详情请求。
- `bird-web-evaluation` 采用受检总览及现有策略对照。

## Impact

影响工作区核心包、宿主查询、测试与契约使用示例。未登记的外部调用者可能需要调整。无持久化格式、依赖、授权范围、Dashboard 或轮询变化。
