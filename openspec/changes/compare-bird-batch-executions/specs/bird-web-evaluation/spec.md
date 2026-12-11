## ADDED Requirements

### Requirement: Manage executions within the selected BIRD batch

工作台 SHALL 允许所有者在已生成批次中列出、创建和控制独立执行。新增执行 MUST 复用原题单且不分配轮次题号。原执行继续作为现有整体进度与默认报告的正式来源。控制、报告、重评、逐题详情及尝试回放 SHALL 验证所属关系并遵循现有权限与发布边界。

#### Scenario: Add an execution to a fixed or sampled batch

- **WHEN** 在已有固定或抽样批次中确认新增 A 并重放同一请求
- **THEN** 只产生一个新增执行，不调用模型；显式启动后可在题间暂停并继续
- **AND** 追加执行的判分不改变轮次分配、完成进度、默认正式结果或原批的下一轮资格

#### Scenario: Keep controls and evidence associated with the active selection

- **WHEN** 两次执行包含相同题号和尝试序号，操作者切换运行状态、详情、回放或离线重评
- **THEN** 所示内容、控制动作和重评来源都匹配所选执行，浏览器旧响应不得覆盖当前选择
- **AND** 跨批次错配标识、直接路径及非所有者请求被拒绝

### Requirement: Compare two executions question by question

工作台 SHALL 在同一批次任选两次执行，显示全题覆盖、可用判分的分子分母、评分口径、运行条件和按题配对结果。报告 SHALL 区分双方皆对、仅左对、仅右对、双方皆错，以及不可配对的原因。逐题支持核对两侧选库、SQL、诊断、耗时、token 和工具次数，可用统计须说明样本数。

#### Scenario: Compare mixed outcomes

- **WHEN** 左右结果覆盖四种同口径配对，另有基础设施故障、未完成或评分版本不一致的题
- **THEN** 每道计划题恰有一行，四格仅计双方均有同口径判分者，其余显示两侧状态和原因；可从行进入相应尝试
- **AND** 缺失用量显示未知，零分母显示不可用，不触发模型或重评

#### Scenario: Identify changes in the comparison conditions

- **WHEN** 选定两次执行的模型、调用限制、镜像、指令或逐题评分版本存在差异或未知
- **THEN** 报告展示差异；不同评分版本的当前 EX 不直接计算同口径配对变化，可选择双方可核验的共同评分口径
