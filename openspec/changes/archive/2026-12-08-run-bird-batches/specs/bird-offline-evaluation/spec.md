## ADDED Requirements

### Requirement: Fixed BIRD batch plan

操作者 SHALL 以非空、唯一且有序的有效题号清单创建批次。批次 SHALL 保存所选题的操作者元数据、模型与接口、指令原文及版本、答题镜像标识、评分版本以及完整 11 库快照和可校验的映射与文件指纹。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

### Requirement: Resume BIRD answers and published grades

批次 SHALL 串行处理所选题并记录每次尝试的起止、阶段、结果和故障原因。同一批次 MUST 只有一个写进程。存在已发布的预测时，恢复 SHALL 优先补评分且不得重调模型。已有完整评分的题目 SHALL 跳过且只统计一次。宿主或模型故障 SHALL 记录为基础设施失败。操作者 SHALL 能在题目边界停止并从同一批次恢复。

#### Scenario: Stop after one item and resume

- **WHEN** 第一题完成后退出，然后用同一批次继续
- **THEN** 第一题的预测、评分和尝试保持原样，第二题由新会话运行

#### Scenario: Recover across the prediction and score boundaries

- **WHEN** 进程在发布预测后、发布评分前退出
- **THEN** 续跑从保存的预测补评分
- **AND** 已完整生成但尚未公布的评分可直接公布且只出现一次

#### Scenario: Retry a model or host failure

- **WHEN** 某题在产生预测之前遇到模型或宿主故障
- **THEN** 记录一次有故障原因的尝试，后续续跑可以补做且故障不计为答错

### Requirement: Offline batch regrade

批次 SHALL 支持使用保存的有效与无效预测离线重评，包括尚未完成评分的预测。重评 SHALL 校验批次快照并在新目录生成独立评分，记录来源批次。

#### Scenario: Regrade the saved subset of a batch

- **WHEN** 原始数据和模型服务不可用，批次快照及部分预测仍完整
- **THEN** 重评为已有预测的题目生成可查询的评分，原批次可继续使用

### Requirement: Read-only BIRD batch dashboard

操作者 SHALL 可打开只读批次 Dashboard 查看进度和逐题记录。报告 SHALL 明示计划数、有判分数、未完成数和基础设施失败数，并为以下指标展示分子、分母及无分母状态。选库准确率以有已发布评分的题目为分母，以选中目标库的题目为分子。选对库后的 SQL 准确率以选对库且 EX 可用的题目为分母。端到端准确率以所有 EX 可用的题目为分母。两个 SQL 指标的分子均为对应集合中 EX 为 1 的题目。

#### Scenario: Filter and inspect a question

- **WHEN** 操作者按目标库、难度或失败原因筛选并展开一题
- **THEN** 可读取题干、预测与目标库、预测与参考 SQL、工具轨迹、判定和尝试原因
- **AND** 页面显示可用的耗时与 token，明确标示无法取得的用量

#### Scenario: Show denominators with mixed outcomes

- **WHEN** 批次同时有选错库、选对库且 SQL 错误、基础设施失败和未完成题目
- **THEN** 报告按指标定义显示分子与分母，基础设施失败可与答错区分
- **AND** 零分母显示为无可用准确率
