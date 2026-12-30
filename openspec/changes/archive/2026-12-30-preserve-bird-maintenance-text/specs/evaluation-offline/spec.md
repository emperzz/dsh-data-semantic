## MODIFIED Requirements

### Requirement: BIRD Markdown 保留说明字段名

维护工作区与 B 组答题的 BIRD 表文档 SHALL 以物理列名为二级标题，依次用 `column_name`、`column_description`、`data_format`、`value_description` 标注非空内容。两者均保留绑定后的 CSV 原文、原文换行、来源路径及记录号。空白字段不得输出标签。

#### Scenario: 列别名与描述分别缺失

- **WHEN** 两列分别只提供别名和描述，另有多行取值说明或空白内容
- **THEN** 两列正文分别以 `column_name: ` 和 `column_description: ` 区分，非空取值说明只标注一次，空白内容不占位

#### Scenario: 共用生成器处理 KaggleDBQA

- **WHEN** 从 KaggleDBQA 的 JSON 生成资料
- **THEN** 维持原有库概览、列描述、核实的值域和来源，不增加 BIRD 字段标签

#### Scenario: 同源且无答案的表文档逐字一致

- **WHEN** 维护和策略 B 为相同物理表读取同一份 BIRD CSV，说明包含问号、SQL 示例、Commonsense evidence、与提示重合的公式或无标题尾列，但不含答案
- **THEN** 双方生成相同的表文档，保留有效记录的非空说明及无标题尾列中的取值说明。B 仍在独立目录生成资料，不挂载维护工作区

### Requirement: Prepare current BIRD native descriptions for B

宿主 SHALL 从已登记候选库的 database_description 表级 CSV 准备只读业务文档，校验数据库映射，按库、表与物理列关联原文并保留来源。宿主 MUST 对照冻结的候选库快照，并核对批次完整题集摘要。策略 B 和维护共用同一套 BIRD 说明解析、绑定和 Markdown 生成规则。只从 CSV 填充表说明，保留与逐题提示重合的业务定义。准备 B 的只读资料时，宿主 MUST 排除明确的答案片段、题集题干和参考 SQL 抄录，维护工作区沿用完整的原文。

#### Scenario: B 的说明里排除答案

- **WHEN** CSV 说明中包含明确标记的答案、参考 SQL 或完整抄录的题干和参考 SQL
- **THEN** B 的临时资料和生成的文档均不含这些内容，诊断不回显原文。正常业务说明、取值范围、独立公式和非答案 SQL 示例仍可用
- **AND** B 无权读取维护问答或工作区。逐题提示仍仅按当前题的既有规则传入

#### Scenario: Prepare valid and partially covered candidate databases

- **WHEN** CSV 含 BOM、历史编码、引号或多行字段、空说明、空尾列以及缺表列或映射歧义
- **THEN** 可核实的记录绑定到对应物理列并保留原文，覆盖分母取全部候选库、表和物理列。仅有原列名、重复和歧义的记录不计入有效覆盖，异常可查，无可用说明不得启动 B

#### Scenario: Refresh documents on a new run

- **WHEN** 预检、确认、排队或暂停后受管说明发生有效修订
- **THEN** 在实际答题时按当前资料准备，同一次运行可复用，显式继续时重新准备
- **AND** 当前无有效说明或候选库不匹配时阻止 B 新答题并提示原因，不回退到 A

### Requirement: 维护问答与答题输入隔离

A、B、C 的答题进程 MUST NOT 获得维护工作区、维护问答索引、题集原件或标准答案。维护比例和授权范围不改变答题工具、题单、提示、策略版本、评分或已有执行。

#### Scenario: 维护后答同一题

- **WHEN** 在已有维护资料的环境分别使用 A、B、C
- **THEN** A 和 C 保持原题干。B 独立取得原生业务文档与本题非空 BIRD 提示。C 仅可查询本题准备的已发布知识
- **AND** C 提供资料前排除变更、待审内容和领域卡依据。对明确的维护问答定位、题干、已累计开放的逐题提示或参考 SQL 抄录拒绝预检和答题。未开放维护问答时仍检查题干和参考 SQL，不在诊断中转述私有文本。保留可复用的业务口径

### Requirement: 临时只读答题资料

宿主 SHALL 仅按当前策略提供核验后的只读临时文件，校验内容摘要与隔离回执。MUST NOT 挂载维护工作区、原始知识目录、题集、参考答案或判分。逐题摘要只用于核查，不作为执行或恢复的依据。

#### Scenario: 单次运行结束或中断

- **WHEN** B 或 C 答题结束、暂停或失败
- **THEN** 正常退出路径清理临时文件。后续运行无需恢复文件，不读取上次遗留内容。容器只能读取本题允许的资料，校验失败不得答题
