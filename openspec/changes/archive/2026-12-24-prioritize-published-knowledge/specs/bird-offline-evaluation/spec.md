## MODIFIED Requirements

### Requirement: Use a frozen published Semantic catalog for C

C 在基础工具上只能增加 `search_knowledge`、`get_knowledge`、`resolve_knowledge_fields` 和 `match_metric`。C SHALL 沿用基础指令，按正式业务问答原则优先核实和使用适用的已发布定义，并以与 A 相同的选库、试查、提交和评分规则答题。每次模型请求 MUST 核对指令、工具和原题。C 不接收题目提示、原生说明、变更或写入工具。

#### Scenario: Freeze only settled definitions

- **WHEN** 对 C 预检或确认
- **THEN** 宿主沿用工作台启动时绑定的实际知识根，校验五个资源目录均存在且未改指向，仅保留正式资产、字段、指标和领域卡，排除领域卡尾部的“依据”段。空目录、目录错误、待结算变更、残留明确题集来源标记不得答题
- **AND** 知识内容与候选库快照共同决定版本，确认时变动须重新预检。禁止按目标库筛选定义

#### Scenario: Reuse the bound version in a new session

- **WHEN** 启动或继续 C 执行
- **THEN** 仅向隔离进程提供绑定版本的只读资料，核对摘要。损坏时阻止新答题，不改用实时知识。已保存预测可独立重评
- **AND** 查询知识的回执无法提交为答案。执行记录绑定的知识版本

#### Scenario: 从候选库结构定位业务口径

- **WHEN** 模型已定位表或列，需确定业务用法
- **THEN** C 的专用说明与实际参数支持解析字段、按资产展开 bindings、按资产或指标展开 dependencies。指引模型核对并复用相关定义，区分明细和汇总，只对无法确定的部分从数据推断
- **AND** 一次未命中、工具失败或冲突不能证明定义不存在。关键歧义无法解决时按已有协议弃答，不强制某一调用序列

#### Scenario: 使用与展开能力匹配的 C 版本

- **WHEN** 新建 C 执行或尝试用旧 C 提示续答
- **THEN** 新执行绑定更新后的独立提示和可实际展开的镜像，旧提示不能混用续答。A/B 工具、提示、资料和评分保持不变
