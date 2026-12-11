## MODIFIED Requirements

### Requirement: Show a complete BIRD evaluation across execution batches

工作台 SHALL 在「查看结果」与「离线重评」复用同一个范围选择框，默认选择整轮。整轮 SHALL 默认指向最近完成的可读评测，无完整评测时可展示正在进行的轮次。页面 SHALL 只呈现所选范围的一份报告，包含进度、准确率与逐题记录。完整评测覆盖预先确定的完整题集，每题恰有一个原批次正式 EX 判分。独立批次只有能核实完整题集覆盖时才可作为整轮。选库准确率、选对库后的 SQL 准确率和端到端准确率 SHALL 沿用批次口径，逐题合计分子和分母。整体报告标明评测标识与进度，混合版本须标明。

整轮正式报告 SHALL 按持久化归属组织逐题记录，并从原批次读取详情。整轮重评报告 SHALL 使用各归属批次最近成功发布的独立重评，每题至多一次。进度 SHALL 以该轮题集总量为分母，准确率 SHALL 使用实际重评结果。选择批次时，离线重评 SHALL 展示该批的重评报告和记录入口。已有单批发起操作仍可用。读取报告 MUST 沿用所有者保护，且不得请求模型或重新判分。读取失败 SHALL 有明确反馈。

#### Scenario: Publish the same scores as one batch and as multiple batches

- **WHEN** 两轮以相同的正式逐题判分覆盖相同题集，其中一轮拆成不同大小的多个批次
- **THEN** 两轮三项准确率的分子和分母分别相同

#### Scenario: Switch between round and batch reports

- **WHEN** 操作者打开查看结果或离线重评，随后切换到一批并返回整轮
- **THEN** 页面依次展示整轮、所选批次、整轮的一份进度、准确率与逐题报告
- **AND** 整轮正式逐题详情可读取原批次记录

#### Scenario: Keep the completed result while the next round is still running

- **WHEN** 上一轮完整判分，下一轮仍在进行
- **THEN** 默认整轮报告仍显示上一轮成绩
- **AND** 首轮未完成时可查看该轮进度以及已分配题目的记录

#### Scenario: Browse independently recorded and unavailable results

- **WHEN** 有可核实覆盖的独立批次、范围不可核实的历史批次或读取故障
- **THEN** 可核实的独立批次可作为整轮，其他批次可从批次入口浏览，读取故障有明确反馈

#### Scenario: Detect an unavailable score in an earlier batch

- **WHEN** 操作者已打开整轮报告，一个早期批次的已发布评分暂时不可读
- **THEN** 工作台在刷新后标明整体结果不可用，恢复读取后重新显示报告

#### Scenario: Aggregate regrades without filling missing coverage

- **WHEN** 一轮的部分批次已有独立重评，其中一批重复重评
- **THEN** 整轮仅汇总各批最近成功的一次，展示题集覆盖和已重评明细
- **AND** 选择批次可查看该批各次重评记录，正式判分不变
