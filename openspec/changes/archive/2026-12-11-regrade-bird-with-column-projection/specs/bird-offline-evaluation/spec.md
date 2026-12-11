## ADDED Requirements

### Requirement: Versioned column projection equivalence

新评测与离线重评 SHALL 使用列映射判定。选库正确且两条 SQL 均成功执行时，按 SQLite 返回的列数判断。提交列少于参考列时判定不一致。列数相等时允许整张提交结果统一重排列。提交列更多时允许选取与参考列数相等的一组提交列后重排。每个候选使用固定的一一列映射，按完整行集合比较，沿用原版行顺序、重复次数、列别名和精确值的口径。存在等价候选时判为正确，排除全部候选后才判为不一致。达到资源或时间上限且无法完成比较时 SHALL 给出诊断。

#### Scenario: Compare with a fixed mapping for all rows

- **WHEN** 两边列数相等且统一交换提交列可以使完整行集合相等，或列数更多且存在等价列子集
- **THEN** 列映射重评判为正确
- **WHEN** 提交缺列，或所有固定的列映射仍有行值或字段配对差异
- **THEN** 列映射重评判为不一致

#### Scenario: Preserve the BIRD baseline

- **WHEN** 同一预测在原版 BIRD EX 与列映射重评使用不同的比较规则
- **THEN** 两种判分分别记录，新判定包含专用评分版本。历史错题得到新版判定时须保留原版判分文件和原预测

## MODIFIED Requirements

### Requirement: Full BIRD execution accuracy

选库正确时评分器 SHALL 复用 SQLite 领域层的只读执行边界，在同一连接和同一稳定快照上执行预测与参考 SQL。原版 BIRD EX SHALL 遵循原版 BIRD Dev 的完整结果行集合相等语义。行顺序、重复次数与列别名不参与比较，列位置、空值、文本、BLOB 和精确数值参与比较，其中相等的整数和浮点数视为同值。原版 EX 按结果等价性记录为一或零。新版当前判定按列映射规则产生。交互查询的预览截断 MUST NOT 用于任一判分。

#### Scenario: Compare equivalent and different SQL

- **WHEN** 两条 SQL 的结果只在行顺序或重复次数上有差异
- **THEN** 原版 EX 判定正确
- **WHEN** 交换一行中两个不同值的列位置
- **THEN** 原版 EX 判定结果不一致

#### Scenario: Compare beyond the preview

- **WHEN** 两个完整结果有相同的 500 行前缀或相同的交互查询体积前缀，但后续有差异
- **THEN** 原版 EX 判定结果不一致

### Requirement: Verify managed answers before publication

受限 DSH 的新协议 SHALL 让 Agent 使用 `submit_answer` 引用成功的 `query_sqlite` 调用，或以 `abstain: true` 弃答。成功试查 SHALL 返回由运行器生成的会话内查询引用。提交工具 MUST 拒绝未知、失败或其他会话的引用，同题只接受首次有效提交，并 SHALL 结束答题。调度器 MUST 从匹配的成功调用取得原样 SQL 和发现 ID。预测发布前 MUST 在所选只读候选库的快照上，按完整评分的执行预算实际执行该 SQL 并完成验证。验证 MUST 独立于参考 SQL 和目标库。验证失败的 SQL MUST NOT 进入预测。原始答题文本和诊断 SHALL 留在私有运行记录。操作者提供的离线预测和历史重评 SHALL 使用版本化评分规则，并记录原版 BIRD EX。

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

### Requirement: Fixed BIRD batch plan

工作台 SHALL 按非空、唯一且有序的有效题号清单创建固定批次。批次 SHALL 保存所选题的操作者元数据、DSH 模型路由和解析后的调用控制、指令原文及版本、答题镜像标识、创建时的评分版本，以及完整 11 库快照的可校验绑定。计划 SHALL 含候选库的数据库映射和文件指纹，并引用宿主发布的不可变共享版本。答题、SQL 验证、评分、续跑和离线重评 MUST 使用批次绑定的同一快照版本。历史批次续跑产生的新判分 SHALL 使用当前评分规则，逐题记录实际评分版本。每次答题 MUST 复用既有受限单题契约，启动独立 DSH 会话。批次凭据和报告文件 MUST 留在答题环境之外。

#### Scenario: Plan a fixed selection across databases

- **WHEN** 操作者以两个不同目标库的有效题号创建批次
- **THEN** 计划保留提交顺序和每一道题的目标库，两题共用一份可校验的 11 库快照

#### Scenario: Reject an invalid or changed batch input

- **WHEN** 题号清单为空、重复或超出题集，或者续跑发现快照签名或运行契约不一致
- **THEN** 操作失败且不请求模型

#### Scenario: Consume both supported batch layouts

- **WHEN** 当前评测工具打开自带 11 库快照的历史批次，或打开使用共享快照的新批次
- **THEN** 能读取报告，并用该计划绑定的数据库映射和文件指纹核验离线重评
- **AND** 已发布的批次和结果保留其既有布局和记录

#### Scenario: Reject a missing or modified shared snapshot

- **WHEN** 绑定的共享版本缺失、被篡改，或者其引用越出受信存储边界
- **THEN** 运行和重评拒绝使用该引用，保留先前已发布的批次结果
