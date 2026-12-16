## ADDED Requirements

### Requirement: 联合预检可以使用包内临时标识

validate_knowledge_candidate 的联合包 SHALL 允许用 @ 开头的局部标识定义和引用包内新字段和新指标。@ 后为 1 至 64 个 Unicode 字母、数字、下划线、点或短横线，大小写敏感，包内唯一。同一包可混用正式 ID 和局部标识，全正式 ID 包的行为和回执保持不变。标识只在当次请求生效，不引用包外同名知识。正式提交、单项、独立批次和存储格式保持原有 ID 要求。

#### Scenario: 多级与前向引用
- **WHEN** 资产列、计算、筛选、窗口、父指标或公式引用同包声明的局部标识
- **THEN** 先按声明分配正式 ID，再按类型解析引用并执行现行联合校验。include_candidate 为 true 时返回可直接提交的完整正式候选，原始参数、描述、别名、筛选字面量及既有 ID 保持不变

#### Scenario: 局部标识不合法
- **WHEN** 临时标识重复、引用未声明的成员、类型错误或形成循环
- **THEN** 预检以 INVALID_LOCAL_ID、DUPLICATE_LOCAL_ID、INVALID_LOCAL_REFERENCE 或原有领域诊断定位具体成员或引用位置并拒绝，不生成持久记录，不按同名对象猜测绑定

#### Scenario: 警告与冲突同时出现
- **WHEN** diagnostics[].relatedId 或 warnings[].candidateId 指向本次分配的正式 ID
- **THEN** 即使没有完整候选，local_ids 也提供这些短名到正式 ID 的映射。按 path 定位的错误成员无需单独映射 source。没有上述关联时省略 local_ids，保留原有错误路径、相关对象和警告

#### Scenario: 提交和重试
- **WHEN** 助手重新预检、正式提交或使用其他入口
- **THEN** 临时标识不跨请求保留，正式提交沿用已通过预检的真实 ID，不支持直接提交临时标识，原有查重、审批和恢复继续生效
