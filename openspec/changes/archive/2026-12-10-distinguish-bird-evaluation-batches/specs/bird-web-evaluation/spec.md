## MODIFIED Requirements

### Requirement: Display current BIRD progress and question diagnostics

工作台 SHALL 复用 BIRD 批次报告的指标定义和逐题判定，显示计划数、已发布数、有 EX 数、未完成数和基础设施失败数。三项准确率 SHALL 显示分子、分母及零分母状态。操作者 SHALL 能按目标库、难度、判定和失败原因筛选，展开题干、预测与目标库、预测与参考 SQL、尝试、诊断及已有用量。可用的答题过程 SHALL 从 DSH 会话记录加载。

#### Scenario: Observe progress while a batch runs

- **WHEN** 操作者打开工作台正在运行的批次，宿主先后发布一题预测与评分
- **THEN** 页面在刷新后逐步显示已保存的预测与已发布评分，未完成题及无 EX 的基础设施失败可与答错区分
- **AND** 未结束的尝试显示其记录状态，只有持有可信运行状态时才显示正在执行

#### Scenario: Match the offline Dashboard on mixed outcomes

- **WHEN** 同一批次含选错库、选对库但 SQL 错误、基础设施失败、未完成或缺失用量
- **THEN** 页面与同一观察点的静态 Dashboard 口径一致，并在无准确率或用量时明确显示缺失
- **AND** 多项筛选取交集，展开记录以文本呈现 SQL，无匹配时显示空态

#### Scenario: Restore the selected report after a transient failure

- **WHEN** 在已选批次上刷新临时失败，之后宿主恢复可读
- **THEN** 页面标示上次数据已过时，恢复后更新当前批次并保留适用的筛选和详情选择
- **AND** 认证失效时清除受保护的详情

#### Scenario: Return to an earlier sampled batch from the results page

- **WHEN** 同一数据集和模型在同一轮次完成了多个批次，操作者正在查看最新批次
- **THEN** 「评测批次」显示各工作台批次的创建时间和批次短号，操作者可选回较早的批次
- **AND** 页面显示所选批次的统计和逐题详情，查看过程不会触发模型请求或重新判分
