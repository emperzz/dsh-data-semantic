## ADDED Requirements

### Requirement: 证据来源按信息渠道分类

变更记录的 `evidence[].source` SHALL 仅接受 `ddl`、`documentation`、`user`、`query_log`、`agent_inference` 和 `other`。工具声明中的来源枚举 SHALL 与公共契约一致。

#### Scenario: 用户提供信息

- **WHEN** 助手在变更中以 user 记录会话中的用户说明
- **THEN** 校验接受该来源，不要求负责人身份。提案受理和审批后保留原始证据及来源会话

#### Scenario: 旧来源失效

- **WHEN** 证据来源填入 data_owner、ticket 或未定义的值
- **THEN** 校验定位到证据来源，拒绝受理该项。检查已有目录时不改写原件

### Requirement: 领域卡不接收负责人属性

领域卡契约与可修改属性清单 SHALL 排除 `owner`。

#### Scenario: 拒绝已移除的领域卡属性

- **WHEN** 完整领域卡包含 owner，或更新提案对 owner 赋值或置空
- **THEN** 现行契约或领域校验拒绝该字段，保留其他领域卡内容和既有记录
