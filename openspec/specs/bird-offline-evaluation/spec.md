# bird-offline-evaluation Specification

## Purpose

使用预写提交离线评估 BIRD Dev 的开放选库与 SQL 执行准确率，并保留可查询、可重评的逐题记录。

## Requirements

### Requirement: BIRD Dev inputs and database discovery

评测器 SHALL 读取 BIRD Dev JSON 数组，校验题目标识唯一并保留原顺序。答题输入 SHALL 每项仅含 `question`。`question_id`、`db_id`、`SQL`、`evidence`、`difficulty` SHALL 保存在独立的私有评分元数据中。数据库 SHALL 由领域层递归发现。相对路径 `<db_id>/<db_id>.sqlite` 映射到对应 BIRD `db_id`，评分以发现 ID 为提交标识。

#### Scenario: Prepare original Dev rows for an answerer

- **WHEN** 操作者生成包含评分字段的 BIRD Dev 数据的答题输入
- **THEN** 答题输入按原顺序提供题干，且每项只包含 `question`

#### Scenario: Select from discovered databases

- **WHEN** 数据库根目录含多个符合 BIRD 布局的 SQLite 文件
- **THEN** 操作者能获取每个文件的领域发现 ID 和路径，评分器记录确定的 ID 与 `db_id` 映射

### Requirement: Final submission and database selection

预测文件 SHALL 为以 `question_id` 为键的 JSON 对象。每题最终提交 MUST 是 `{ "database_id": "…", "sql": "…" }` 或 `{ "abstain": true }`。缺失条目、无效条目、主动弃答、未知发现 ID、已发现但选错目标库分别记录为 `missing_submission`、`invalid_submission`、`abstained`、`unknown_database`、`wrong_database`，计 `ex: 0`。评分器 SHALL 在执行 SQL 前判定选库。若提交的 ID 未发现且该题的目标库也未发现，则归为基础设施故障。

#### Scenario: Wrong database with coincidentally equal results

- **WHEN** 所选数据库与目标数据库不同，即使两个库可以返回相同行
- **THEN** 记录 `wrong_database`，并跳过 SQL 执行

#### Scenario: Incomplete predictions

- **WHEN** 提交包含弃答、无效条目或缺题
- **THEN** 每道题具有可区分的状态，且对应 `ex: 0`

### Requirement: Full BIRD execution accuracy

选库正确时评分器 SHALL 复用 SQLite 领域层的只读执行边界，在同一连接和同一稳定快照上执行预测与参考 SQL。EX SHALL 遵循原版 BIRD Dev 的完整结果行集合相等语义。行顺序、重复次数与列别名不参与比较，列位置、空值、文本、BLOB 和精确数值参与比较，其中相等的整数和浮点数视为同值。完整结果等价记 `correct` 和 `ex: 1`，否则记 `result_mismatch` 和 `ex: 0`。交互查询的预览截断 MUST NOT 用于判分。

#### Scenario: Compare equivalent and different SQL

- **WHEN** 两条 SQL 的结果只在行顺序或重复次数上有差异
- **THEN** 判定正确
- **WHEN** 交换一行中两个不同值的列位置
- **THEN** 判定结果不一致

#### Scenario: Compare beyond the preview

- **WHEN** 两个完整结果有相同的 500 行前缀或相同的交互查询体积前缀，但后续有差异
- **THEN** 判定结果不一致

### Requirement: Execution diagnostics

逐题记录 SHALL 区分 `prediction_sql_error`、`reference_sql_error`、`timeout`、`resource_limit` 和 `infrastructure_error`，并提供故障阶段与诊断。预测 SQL 错误和明确归于预测侧的超时或资源限制 SHALL 记 `ex: 0`。参考 SQL 错误、参考侧超时或资源限制、基础设施故障 SHALL 记 `ex: null`。

#### Scenario: Identify SQL failure origin

- **WHEN** 已选中目标库的预测或参考 SQL 执行失败
- **THEN** 结果能识别出错一侧并按该侧规则记录 EX

#### Scenario: Interrupt or reject an incomplete comparison

- **WHEN** 查询超时、触及资源预算、SQLite 快照不稳定或读取进程失败
- **THEN** 结果显示对应诊断，且未完成的比较不产生等价结论

### Requirement: Run recording and regrading

每次运行 SHALL 先保存原始预测和包含版本、评分元数据、数据库根目录及发现映射的私有清单，再开始逐题评分。结果 SHALL 包含题目标识、目标和选择的数据库信息、状态、EX 和评分版本，且能按 `question_id` 从命令行查询。重评 SHALL 从已保存的预测和评分元数据重算，以新的运行目录输出并保留原运行。重评 SHALL 在记录中引用来源运行。

重评 MUST 校验已保存的发现 ID 与对应目录和相对路径一致。

#### Scenario: Regrade without original input files

- **WHEN** 原始预测文件或原始 `dev.json` 已移除，已保存运行和数据库快照仍可读取
- **THEN** 操作者能从保存的记录离线重评，并查询新旧运行的同一道题

#### Scenario: Reject a mismatched database mapping

- **WHEN** 两个保存的发现 ID 被互换而对应路径保持原样
- **THEN** 重评拒绝该运行清单并报告映射错误
