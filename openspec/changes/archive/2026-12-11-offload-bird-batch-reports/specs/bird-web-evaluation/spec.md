## ADDED Requirements

### Requirement: Read BIRD batch reports without blocking the host

工作台 SHALL 在 DSH 宿主主线程之外执行单批报告的整批文件检查、读取、解析和报告生成。单批报告 SHALL 沿用既有授权、文件校验、评分口径、响应字段和错误语义。

#### Scenario: Respond to independent requests while a batch report is being read

- **WHEN** 已授权操作者发起单批报告读取，并通过独立连接读取资产列表
- **THEN** 资产列表可在报告读取期间正常返回

#### Scenario: Share one in-flight read for equivalent requests

- **WHEN** 同一实例收到同一批次且报告上下文相同的重叠请求
- **THEN** 请求共享一次整批读取并得到同一报告
- **AND** 一个页面断开时，其他请求仍可取得报告

#### Scenario: Read freshly published data after success or failure

- **WHEN** 上一次整批读取成功或失败后，操作者重新请求同一批次的报告
- **THEN** 工作台发起新的整批读取，并返回当前落盘状态或既有安全错误
