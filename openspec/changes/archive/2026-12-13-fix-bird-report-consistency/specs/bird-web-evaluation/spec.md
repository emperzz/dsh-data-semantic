## ADDED Requirements

### Requirement: Keep refreshed BIRD reports consistent with verified evidence

工作台 SHALL 区分主动刷新的新观测与此前的在途读取。同一观测下等价的重叠读取 MUST 继续共享。已确认失效的来源 SHALL 立即退出总览、分组、统计、证据、回放和相关操作。更早的读取不得重新启用该来源。

#### Scenario: Refresh while a previous observation is pending

- **WHEN** 旧总览仍在读取，已展开题的执行记录失效，操作者再次主动刷新
- **THEN** 新刷新可获得新的受检观测。详情确认执行不可用时排除该执行，迟到的旧总览不会复活其成绩。恢复原记录后新的核验可使其重新可用
- **AND** 等价并发报告仍共享读取，一个客户端取消不破坏其他客户端

#### Scenario: Revoke a parent while the round and evidence are stale

- **WHEN** 整轮及详情读取临时失败，批次列表已证实其中的父题单不可用
- **THEN** 移除该批双方的成绩、题号、详情、回放和操作，保留实际分配缺口和其他可核实批次。仅恢复列表不会恢复旧证据
- **AND** 单纯临时故障继续保留并标记同范围上次结果，401 或 403 清除受保护内容

#### Scenario: Return from another view after a source fails verification

- **WHEN** 整轮、单批、执行报告或题目已确认某执行失效，先前读取的目录或其他范围报告仍在途中
- **THEN** 返回原范围必须重新核验，迟到的目录不得回填已失效的完成时间。未取得新的有效报告前不提供该执行的继续或重评操作，其他来源和未冻结批次的准备恢复不受影响

### Requirement: Verify the entire execution before serving one BIRD question

单题查询 MUST 遵从总览的执行级来源和判分完整性核验。整批检查 SHALL 在报告 worker 中完成，详情只投影和返回请求的那一题。不得依赖先前是否打开过总览。

#### Scenario: Refuse an adjacent question on a damaged execution

- **WHEN** 两侧均有成绩，一侧某题正式状态与当前 EX 矛盾或丢失应有记录
- **THEN** 该执行的本题和相邻题都不能取得详情，另一策略可读，恢复后同一读取器可重新取得目标题。合法的当前 EX 为空而原版有效的记录仍可读
- **AND** 准备中或准备失败的执行即使已有磁盘记录也不提供报告、对照或证据

### Requirement: Keep BIRD group coverage available without readable summaries

进入整轮或冻结批次 SHALL 可直接选择分组，即使没有执行或没有可读摘要。原生说明查阅 SHALL 按具备能力的每个对照侧分别提供，相关预检失败信息不得误指另一策略。

#### Scenario: Enter an empty or wholly unreadable scope

- **WHEN** 首次查看零执行、部分未分配或没有可读摘要的范围
- **THEN** 保留未运行或来源故障提示和可核实的冻结题号。按实际范围列出缺口，不虚构题目、分数、判分分母、净变化或成本。选择分组不发起额外请求或操作
- **AND** 抽样批次的分配凭据失效时，零执行总览也不得提供冻结题号或策略创建入口。准备中的批次按未冻结列示

#### Scenario: Distinguish two description-capable sides

- **WHEN** 隔离夹具中对照双方均可查阅说明且同一题查阅状态不同
- **THEN** 能按任一侧的实际查阅情况独立分组。生产仍只提供 A 和 B，原有 B 查阅入口继续可用
