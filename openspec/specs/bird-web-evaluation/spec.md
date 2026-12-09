# bird-web-evaluation Specification

## Purpose

让 DSH 实例所有者在语义工作台查看原位 BIRD 批次的已发布进度、报告和逐题诊断，保留与离线 Dashboard 一致的统计口径。

## Requirements

### Requirement: Browse approved BIRD batches at their original locations

「语义工作台 → 评测」 SHALL 列出宿主明确登记的 BIRD CLI 批次，并以稳定的批次 ID 在原位置读取已发布记录。列表和详情 MUST 受 DSH 所有者认证保护。浏览器 SHALL 只提交批次 ID 和受校验的题号或筛选条件。读取 SHALL 不改动批次文件，也不触发答题、评分或离线重评。

#### Scenario: Open an old CLI batch outside the workbench home

- **WHEN** 所有者在宿主登记一个位于其他目录、含已发布批次计划的 CLI 批次并打开「评测」
- **THEN** 可用稳定 ID 找到批次，查看原有进度及逐题结果
- **AND** 刷新、关闭并重新进入页面后仍可从列表找到该批次，原始快照路径及记录保持原样

#### Scenario: Refuse requests outside the operator boundary

- **WHEN** 未认证浏览器或非所有者身份访问评测接口，或所有者请求未登记的 ID、直接路径、路径穿越或已换成链接的批次记录
- **THEN** 宿主拒绝请求，且不披露路径、参考答案、轨迹、凭据或未授权批次的存在

#### Scenario: Handle absence and incompatible records

- **WHEN** 实例尚未配置评测、没有登记批次，或某个已登记批次缺失、尚未发布或格式无法读取
- **THEN** 页面区分该状态并给出可理解的反馈，其他可用批次仍可浏览
- **AND** 已移动的旧批次不会被自动迁移或重绑发现 ID

### Requirement: Display current BIRD progress and question diagnostics

工作台 SHALL 复用 BIRD 批次报告的指标定义和逐题判定，显示计划数、已发布数、有 EX 数、未完成数和基础设施失败数。三项准确率 SHALL 显示分子、分母及零分母状态。操作者 SHALL 能按目标库、难度、判定和失败原因筛选，展开题干、预测与目标库、预测与参考 SQL、尝试、工具轨迹、诊断及已有用量。

#### Scenario: Observe progress while a CLI batch runs

- **WHEN** 操作者打开已有批次，CLI 先后发布一题预测与评分
- **THEN** 页面在刷新后逐步显示已保存的预测与已发布评分，未完成题及无 EX 的基础设施失败可与答错区分
- **AND** 未结束的尝试显示其记录状态，只有持有可信运行状态时才显示正在执行

#### Scenario: Match the offline Dashboard on mixed outcomes

- **WHEN** 同一批次含选错库、选对库但 SQL 错误、基础设施失败、未完成或缺失用量
- **THEN** 页面与同一观察点的静态 Dashboard 口径一致，并在无准确率或用量时明确显示缺失
- **AND** 多项筛选取交集，展开记录以文本呈现 SQL 和轨迹，无匹配时显示空态

#### Scenario: Restore the selected report after a transient failure

- **WHEN** 在已选批次上刷新临时失败，之后宿主恢复可读
- **THEN** 页面标示上次数据已过时，恢复后更新当前批次并保留适用的筛选和详情选择
- **AND** 认证失效时清除受保护的详情
