## MODIFIED Requirements

### Requirement: 数据探查与字段建模默认技能
工作台 SHALL 默认提供 source-profiling 和 field-modeling，沿用原生发现和按需读取，指导助手只读核对数据库、真实结构、粒度、分布和已发布知识。新增默认 SHALL 保留同 ID 实例覆盖、禁用、删除以及既有调用名。

#### Scenario: 只问 orders 粒度和复用
- **WHEN** 用户询问 orders 的粒度和哪些字段可以复用
- **THEN** 指引要求核对同名来源与资产，区分约束、全量观察和截断样本，用定义和绑定证据逐列判断，不提交提案

#### Scenario: 跨表同名误匹配
- **WHEN** shipments.status 只命中 orders.status 的支付状态绑定
- **THEN** 即使 exact 且目录校验通过，仍区分发货与支付，不直接复用

#### Scenario: 默认技能与自定义冲突
- **WHEN** 升级时已有同 ID 文件或 maintenance 已占用 semantic-maintenance
- **THEN** 自定义内容与调用名保留，新增默认不抢占调用名，启动不写实例文件

#### Scenario: 数字编码与封闭取值
- **WHEN** 字段有明确的封闭码表，或只有少量取值样本，工具回执提示编码类型错误
- **THEN** 指引要求依据码表或约束判断值域，按原文传字符串并保留前导零。错误未解决时停止该项并说明原因，不为绕过校验更改语义类型
