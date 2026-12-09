## ADDED Requirements

### Requirement: Reuse versioned database snapshots across workbench batches

工作台宿主 SHALL 按候选库内容在评测运行目录内发布版本化的只读快照。同一版本的管理批次 SHALL 引用同一套已发布的 11 个候选库。宿主 MUST 校验源数据及共享版本，确保并发请求、重试和宿主重启均使用完整发布的快照。浏览器 SHALL 继续通过登记选项创建批次。

#### Scenario: Share unchanged databases between batches

- **WHEN** 所有者基于同一套候选库创建两个不同题目清单的管理批次
- **THEN** 两个计划绑定同一个共享快照版本，且各自记录所选题及独立结果
- **AND** 运行目录只保留该版本的一份持久数据库文件

#### Scenario: Publish a new version after the source changes

- **WHEN** 已登记源库内容发生变更，且所有者重新预检并创建批次
- **THEN** 新批次绑定对应的新快照版本
- **AND** 历史批次继续使用原版本答题、续跑或重评

#### Scenario: Recover shared snapshot preparation

- **WHEN** 多个批次请求同一新版本，或宿主在该版本发布前后退出
- **THEN** 重试后只发布一个完整版本，批次仅在快照可校验时进入可启动状态
- **AND** 预检与快照准备阶段不请求模型
