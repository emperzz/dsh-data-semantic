## ADDED Requirements

### Requirement: Configure BIRD evaluation from the workbench

工作台 SHALL 在评测未配置时显示「评测设置」。只有 DSH 实例所有者 SHALL 能读取和保存设置。所有者 SHALL 能指定宿主 BIRD 题集及候选数据库目录，并选择宿主已登记的模型或内置模型预设。宿主 MUST 在保存前校验题集和库覆盖情况及所选模型的凭据，并显示题数和候选库数。设置接口 MUST 使用可信模型地址和凭据的既定绑定，响应不得披露凭据值，保存过程不得调用模型。

#### Scenario: Configure a fresh instance through the browser

- **WHEN** 所有者在没有评测环境变量和登记文件的实例中填入有效的宿主题集、候选库目录并选择具有可用凭据的模型
- **THEN** 保存显示题数和库数，运行模型页面立即出现相应选择，且宿主重启后仍可读取
- **AND** 此时上游模型请求数为零

#### Scenario: Reject invalid or concurrently changed settings

- **WHEN** 请求来自未授权浏览器，或使用无效路径、缺失或损坏的数据库、不可用凭据、额外模型地址或过期设置版本
- **THEN** 宿主拒绝保存并保留原登记、已发布批次和报告

#### Scenario: Save settings alongside an existing registry

- **WHEN** 所有者在显式宿主登记的实例保存 Web 数据集和选定模型
- **THEN** 原 CLI 登记、原有数据集和模型、运行目录与已冻结的批次仍可使用

#### Scenario: Retry after an unavailable run directory

- **WHEN** 评测运行目录不可用导致设置无法启用，随后宿主目录恢复可写且用户重试
- **THEN** 首次失败会说明原因，重试保存后可以立即预检并创建批次

## MODIFIED Requirements

### Requirement: Preview and create a fixed BIRD batch

工作台 SHALL 让所有者从已登记的数据集和模型选择有序题号。在创建前 SHALL 展示题数和可发现候选库数，在冻结批次后 SHALL 提供单独的模型启动动作。创建与验证 MUST 不请求模型。批次操作接口 MUST NOT 接收宿主路径、模型接口地址、镜像或凭据。

#### Scenario: Prepare two questions across different databases

- **WHEN** 所有者选择已配置的 BIRD Dev 和模型，并按指定顺序选择两个不同目标库的有效题号
- **THEN** 预检显示 2 题和 11 个候选库，创建后出现固定顺序的批次和可显式启动的入口
- **AND** 在显式启动前模型请求数为零

#### Scenario: Reject invalid, stale or unconfigured inputs

- **WHEN** 题号为空、重复、越界或数据集不完整，或者模型、数据集或预检内容已失效
- **THEN** 宿主报告可理解的错误，且不会产生可启动的无效批次或请求模型
- **AND** 浏览已有结果仍可用
