## MODIFIED Requirements

### Requirement: 联合预检可以使用包内临时标识

validate_knowledge_candidate 的联合包 SHALL 允许用 @ 开头的局部标识定义和引用包内新字段和新指标。@ 后为 1 至 64 个 Unicode 字母、数字、下划线、点或短横线，大小写敏感，包内唯一。同一包可混用正式 ID 和局部标识，全正式 ID 包沿用成员和绑定。标识只在当次请求生效，不引用包外同名知识。正式提交、单项、独立批次和存储格式保持原有 ID 要求。

#### Scenario: 多级与前向引用
- **WHEN** 资产列、计算、筛选、窗口、父指标或公式引用同包声明的局部标识
- **THEN** 先按声明分配正式 ID，再按类型解析引用并执行现行联合校验。include_candidate 为 true 时返回可直接提交的完整正式候选，原始参数、描述、别名、筛选字面量及既有 ID 保持不变

#### Scenario: 局部标识不合法
- **WHEN** 临时标识重复、引用未声明的成员、类型错误或形成循环
- **THEN** 预检以 INVALID_LOCAL_ID、DUPLICATE_LOCAL_ID、INVALID_LOCAL_REFERENCE 或原有领域诊断定位具体成员或引用位置并拒绝，不生成持久记录，不按同名对象猜测绑定

#### Scenario: 警告与冲突同时出现
- **WHEN** diagnostics[].relatedId 或 warnings[].candidateId 指向本次分配的正式 ID
- **THEN** 即使没有完整候选，local_ids 也提供这些短名到正式 ID 的映射。按 path 定位的错误成员无需单独映射 source。失败且没有上述关联时省略 local_ids。成功时返回全部已分配的短名映射，保留原有错误路径、相关对象和警告

#### Scenario: 提交和重试
- **WHEN** 助手重新预检、正式提交或使用其他入口
- **THEN** 临时标识不跨请求保留，正式提交沿用已通过预检的真实 ID，不支持直接提交临时标识，原有查重、审批和恢复继续生效

## ADDED Requirements

### Requirement: 成功预检返回会话候选引用

validate_knowledge_candidate SHALL 只在成功的单项、独立批次各成功项和整体成功的联合包中分别返回 candidate_ref。保留目标、操作、已分配 ID、可用依赖、警告和路径诊断。预检不得写知识、草稿、提案、审计或保留 ID。

#### Scenario: 宽表和独立创建

- **WHEN** 使用局部标识的联合包或省略新对象 ID 的多个独立项通过预检
- **THEN** 默认返回紧凑摘要及真实 ID，省略完整候选。include_candidate=true 同时返回该次规范化的完整候选。引用能区分不同调用和条目

#### Scenario: 失败和相似提示

- **WHEN** 部分条目无效或一个联合成员失败，另有仅提示相似的独立项
- **THEN** 无效项和失败整包没有引用。相似提示不影响有效引用。每项仍能按原 key 或成员路径定位并检查相关 ID
