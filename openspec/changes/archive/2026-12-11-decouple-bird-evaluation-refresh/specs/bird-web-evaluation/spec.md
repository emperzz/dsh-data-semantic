## ADDED Requirements

### Requirement: Refresh visible BIRD evaluation data independently

工作台 SHALL 独立刷新批次列表、所选范围的报告与当前展开的题目详情。工作台 SHALL 在评测内容可见时定期刷新，并允许手动刷新列表、报告和已展开的详情。

#### Scenario: Open or switch a question without reloading its report

- **WHEN** 操作者在已选批次或整轮报告中展开、切换或收起题目
- **THEN** 展开或切换只立即读取当前题目的详情，收起不发起读取
- **AND** 过时的详情响应不会显示在新题目中或恢复已收起的详情

#### Scenario: Suspend report polling while settings are visible

- **WHEN** 操作者从评测结果、运行模型或离线重评打开评测设置
- **THEN** 隐藏的评测视图停止轮询
- **AND** 返回评测时立即读取当前视图，包括仍展开的详情

#### Scenario: Follow the selected batch when polling the batch list

- **WHEN** 评测内容可见且操作者选中处于准备、排队、运行或请求暂停状态的批次
- **THEN** 批次列表在每次读取完成 2 秒后轮询
- **AND** 未选批次或选中其他状态的批次时使用 5 秒间隔，后台其他批次的状态不影响该间隔
