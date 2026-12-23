## ADDED Requirements

### Requirement: 候选参数错误可直接定位

只读工具 SHALL 说明单项、独立批次与联合包的互斥参数。独立预检声明条目 key、kind 和 operation。常见形态错误给出参数路径、原因和可执行提示，不推断操作、原值或业务内容。

#### Scenario: 单项和批量漏操作

- **WHEN** 单项或 entries 内某项给出了 kind=metric 和 metric 但未给 operation
- **THEN** 回执在 /operation 指明缺少操作，说明 create 与 update 的选择。批内返回原 key，其他项独立预检。失败项无引用，纠正后按完整规则重新检查

#### Scenario: 形态混用

- **WHEN** entries 顶层夹带单项参数，或条目夹带提交参数、更新误传创建正文、缺目标或补丁
- **THEN** 顶层混用拒绝整次请求并列出多余参数与正确顶层形态。条目错误指出该项的参数位置与对应操作所需输入，不把错误条目作为成功候选

#### Scenario: 定向列修改的原值不符

- **WHEN** 定向补丁遗漏 before、把缺省原值写成字符串 null 或实际原值已变
- **THEN** 定位具体修改项，提示核对当前列和属性，缺省值用 JSON null。冲突不产生引用，不自动改写补丁
