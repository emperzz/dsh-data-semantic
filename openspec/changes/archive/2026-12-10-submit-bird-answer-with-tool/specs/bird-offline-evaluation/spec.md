## MODIFIED Requirements

### Requirement: Single-question restricted DSH run

操作者 SHALL 按 `question_id` 运行一次新的 DSH headless 会话。会话 MUST 收到固定版本的答题指令和单条原始题干。题号、目标库、参考 SQL、evidence、难度及其他题目 MUST 留在答题进程之外。完整 BIRD Dev 运行 SHALL 提供全部 11 个候选数据库快照。新协议的模型请求 MUST 仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。提示词 MUST 说明如何发现候选数据库、查看库结构、检查结果和提交。

#### Scenario: Answer with open database selection

- **WHEN** 操作者请求运行一个有效的 BIRD Dev 题号
- **THEN** 新会话可列举 11 个候选库、自主查看库结构及试查，并引用成功试查来提交 SQL 或主动弃答
- **AND** 第一条模型请求的用户消息只含选中题干，工具只包含当前协议允许的工具

#### Scenario: Confine the answerer to staged content

- **WHEN** 以答题进程身份检查工作区、SQLite 快照和私有材料
- **THEN** 工作区可写，快照可读且只读，原始题集、SQL、CSV 说明、评分文件和普通会话不可读取
- **AND** 答题进程仅能借助调度器调用配置的模型服务

### Requirement: Persist and score the selected question

调度器 SHALL 从完成的 headless 运行中按批次协议确认提交，并关联操作者选中的题号。新协议 MUST 使用成功的 `submit_answer` 工具调用作为提交来源。已绑定原协议的批次 SHALL 继续解析原终止文本。调度器 MUST 校验完整候选集合的路径映射并将发现 ID 转为评分侧 ID。它 SHALL 先保存最终文本、有效提交和运行证据，再调用现有评分器。评分 SHALL 只包含选中的题目，且可通过既有命令查询和重评。运行证据 SHALL 区分模型或宿主故障、无有效提交和正常评分结果。

#### Scenario: Score using different discovery IDs

- **WHEN** 答题进程及评分器在不同路径发现同一组快照，且答题者引用有效查询
- **THEN** 私有答题记录保存原提交及发现映射，评分记录使用对应的评分 ID，且只含所选题

#### Scenario: Distinguish answer and runtime outcomes

- **WHEN** 新协议中的完成回答没有成功调用提交工具
- **THEN** 保存终止文本并按无有效提交评分，即使文本中包含合法 JSON
- **WHEN** 答题身份、宿主或模型失败
- **THEN** 写出对应故障证据，且不产生答错分数

### Requirement: Verify managed answers before publication

受限 DSH 的新协议 SHALL 让 Agent 使用 `submit_answer` 引用成功的 `query_sqlite` 调用，或以 `abstain: true` 弃答。成功试查 SHALL 返回由运行器生成的会话内查询引用。提交工具 MUST 拒绝未知、失败或其他会话的引用，同题只接受首次有效提交，并 SHALL 结束答题。调度器 MUST 从匹配的成功调用取得原样 SQL 和发现 ID。预测发布前 MUST 在所选只读候选库的快照上，按完整评分的执行预算实际执行该 SQL 并完成验证。验证 MUST 独立于参考 SQL 和目标库。验证失败的 SQL MUST NOT 进入预测。原始答题文本和诊断 SHALL 留在私有运行记录。操作者提供的离线预测和历史重评 SHALL 继续使用既有评分契约。

#### Scenario: Report that no answer is available

- **WHEN** Agent 检查候选库和数据后调用 `submit_answer` 提交 `abstain: true`
- **THEN** 记录 `abstained`，不要求提交最终 SQL

#### Scenario: Publish an executed SQL submission

- **WHEN** Agent 通过引用提交同一会话的成功试查且引用中的 SQL 在所选快照上完整执行成功
- **THEN** 保存原预测及验证证据，并映射评分 ID 进入现有评分流程
- **AND** 有效的空结果集可以作为正常 SQL 答案评分

#### Scenario: Reject SQL with incomplete execution evidence

- **WHEN** 引用没有成功试查记录，或者完整执行失败，即使试查预览已经返回
- **THEN** 不发布该 SQL，保存诊断并按无有效提交评分
- **AND** 验证阶段遇到宿主故障时记录宿主故障，允许后续恢复且不计答错

#### Scenario: Accept one submission

- **WHEN** Agent 在一个模型响应中请求多次提交
- **THEN** 首次有效提交生效，其余提交不得覆盖或作废已接受的提交
