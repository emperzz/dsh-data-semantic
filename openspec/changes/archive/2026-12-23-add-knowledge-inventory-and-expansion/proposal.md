## Why

旧版 KaggleDBQA 纠错时，主会话为了盘点资产与领域卡做了 14 次关键词搜索，手工整理 179 个列绑定仍漏读 3 个字段。整库维护需要能核对范围的目录和从已知对象出发的关联读取，减少重复扫描、转抄和误判。

## What Changes

- 增加只读 `list_knowledge`，按类型和适用的资产逻辑库列出简要目录，明确总量、范围和后页。
- 为 `get_knowledge` 增加可选展开，按实际列绑定读取字段与指标，按需继续读取指标引用及其计算和筛选字段，保留共享引用的位置。
- 将未读完、缺失、损坏、待结算和游标失效分开表达。主会话、建设批次和只读复核共用读取规则和原授权。
- 更新默认技能与工具指引。支持按词检索、单读和批读。无需兼容历史参数、回执或数据。不改来源授权、预检、提案和审批。SQL、证据与调度不在本批范围。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `assistant-knowledge-discovery` 增加可续查的知识盘点和关联定义读取。
- `managed-assistant-skills` 引导助手按范围选择工具，分清定位、阅读、结算及语义核实。
- `semantic-workbench` 主会话在加载技能前也能按指定范围选择读取工具、识别停止条件。

## Impact

涉及 semantic-core 查询、semantic-plugin 会话工具、Semantic 预设与评测环境维护权限、内置技能、文档和验收。无需新依赖、持久化状态或格式迁移。
