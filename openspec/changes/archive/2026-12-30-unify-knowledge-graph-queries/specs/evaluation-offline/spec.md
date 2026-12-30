## MODIFIED Requirements

### Requirement: Query current published Semantic knowledge for each C question

C 在基础工具上只能增加 `search_knowledge`、`get_knowledge` 和 `match_metric`。C SHALL 沿用基础指令，按正式业务问答原则优先核实和使用适用的已发布定义，并以与 A 相同的选库、试查、提交和评分规则答题。每次模型请求 MUST 核对指令、工具和原题。C 不接收题目提示、原生说明、变更或写入工具。

#### Scenario: Select only settled definitions

- **WHEN** 对 C 预检、确认或准备新题
- **THEN** 宿主沿用工作台启动时绑定的实际知识根，校验五个资源目录均存在且未改指向，仅保留正式资产、字段、指标和领域卡，排除领域卡尾部的“依据”段。空目录、目录错误、待结算变更、残留明确题集来源标记不得答题
- **AND** 有效的知识发布不使预检失效。禁止按目标库筛选定义

#### Scenario: Keep a consistent view within each question

- **WHEN** 在预检、确认、创建、排队、答题中或暂停后发布新定义
- **THEN** 已开始的题保留同一份只读资料，后续新题使用当时已发布的有效定义。资料受损时阻止新答题，已有预测无需重答
- **AND** 查询知识的回执无法提交为答案。宿主记录本题实际资料摘要

#### Scenario: 从候选库结构定位业务口径

- **WHEN** 模型已定位表或列，需确定业务用法
- **THEN** C 的专用说明与实际参数支持解析字段、按 references 查绑定与计算、按 referenced_by 查使用位置，单看绑定用摘要，核实口径直接用 recursive=true 和 view=full。指引模型核对并复用相关定义，区分明细和汇总，只对无法确定的部分从数据推断
- **AND** 一次未命中、工具失败或冲突不能证明定义不存在。关键歧义无法解决时按已有协议弃答，不强制某一调用序列

#### Scenario: 使用与展开能力匹配的 C 版本

- **WHEN** 新建 C 执行或尝试用旧 C 提示续答
- **THEN** 新执行绑定更新后的独立提示和支持字段批查与双向引用的独立版本镜像，旧提示不能混用续答。A/B 工具、提示、资料和评分保持不变
