## MODIFIED Requirements

### Requirement: 已发布知识按查询依赖读取

已发布知识检索和按 ID 读取 SHALL 只读取所需类型、校验依赖和关联提示所需的变更，保留目标诊断和外部修改可见性。变更查询、完整校验及写入 SHALL 继续检查所需的变更及关联对象。

#### Scenario: 分类型读取

- **WHEN** 助手读取字段、领域卡、指标或资产
- **THEN** 按 ID 读字段只需字段，领域卡只需领域卡，指标同时检查字段，资产同时检查字段、指标和资产间引用。每次查询额外扫描变更目录至多一次

#### Scenario: 字段绑定与错误

- **WHEN** 助手检索字段或批量解析列名
- **THEN** 同次读取关联资产及其校验依赖，保留绑定证据与读取错误，整批共用一次变更读取

#### Scenario: 目录被外部修改

- **WHEN** 连续两次按 ID 查询之间发生外部编辑、重复 ID、名称冲突、文件命名错误、引用失效、目标 YAML 损坏或读取失败
- **THEN** 后次读取当前定义或返回可定位诊断，损坏目标不能当作无匹配

## ADDED Requirements

### Requirement: 按目标分页发现开放变更

list_pending_changes SHALL 默认只返回 pending，支持显式 status 为 pending、applying、open（前两者的并集）。kind 与 document_id 可独立使用，组合时必须命中同一对象。每个变更只出现一次，保留原 id、document、状态、已有摘要与可用的 dsh_session_id，以 matched_documents 指出命中对象。

#### Scenario: 新会话仅知道目标

- **WHEN** 资产、字段、领域卡或指标变更在文件写入前或写入后结算前中断
- **THEN** 其他会话无需原变更 ID 即可查到 applying 并按 ID 回读已有快照及 CHANGE_NOT_SETTLED。默认待审不含它，open 包含它，结算后开放查询不再返回它

#### Scenario: 联合包和相关变更

- **WHEN** 查询联合包、血缘挂载、改名或删除的相关对象
- **THEN** 联合包按资产以及待审草稿或实际批准的字段和指标命中，不依赖成员是否已写入，不含已移除草稿和仅引用的既有依赖。血缘按上游及下游成员、改名按新旧 ID、删除按被删身份均可定位原变更
- **AND** 发现查询允许改名新目标尚未安装及改名或删除移走旧目标造成的历史引用暂缺。仍保留恢复冲突诊断，记录损坏、重复 ID、无关引用错误和目录异常不能当作无匹配，完整目录校验保持原样

#### Scenario: 翻过五十条和末页

- **WHEN** 同一筛选有超过 50 条变更，含相同创建时间，调用方按 next_cursor 继续传 cursor
- **THEN** 先筛选，再按 created_at 降序、同时间按 ID 升序。limit 默认为 20，范围 1 到 50。每页带筛选后的 total、是否仍有后页的 truncated 和 next_cursor。空结果及末页的 truncated 为 false，next_cursor 为 null。目录不变时不重不漏

#### Scenario: 失效或错误的游标

- **WHEN** 游标无效、改变状态或目标筛选，或匹配记录在页间增加、删除、内容或状态改变
- **THEN** 返回可定位的参数错误并提示从首页重查。仅更改页大小或无关记录不影响续查

### Requirement: 已落盘对象提示尚未结算

get_knowledge、search_knowledge、resolve_knowledge_fields 和 match_metric SHALL 在命中关联对象时附加轻量 applying_changes，含变更 ID、applying 状态与命中对象，提示按 ID 核实。正常结果保留原数据与顺序。查询 SHALL 只读，不触发审批、撤销、写入、结算或恢复。

#### Scenario: 文件已存在但操作中断

- **WHEN** 读取或检索到待结算对象，或字段解析与派生指标匹配返回相关候选
- **THEN** 可区分实际文件与待结算状态。检索与解析还核对返回的绑定证据，指标匹配核对候选、编辑目标和草稿来源，包括继承条件和原子计算引用的字段。未写入的候选不会伪装成实际对象，仍有目录诊断的目标保留原错误。所有者按原决定完成恢复后再次调用，提示消失，查询本身不改变文件、锁或审计
