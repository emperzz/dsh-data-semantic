## MODIFIED Requirements

### Requirement: Configure BIRD evaluation from the workbench

工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能指定宿主 BIRD 题集及候选数据库目录，并通过宿主 DSH 模型目录选取已配置的模型。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收模型选项的标识，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在没有评测环境变量和登记文件的实例中填入有效的宿主题集、候选库目录并选择可解析的 DSH 模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或使用无效路径、缺失或损坏的数据库、无效模型路由、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在显式宿主登记的实例保存 Web 数据集和选定模型
- **THEN** 已有的外部批次登记与运行目录仍可使用

#### Scenario: Replace a retired model and preserve an identified sampling pair

- **WHEN** 所有者为原题集与候选库选择 DSH 模型，且原选定配对可由已保存的设置或唯一登记确定
- **THEN** 复用对应的评测登记 ID，沿用已保存的每批题数，并从登记移除旧供应商配置
- **AND** 新批次使用所选 DSH 模型的调用绑定

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

### Requirement: Display current BIRD progress and question diagnostics

工作台 SHALL 复用 BIRD 批次报告的指标定义和逐题判定，显示计划数、已发布数、有 EX 数、未完成数和基础设施失败数。三项准确率 SHALL 显示分子、分母及零分母状态。操作者 SHALL 能按目标库、难度、判定和失败原因筛选，展开题干、预测与目标库、预测与参考 SQL、尝试、工具轨迹、诊断及已有用量。

#### Scenario: Observe progress while a batch runs

- **WHEN** 操作者打开工作台正在运行的批次，宿主先后发布一题预测与评分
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

### Requirement: Run managed BIRD batches independently of the browser

宿主 SHALL 持久受理启动、暂停与继续操作。已受理运行 SHALL 脱离浏览器连接，在题目边界响应暂停。批次写入 MUST 满足单写者约束。重复命令及并发请求 MUST 不导致额外写者或重复发布评分。每题 MUST 沿用既有受限 DSH 答题与评分契约。

#### Scenario: Follow a run after closing the page

- **WHEN** 所有者启动跨库两题，并在答题开始后关闭浏览器页面
- **THEN** 宿主继续运行，重新进入能找到同一批次、最新进度和各题尝试
- **AND** 每题的答题端拥有各自的新会话和完整只读候选库，模型只收到所选题干、固定指令和约定的 SQLite 工具上下文

#### Scenario: Pause at a question boundary and continue

- **WHEN** 第一题正在执行时接受暂停，并在第一题收尾后继续
- **THEN** 暂停期间不会开始第二题，继续从剩余工作恢复
- **AND** 已完成题的模型请求、预测和已发布评分均不会重做

#### Scenario: Concurrent writers and repeated actions

- **WHEN** 两个客户端同时发起操作、客户端重试同一操作，或另一进程已持有该批次写锁
- **THEN** 同一操作重放返回已有受理结果，冲突可辨认，并且同一批次在任意时刻只有一个写者

## ADDED Requirements

### Requirement: Native DSH model routes for BIRD evaluation

工作台 SHALL 从宿主 DSH 的模型目录提供可选择的模型。新登记使用 DSH 提供商和模型引用。批次 MUST 记录解析后的调用控制与答题镜像，并通过宿主 DSH 模型服务执行调用。答题容器 MUST 保持受限会话和只读候选库，模型凭据 MUST 留在宿主。宿主 SHALL 启动答题容器并处理 DSH 原生模型流。worker MUST 按题请求答题，在收到最终证据后持久化与评分。独立 CLI 提供离线评分、查询、导出与重评。

#### Scenario: DSH configured model drives a new batch

- **WHEN** 实例所有者选中具有显式输出上限的宿主 DSH 模型并创建批次
- **THEN** 评测使用该模型及 DSH 解析的输出上限，容器仅获得答题所需配置和模型流

#### Scenario: Evaluation worker exits while the host answers

- **WHEN** worker 在单题请求尚未结束时退出
- **THEN** 宿主取消该请求，继续时根据已记录的容器身份核验其退出状态
- **AND** 同一批次的已发布预测及评分保持可恢复

#### Scenario: Model call returns a truncated response

- **WHEN** DSH 报告模型输出达到上限
- **THEN** 逐题记录显示可重试的模型故障及原始终止原因

#### Scenario: Retire independently configured model execution

- **WHEN** 操作者尝试用原来的供应商地址、密钥或协议提交模型运行
- **THEN** 工作台仅接受已配置的 DSH 模型引用，离线评分和报告可独立运行
