## ADDED Requirements

### Requirement: Show a complete BIRD evaluation across execution batches

工作台 SHALL 在「评测结果」中默认展示最近完成的完整评测，并允许切换历史结果。完整评测 SHALL 覆盖预先确定的完整题集，每题恰有一个原批次正式 EX 判分。抽样评测 SHALL 按已持久化的轮次和题目归属聚合。缺少轮次归属的独立批次只有在能核实完整题集覆盖时 SHALL 作为完整结果。选库准确率、选对库后的 SQL 准确率和端到端准确率 SHALL 沿用批次报告口径，逐题合计分子和分母。独立离线重评 MUST 保持独立。整体结果 SHALL 标明数据集、模型、完成时间、题数和批次数。混用答题指令或评分版本的结果 SHALL 标明版本混用。

工作台 SHALL 单独显示最近开始且尚未完成的轮次的正式判分进度及最近批次入口。选中完整评测后 SHALL 能查看归属批次及逐题记录，切换批次时 SHALL 保持整体结果。结果来源无法读取时 SHALL 标明不可用，其他结果仍可浏览。读取结果 MUST 沿用所有者保护，且不得请求模型或重新判分。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两轮以相同的正式逐题判分覆盖相同题集，其中一轮拆成不同大小的多个批次
- **THEN** 两轮三项准确率的分子和分母分别相同，批次数按实际记录展示
- **AND** 展开任一批次可查看该批次的逐题记录，整体结果继续显示当前所选轮次

#### Scenario: Keep the completed result while the next round is still running

- **WHEN** 上一轮已完整判分，下一轮尚有待处理题或基础设施失败
- **THEN** 整体结果仍默认展示上一轮，当前轮进度只计算正式判分且可以进入最近批次
- **AND** 尚无任何完整评测时，页面明确显示暂无完整评测

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可以核实覆盖完整题集的独立批次、题集范围不可核实的历史批次或出现读取故障的轮次
- **THEN** 前者可作为单批完整评测浏览，范围不可核实的批次仍可经批次列表查看
- **AND** 读取故障有明确反馈，其他结果可继续浏览，单独离线重评不改变原轮成绩

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 操作者已打开整轮成绩，一个早期批次的正式评分记录暂时不可读
- **THEN** 工作台在刷新后标明整体结果不可用，恢复读取后重新显示成绩
