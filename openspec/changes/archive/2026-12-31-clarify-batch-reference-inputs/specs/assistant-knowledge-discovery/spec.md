## MODIFIED Requirements

### Requirement: 互斥的引用声明

工具 SHALL 明示最小引用参数。独立批次声明分开读取补丁、成功候选和显式输入，保留逐项校验。精简补丁重复声明后，锁版宿主发送的每个工具的参数 Schema SHALL 独立表达约束。

#### Scenario: 预检混入目标
- **WHEN** read_ref 同时带 kind、operation、目标、原值或其他输入
- **THEN** 提示多余键和只需的新补丁。独立预检保留其他合法项的成功引用。原值冲突指引重读并按真实 JSON 类型重算

#### Scenario: 预检与提交参数声明
- **WHEN** 模型查看独立批量预检与提交
- **THEN** 保留 key、rationale、引用、显式类型与操作各自的必填规则，保留别名、编码、指标补丁与列属性类型和移除语义。读取更新只能选一种补丁，正式批次另允许 read_ref 与 operation=delete 配对且不带补丁，列补丁不得带原值，预检不接受成功候选。混传不影响合法邻项的逐项处理

#### Scenario: 预检必填键与提交默认键

- **WHEN** 助手按模型实际收到的参数声明预检和提交独立条目
- **THEN** 批量预检每项要求唯一 key，不传理由与证据。正式批次要求 batch_key，显式无引用条目仍须 key。默认提交 read_ref 加一份新补丁或成功的 candidate_ref，逐项附 rationale 和适用 evidence。引用项默认省略 key，以引用为稳定键，显式沿用批量预检键时必须与原项一致
- **AND** 只有删除用完整 read_ref、operation=delete、理由和非空证据，不带补丁。重复键、原键错配、混传、越权、过期基线和异参重放仍按原规则处理
