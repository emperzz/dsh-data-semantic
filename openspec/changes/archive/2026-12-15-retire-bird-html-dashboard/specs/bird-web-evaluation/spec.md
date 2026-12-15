## MODIFIED Requirements

### Requirement: Display current BIRD progress and question diagnostics

工作台 SHALL 按 BIRD 批次的逐题判定汇总，显示计划数、已发布数、有 EX 数、未完成数和基础设施失败数。三项准确率 SHALL 显示分子和分母，分母为零时显示不可用。选库准确率以有已发布评分的题目为分母，以选中目标库的题目为分子。选对库后的 SQL 准确率以选对库且 EX 可用的题目为分母。端到端准确率以所有 EX 可用的题目为分母。两个 SQL 指标的分子均为对应集合中 EX 为 1 的题目。操作者 SHALL 能按目标库、难度、判定和失败原因筛选，展开题干、预测与目标库、预测与参考 SQL、尝试、诊断及已有用量。可用的答题过程 SHALL 从 DSH 会话记录加载。

#### Scenario: Observe progress while a batch runs

- **WHEN** 操作者打开工作台正在运行的批次，宿主先后发布一题预测与评分
- **THEN** 页面在刷新后逐步显示已保存的预测与已发布评分，未完成题及无 EX 的基础设施失败可与答错区分
- **AND** 未结束的尝试显示其记录状态，只有持有可信运行状态时才显示正在执行

#### Scenario: Show denominators with mixed outcomes

- **WHEN** 同一批次含选错库、选对库但 SQL 错误、基础设施失败、未完成或缺失用量
- **THEN** 页面按以上口径汇总，区分基础设施失败、答错和未完成，明确标示缺失的准确率或用量
- **AND** 多项筛选取交集，展开记录以文本呈现 SQL，无匹配时显示空态

#### Scenario: Restore the selected report after a transient failure

- **WHEN** 在已选批次上刷新临时失败，之后宿主恢复可读
- **THEN** 页面标示上次数据已过时，恢复后更新当前批次并保留适用的筛选和详情选择
- **AND** 认证失效时清除受保护的详情

#### Scenario: Return to an earlier sampled batch from the results page

- **WHEN** 同一数据集和模型在同一轮次完成了多个批次，操作者正在查看最新批次
- **THEN** 「评测批次」显示各工作台批次的创建时间和批次短号，操作者可选回较早的批次
- **AND** 页面显示所选批次的统计和逐题详情，查看过程不会触发模型请求或重新判分

### Requirement: Native DSH model routes for BIRD evaluation

工作台 SHALL 从宿主 DSH 的模型目录提供可选择的模型。新登记使用 DSH 提供商和模型引用。策略执行 MUST 记录解析后的调用控制与答题镜像，并通过宿主 DSH 模型服务执行调用。答题容器 MUST 保持受限会话和只读候选库，模型凭据 MUST 留在宿主。宿主 SHALL 启动答题容器并处理 DSH 原生模型流。worker MUST 按题请求答题，在收到最终证据后持久化与评分。独立 CLI 提供题干导出、候选库发现、离线评分、逐题查询与重评。

#### Scenario: DSH configured model drives a new batch

- **WHEN** 实例所有者选中具有显式输出上限的宿主 DSH 模型并为批次创建及启动执行
- **THEN** 评测使用该模型及 DSH 解析的输出上限，容器仅获得答题所需配置和模型流

#### Scenario: Evaluation worker exits while the host answers

- **WHEN** worker 在单题请求尚未结束时退出
- **THEN** 宿主取消该请求，继续时根据已记录的容器身份核验其退出状态
- **AND** 同一批次的已发布预测及评分保持可恢复

#### Scenario: Model call returns a truncated response

- **WHEN** DSH 报告模型输出达到上限
- **THEN** 逐题记录显示可重试的模型故障及原始终止原因

#### Scenario: Retire independently configured model execution

- **WHEN** 操作者尝试用原来的供应商地址、密钥或协议提交模型运行
- **THEN** 工作台仅接受已配置的 DSH 模型引用，离线评分、查询和重评可独立运行
