## ADDED Requirements

### Requirement: Preview and create a fixed BIRD batch

工作台 SHALL 让所有者从宿主预配置的数据集和模型选择有序题号。在创建前 SHALL 展示题数和可发现候选库数，在冻结批次后 SHALL 提供单独的模型启动动作。创建与验证 MUST 不请求模型。浏览器 MUST NOT 提供宿主路径、模型接口地址、镜像或凭据。

#### Scenario: Prepare two questions across different databases

- **WHEN** 所有者选择已配置的 BIRD Dev 和模型，并按指定顺序选择两个不同目标库的有效题号
- **THEN** 预检显示 2 题和 11 个候选库，创建后出现固定顺序的批次和可显式启动的入口
- **AND** 在显式启动前模型请求数为零

#### Scenario: Reject invalid, stale or unconfigured inputs

- **WHEN** 题号为空、重复、越界或数据集不完整，或者模型、数据集或预检内容已失效
- **THEN** 宿主报告可理解的错误，且不会产生可启动的无效批次或请求模型
- **AND** 浏览已有结果仍可用

### Requirement: Run managed BIRD batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。同一批次的 Web 与 CLI 写入 MUST 共用单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到所选题干、固定指令和约定的 SQLite 工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或 CLI 已持有该批次写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一批次在任意时刻只有一个写者

### Requirement: Recover tasks from durable state and recorded checkpoints

宿主 SHALL 在重启后显示已保存的批次、控制状态与可恢复的中断信息。涉及模型的中断任务 SHALL 等待所有者显式继续。恢复 SHALL 使用批次现有的发布边界和尝试记录。基础设施失败 MUST 与答错区分。

#### Scenario: Resume after a host exit with saved work

- **WHEN** 宿主在答题中、在发布预测后或在发布评分时退出并重新启动
- **THEN** 可重新打开同一批次，看到真实的已发布记录和仍待处理的工作
- **AND** 继续时优先恢复完整评分或补评已保存预测，只有无已保存预测的待答题可以创建新的答题尝试

#### Scenario: Block unsafe resume and report infrastructure failure

- **WHEN** 续跑遇到外部写者、无法确认旧答题容器已停止、模型故障或不匹配的批次运行契约或快照
- **THEN** 页面显示等待或失败原因，保留原有工作与可审计尝试
- **AND** 不会把基础设施失败计作答错，也不会放行不安全的模型答题

### Requirement: Regrade saved predictions from the web without a model

工作台 SHALL 提供独立的离线重评动作，使用该操作选定的已保存预测和原快照生成来源可追溯的新评分记录。原批次 MUST 保持原样。离线重评 MUST 不访问模型服务、模型凭据或答题容器。

#### Scenario: Regrade a partial batch with the model offline

- **WHEN** 原始题集与模型均不可用，但可读取原位批次快照及已保存预测
- **THEN** 所有者可重评已保存的子集，包括保存了无效提交的题和待补评分的题
- **AND** 工作台显示独立结果及来源，后续预测不会进入本次重评

#### Scenario: Refuse empty or invalid regrade inputs

- **WHEN** 批次没有任何已保存预测，或原快照不再匹配保存的映射和指纹
- **THEN** 返回可辨认的错误，原批次及已发布的离线重评保持原样
