## ADDED Requirements

### Requirement: Workbench regrade with column projection

工作台 SHALL 使用列映射口径发布新判定，展示当前判定和原版 BIRD EX。所有者 SHALL 能发起批次错题修正，受理时只选取保存了预测、尚未使用当前评分规则且 EX 为零的题。新版评分可用时，批次、逐题和整轮查询使用修正后的判定。

#### Scenario: Review corrected judgments

- **WHEN** 所有者重评已有正式错题
- **THEN** 在离线重评页看到独立重评，在查看结果页看到修正后的判定和原版 BIRD EX
- **AND** 已按当前规则评分的题、已正确题、未评分题和缺少预测的题不进入这次错题重评

#### Scenario: Read regrades with different scoring versions

- **WHEN** 整轮的最新离线重评使用不同评分口径
- **THEN** 报告提示混合口径并标明各题评分口径

## MODIFIED Requirements

### Requirement: Regrade saved predictions from the web without a model

工作台 SHALL 提供独立的离线重评动作，使用该操作选定的已保存预测和原快照生成来源可追溯的新评分记录。常规重评保留原批次。显式的错题修正使用独立重评结果发布当前判定，并保留预测、快照与原版判分。离线重评 MUST 不访问模型服务、模型凭据或答题容器。

#### Scenario: Regrade a partial batch with the model offline

- **WHEN** 原始题集与模型均不可用，但可读取原位批次快照及已保存预测
- **THEN** 所有者可重评已保存的子集，包括保存了无效提交的题和待补评分的题
- **AND** 工作台显示独立结果及来源，后续预测不会进入本次重评

#### Scenario: Refuse empty or invalid regrade inputs

- **WHEN** 批次没有任何已保存预测，或原快照不再匹配保存的映射和指纹
- **THEN** 返回可辨认的错误，原批次及已发布的离线重评保持原样

### Requirement: Reuse versioned database snapshots across workbench batches

工作台宿主 SHALL 按候选库内容在评测运行目录内发布版本化的只读快照。同一版本的管理批次 SHALL 引用同一套已发布的 11 个候选库。宿主 MUST 校验源数据及共享版本，确保并发请求、重试和宿主重启均使用完整发布的快照。浏览器 SHALL 继续通过登记选项创建批次。

#### Scenario: Share unchanged databases between batches

- **WHEN** 所有者基于同一套候选库创建两个不同题目清单的管理批次
- **THEN** 两个计划绑定同一个共享快照版本，且各自记录所选题及独立结果
- **AND** 运行目录只保留该版本的一份持久数据库文件

#### Scenario: Publish a new version after the source changes

- **WHEN** 已登记源库内容发生变更，且所有者重新预检并创建批次
- **THEN** 新批次绑定对应的新快照版本
- **AND** 历史批次在答题、续跑和重评时继续使用原数据库快照版本

#### Scenario: Recover shared snapshot preparation

- **WHEN** 多个批次请求同一新版本，或宿主在该版本发布前后退出
- **THEN** 重试后只发布一个完整版本，批次仅在快照可校验时进入可启动状态
- **AND** 预检与快照准备阶段不请求模型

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
- **AND** 选择批次可查看该批各次重评记录，常规离线重评保留当前判定，显式错题修正发布更新后的当前判定
