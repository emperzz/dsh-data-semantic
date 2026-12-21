## MODIFIED Requirements

### Requirement: Configure BIRD evaluation from the workbench

仅 BIRD Dev 评测工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能查看受管 BIRD Dev 就绪情况，并通过宿主 DSH 模型目录选取已配置的模型。宿主和 Worker MUST 从本检出的受管目录解析题集、候选库与说明，不采纳历史路径。宿主 MUST 在保存前校验题集、库覆盖和所选模型路由，并显示题数和候选库数。设置接口 MUST 仅接收模型选项的标识，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在尚无登记文件的评测实例中使用已就绪的受管 BIRD Dev 并选择可解析的 DSH 模型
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
