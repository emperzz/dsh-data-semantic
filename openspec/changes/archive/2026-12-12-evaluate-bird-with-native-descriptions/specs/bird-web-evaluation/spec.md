## ADDED Requirements

### Requirement: Preview and run native-document B on a fixed batch

工作台 SHALL 在已有批次提供 B 执行预检，展示资料版本、库表列覆盖与诊断，以及与所选 A 的运行条件。所有者 SHALL 可确认有效版本并显式执行。预检、准备及查看资料 MUST 不调用模型。

#### Scenario: Add B after a completed A

- **WHEN** 所有者选择已完成 A 的批次，预检说明并确认 B，随后启动模型
- **THEN** B 使用同一题单、数据库映射和快照，历史 A 可复用；批次显示两份独立结果和各自执行条件

### Requirement: Explain document access and cost in a paired comparison

工作台 SHALL 提供全题 A/B 对照、逐题实际返回的说明和文档查阅统计，并对双方均答对的题提供同题成本比较。查阅记录 MUST 来自相应执行与尝试的工具证据。

#### Scenario: Include unread and unsuccessful reads

- **WHEN** 一些 B 题读到说明，一些跳过、只收到空结果、读取失败、尚未运行或缺少轨迹
- **THEN** 全部题列入覆盖报告，显示实际取得有效说明的题数/分配题数、已尝试、调用过、未完成及轨迹缺失的题数。各组准确率继续使用已定义的 EX 分母
- **AND** 仅匹配本次资料版本且已传给模型的有效说明计入查阅，同题重试和重复读取只计一题
- **AND** 展开一题可核对每次尝试的请求范围、结果状态、实际返回的原文或可复原引用，并可打开该次 DSH 回放

#### Scenario: Compare cost at equal answer quality

- **WHEN** 两组的同口径结果包含双方均正确题与单侧正确题，部分 token 或耗时缺失
- **THEN** 总览保留全部分配题的两侧表现、退化与改善；双方均正确子集按指标仅用双侧均有记录的同一批题比较，并标注各指标的有效题数
