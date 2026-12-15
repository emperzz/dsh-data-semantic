## MODIFIED Requirements

### Requirement: Refresh visible BIRD evaluation data independently

工作台 SHALL 独立刷新批次列表、所选范围的报告与当前展开的题目详情。工作台 SHALL 仅在评测内容可见时轮询。仍有相关工作在准备、排队、执行或请求暂停时，工作台 SHALL 更新进度并在工作结束后显示最终结果。已完成的报告及对应题目详情 SHALL 停止自动刷新。操作者仍可手动刷新列表、报告和已展开的详情。

#### Scenario: Open or switch a question without reloading its report

- **WHEN** 操作者在已选批次或整轮报告中展开、切换或收起题目
- **THEN** 展开或切换只立即读取当前题目的详情，收起不发起读取
- **AND** 过时的详情响应不会显示在新题目中或恢复已收起的详情

#### Scenario: Suspend report polling while settings are visible

- **WHEN** 操作者从评测结果、运行模型或离线重评打开评测设置
- **THEN** 隐藏的评测视图停止轮询
- **AND** 返回评测时立即读取当前视图，包括仍展开的详情

#### Scenario: Follow the selected batch when polling the batch list

- **WHEN** 评测内容可见且操作者所选批次正在准备，或该批次有处于准备、排队、运行或请求暂停状态的策略执行
- **THEN** 批次列表在每次读取完成 2 秒后轮询。已冻结的父题单保持冻结状态
- **AND** 未选批次、执行暂停或结束且所选批次没有其他活动时使用 5 秒间隔，后台其他批次的状态不影响该间隔

#### Scenario: Stop after reading the final result

- **WHEN** 操作者打开已完成的整轮、单批、单次执行或重评报告，或所查看的任务刚刚结束，且该范围没有其他活动任务
- **THEN** 工作台取得最终结果后停止该报告和已展开详情的定时请求。仅切换窗口焦点或列表按期刷新不会重复读取这些内容
- **AND** 点击「刷新评测」仍可重新核验当前报告和已展开的详情，完成后保持停止

#### Scenario: Keep the active part of a comparison current

- **WHEN** 同一轮次的策略 A 已完成，策略 B 仍在运行
- **THEN** 整轮总览与 B 的活动进度继续更新，A 已展开的独立题目详情不跟随 B 重复请求
- **AND** 其他轮次或批次中的无关活动不会重新启动已完成报告的轮询

#### Scenario: Resume only the affected reads

- **WHEN** 工作台确认当前范围有新策略启动、已有执行继续或新的重评作业开始
- **THEN** 恢复受影响数据的更新，同一查询上一轮自动读取未结束时不会发起重叠的定时请求
- **AND** 切换范围时旧响应不得覆盖当前内容。收到权限或来源失效结果时清除相应的受保护数据

#### Scenario: Observe a regrade that finishes between list reads

- **WHEN** 另一页面为当前整轮中的一个执行发起重评，且作业在两次列表读取之间结束
- **THEN** 现有批次列表提供能区分所属批次和策略的作业变化信号，不携带作业正文或逐题结果
- **AND** 仅受影响的重评视图重新核验独立成绩，已结束的正式报告和其他策略的重评保持停止

#### Scenario: Keep activity consistent when work starts during a list read

- **WHEN** 另一个客户端在批次列表读取期间启动执行，且该执行可能在下次列表读取前结束
- **THEN** 同一份列表中的执行活动标记和作业数反映同一时刻的状态，目录能显示最终结果
- **AND** 列表统计临时失败时保留上次数据并标明过时，后续读取可恢复

#### Scenario: Withdraw a failed source discovered by a directory refresh

- **WHEN** 另一批次活动导致目录刷新，目录发现当前已结束轮次的某个执行不可用
- **THEN** 页面立即撤下该执行的旧成绩和证据，重新核验当前轮次，保留其他可核实的执行
- **AND** 仅其他轮次状态变化时不重读这份已完成报告

#### Scenario: Retry sampling after temporary model unavailability

- **WHEN** 运行模型页正在读取抽样进度，宿主暂时无法解析所选模型，随后恢复
- **THEN** 页面自动重试并恢复抽样进度和预检入口，不要求操作者重新选择模型
