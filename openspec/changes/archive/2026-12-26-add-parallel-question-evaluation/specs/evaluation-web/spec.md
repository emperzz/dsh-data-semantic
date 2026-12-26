## MODIFIED Requirements

### Requirement: Configure evaluation from the workbench

仅独立评测工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能查看当前受管数据集的就绪情况，并通过宿主 DSH 模型目录选取已配置的模型。宿主和 Worker MUST 从本检出的受管目录解析题集、候选库与说明，不采纳历史路径。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收设置版本、模型选项标识和可选的并行题数，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在尚无登记文件的评测实例中使用已就绪的受管数据集并选择可解析的 DSH 模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或传入自选路径、资源未就绪、缺失或损坏的数据库、无效模型路由、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在已有本环境登记的评测实例保存选定模型
- **THEN** 保留本环境已有的现行模型登记和固定运行目录，拒绝跨环境运行根

#### Scenario: Match only current DSH registrations

- **WHEN** 选择与现行登记提供商和模型相同的 DSH 路由
- **THEN** 复用该登记 ID 和配对的每批题数。新路由使用其自身的 DSH 标识
- **AND** 非 DSH 模型登记必须拒绝，不继承或覆盖原模型

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

#### Scenario: 正式宿主已有旧登记

- **WHEN** 正式工作台启动时存在旧登记、环境变量覆盖或历史任务
- **THEN** 显示评测环境和数据集管理入口，不提供批次、报告和设置的读写服务，不创建评测后台或恢复旧任务，保留历史文件

#### Scenario: 保存环境的并行题数

- **WHEN** 所有者设置并行题数
- **THEN** 仅允许 1 至 8 的整数，未配置为 1，非法值拒绝保存，重启保留设置
- **AND** 单批与整轮在各策略作业实际开始或继续时读取设置，运行中不动态改变上限

### Requirement: Run managed batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。每个执行的写入 MUST 满足单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到对应策略允许的单题消息、固定指令和约定的工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 并行题数为 1 且第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或另一进程已持有该执行写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一执行在任意时刻只有一个写者

#### Scenario: 多题在途时暂停

- **WHEN** 多题正在运行，所有者查看进度并暂停单批或整轮
- **THEN** 单批和整轮批次进度显示正在处理的题号，整轮计划只在活动作业上显示对应题号，暂停受理后不再领取新题，已领取题可独立完成，全部收尾后才结算
- **AND** 每题只清理自身容器。中断后须显式继续，重发模型请求前逐一核验并清理该执行的残留容器，不能确认时阻止新请求。即使答题也发生故障，作业仍优先提示未能确认容器停止
