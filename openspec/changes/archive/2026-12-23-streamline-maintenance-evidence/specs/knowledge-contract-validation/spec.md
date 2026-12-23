## ADDED Requirements

### Requirement: 查询证据采用统一的短引用格式

query_log 的 query_ref SHALL 使用 q_ 后接 12 位十进制数字的字符串，保留前导零。candidate_ref 仍仅代表成功预检。

#### Scenario: 格式不符

- **WHEN** 候选或变更证据使用长十六进制引用、数字值或预检引用
- **THEN** 明确拒绝，不能以旧格式读取、自动转换或忽略该条证据
