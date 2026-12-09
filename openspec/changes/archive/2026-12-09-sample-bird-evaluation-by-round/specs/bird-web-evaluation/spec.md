## ADDED Requirements

### Requirement: Manually run a randomly sampled batch for a BIRD evaluation round

工作台 SHALL 让实例所有者为数据集和模型设置每批题数并手动触发抽样运行。轮次 SHALL 与题集内容、数据库快照及模型配置的组合绑定。宿主 SHALL 在每轮随机排列固定题号集合，按顺序从尚未分配的题目取样。预检 SHALL 显示预计抽样题数及本轮可分配数。宿主 MUST 在收到所有者确认后才创建批次并接受本次启动授权。每批题数的修改 SHALL 自下一次创建生效。

#### Scenario: Run sampled batches with an adjustable question count

- **WHEN** 所有者确认一个有效预检，随后修改每批题数并在原批次完成后手动确认下一批
- **THEN** 首批保留确认时的题号清单及题数，下一批使用修改后的题数并跳过本轮已分配题目
- **AND** 预检阶段模型请求数为零

#### Scenario: Finish a round and start the next one manually

- **WHEN** 题集尺寸为 1,534 且每批题数为 200，所有者依次手动完成本轮
- **THEN** 前七批各 200 题，最后一批 134 题，每个合法题号在本轮仅分配一次
- **AND** 最后一批完整判分后页面显示本轮完成，下次手动确认才创建新的轮次及随机顺序

#### Scenario: Keep evaluation coverage separate by input version and model

- **WHEN** 所有者切换模型、题集版本或数据库快照版本
- **THEN** 新输入使用独立的轮次，原轮次、已分配题及进度仍可查询

### Requirement: Recover and display sampled round progress without duplicate allocation

宿主 SHALL 持久化轮次、随机顺序、批次与题目的归属及命令回执。题号分配和批次受理 MUST 在同一事务中完成。同一轮中尚有未完整判分的批次时，工作台 SHALL 提供回到原批次并使用既有控制操作的入口。页面 SHALL 显示本轮已评测数和总题数、本批已评测数和本批题数。已评测数仅计原批次已发布的正式判分，每题至多计一次。

#### Scenario: Reject conflicting previews and replay the same request safely

- **WHEN** 两个客户端确认基于同一轮次状态的预检，或客户端重放同一确认请求
- **THEN** 不会产生两个同轮未完成批次或重复分配，重放得到原批次回执，过期预检提示重新生成

#### Scenario: Restore allocations and reconcile a partial batch after interruption

- **WHEN** 批次暂停、遇到基础设施故障，或宿主在题目判分后更新进度前退出
- **THEN** 原批次归属与已发布判分可恢复，未完整判分的题随原批次继续
- **AND** 正式判分包含答错，基础设施故障和待评分不增加已评测数，独立离线重评不改变轮次计数
