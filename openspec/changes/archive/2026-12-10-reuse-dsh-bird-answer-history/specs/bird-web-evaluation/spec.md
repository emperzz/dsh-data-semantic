## ADDED Requirements

### Requirement: Review the native DSH answer history for a BIRD attempt

工作台 SHALL 将容器生成的 DSH 会话交给宿主 DSH 存储和归档，按答题尝试关联会话。工作台 SHALL 允许所有者打开原生 DSH「对话」和「轨迹」查看会话，评测查看入口不提供输入框。缺少可用会话时 SHALL 显示未记录。会话查看不改变预测、评分、补评分和答题隔离。

#### Scenario: Review the process behind a published answer

- **WHEN** 所有者在逐题结果打开已有 DSH 答题过程
- **THEN** DSH 原生对话和轨迹从该次会话读取可用的思考、消息、工具输入和结果
- **AND** 关闭查看后保留原评测和逐题状态，普通会话的选择不变

#### Scenario: Inspect a failed attempt and a later success

- **WHEN** 同一题记录了失败的答题尝试，随后由另一个 DSH 会话答题成功
- **THEN** 助手消息与工具结果归属各自原始尝试，补评分不生成会话记录

#### Scenario: Protect attempt history and keep original reports readable

- **WHEN** 会话记录缺失、交接的会话标识不匹配或请求未经所有者授权
- **THEN** 服务不返回该会话内容，已有合法批次的逐题结果仍可读取
- **AND** 可读取的会话只返回允许的消息及评测工具内容，日志路径、凭据和传输正文留在宿主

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
