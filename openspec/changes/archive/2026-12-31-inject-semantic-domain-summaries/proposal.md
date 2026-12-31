## Why

Semantic 首次请求只知道领域卡文件数。没有关键词时，助手难以发现可能适用的跨对象约定，需要先盘点才能决定读哪张卡。

## What Changes

- 在所有 Semantic 会话（含建设、复核子会话）的首轮和后续轮次自动提供可用领域卡摘要，按稳定 ID 引导按需读取。
- 限制目录长度，区分空、未列全和读取失败。保持原生技能目录、其他预设与知识写入流程不变。

## Capabilities

### Modified Capabilities

- `semantic-workbench` 增加 Semantic 通用领域卡目录。

## Impact

涉及实例服务、Semantic 的 DSH 上下文与对应测试。沿用现有知识盘点与详情接口，无需迁移。
