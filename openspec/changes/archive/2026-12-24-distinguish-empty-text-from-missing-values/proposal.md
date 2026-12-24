## Why

同一个存储值可能对应多种业务状态。把值的外观直接写成业务结论会误导筛选与比率计算。已有依据的空字符串条件又会在指标校验时被当作漏填。

## What Changes

- 维护与复核时按证据区分存储事实、状态解释与统计范围，查找有业务依据的等价筛选。
- 允许显式空文本参与标量比较和列表匹配，编辑时区分未填与有意选择空字符串。

## Capabilities

### Modified Capabilities

- `managed-assistant-skills` 核实特殊取值的业务含义。
- `knowledge-contract-validation` 区分空文本、空白与缺值。
- `knowledge-object-workflows` 显式录入和回显空文本。

## Impact

影响默认技能、指标领域校验和工作台。无需迁移已有有效文档，不改变数据源适配器、权限或审批。
