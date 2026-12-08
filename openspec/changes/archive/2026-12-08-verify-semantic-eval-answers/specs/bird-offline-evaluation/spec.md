## ADDED Requirements

### Requirement: Verify managed answers before publication

受限 DSH 单题和批次的答题指令 SHALL 允许 Agent 检查候选库和数据后，在无法从数据得到所需答案时使用既有的 `{ "abstain": true }` 提交。调度器 MUST 对 SQL 提交核对同一会话中对相同发现 ID 和相同 SQL 原文的成功 `query_sqlite` 调用。预测发布前 MUST 在所选只读候选库的快照上，按完整评分的执行预算实际执行该 SQL 并完成验证。验证 MUST 独立于参考 SQL 和目标库。验证失败的 SQL MUST NOT 进入预测。原始答题文本和诊断 SHALL 留在私有运行记录。操作者提供的离线预测和历史重评 SHALL 继续使用既有评分契约。

#### Scenario: Report that no answer is available

- **WHEN** Agent 检查候选库和数据后判断数据无法提供所需答案，并提交 `{ "abstain": true }`
- **THEN** 记录 `abstained`，不要求提交最终 SQL

#### Scenario: Publish an executed SQL submission

- **WHEN** 最终 SQL 和数据库 ID 与该会话中成功试查的参数完全一致，而且最终 SQL 在所选快照上完整执行成功
- **THEN** 保存原预测及验证证据，并映射评分 ID 进入现有评分流程
- **AND** 有效的空结果集可以作为正常 SQL 答案评分

#### Scenario: Reject SQL with incomplete execution evidence

- **WHEN** Agent 未成功试查最终 SQL 与数据库 ID 的组合，或者完整执行失败，即使试查预览已经返回
- **THEN** 不发布该 SQL，保存诊断并按无有效提交评分
- **AND** 验证阶段遇到宿主故障时记录宿主故障，允许后续恢复且不计答错
