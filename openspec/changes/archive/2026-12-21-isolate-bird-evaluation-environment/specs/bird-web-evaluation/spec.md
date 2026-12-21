## MODIFIED Requirements

### Requirement: Configure BIRD evaluation from the workbench

仅 BIRD Dev 评测工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能指定宿主 BIRD 题集及候选数据库目录，并通过宿主 DSH 模型目录选取已配置的模型。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收模型选项的标识，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在尚无登记文件的评测实例中填入有效的宿主题集、候选库目录并选择可解析的 DSH 模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或使用无效路径、缺失或损坏的数据库、无效模型路由、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在已有本环境登记的评测实例保存 Web 数据集和选定模型
- **THEN** 保留本环境已有的现行登记配对和固定运行目录，拒绝跨环境运行根

#### Scenario: Match only current DSH registrations

- **WHEN** 选择与现行登记提供商和模型相同的 DSH 路由
- **THEN** 复用该登记 ID 和配对的每批题数。新路由使用其自身的 DSH 标识
- **AND** 非 DSH 模型登记必须拒绝，不继承或覆盖原模型

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

#### Scenario: 正式宿主已有旧登记

- **WHEN** 正式工作台启动时存在旧登记、环境变量覆盖或历史任务
- **THEN** 不显示评测入口，不提供评测读写服务，不创建评测后台或恢复旧任务，保留历史文件

### Requirement: Schedule and compare Semantic strategy D

BIRD Dev 评测工作台 SHALL 提供单批和整轮 D 预检、确认、暂停、继续、重评和与 A、B、C 的同题对照。资料凭单、模型、镜像和策略 MUST 一致，沿用单策略唯一性、显式确认、回执与题间恢复边界。

#### Scenario: Preview and confirm D

- **WHEN** 所有者从冻结批次或整轮选择 D
- **THEN** 展示本实例已发布知识的版本、各类数量、可见范围和阻塞原因。不得接受用户提交的目录或与 B、C 互换凭单，预检不会调用模型。单批确认时再次核实原批次的候选库快照，快照缺失或不一致时不得受理或扩展控制库
- **AND** 合法 A/B/C 控制库只在首次确认新增 D 的同一事务中扩展策略约束并完整保留已有数据，失败回滚。更旧或结构损坏的库仍只读拒绝

#### Scenario: Compare Semantic reads

- **WHEN** 查看 D 汇总、同题对照、分组或逐题尝试
- **THEN** 独立显示 D 的成绩、成本、知识版本与查阅统计。可区分已送达的检索命中与完整定义、无有效结果、未确认送达、未调用和轨迹未知
- **AND** 原生说明查阅与知识查阅按对应策略分别展示，按题去重，查阅不代表 SQL 一定采纳了知识。回执缺失、类型或对象与请求不一致时标记未知

#### Scenario: 原始数据基线和追加 D

- **WHEN** 本环境知识为空或 D 绑定缺失、错绑、不可核实
- **THEN** A、B、C 仍能在完整 11 库上按各自资料契约运行，不读取知识。单批及整轮新增 D 均受阻，MUST NOT 回退至其他目录
- **AND** 本环境发布知识后可以向同一冻结批次追加 D，确认时核验版本，已有 D 的恢复、重评与同题比较使用原冻结资料
