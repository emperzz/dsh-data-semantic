## ADDED Requirements

### Requirement: 工作台业务会话路由

工作台 SHALL 提供明确的新建 Semantic 入口，以 Semantic 为新业务会话默认值，保持原生全局默认和选择器行为。

#### Scenario: 新建与展开

- **WHEN** 用户新建 Semantic、发起提案或在没有主会话时展开
- **THEN** 默认创建 Semantic，已有会话的草稿、附件和工作台表单保留

#### Scenario: 延续原生选择

- **WHEN** 用户从侧栏 New session、选择原生模式、展开收起已有会话、刷新或打开来源会话
- **THEN** 尊重原生默认或用户所选模式，继续已有会话时保留 ID，来源按原 ID 打开，BIRD 归档回放保持只读

#### Scenario: 无主会话时的显式模式选择

- **WHEN** 用户在无主会话时通过 DSH 选择器暂存模式，随后从工作台发起业务会话
- **THEN** 宿主将该选择应用于下一空白会话，工作台不强制切回默认模式，用户可以在发送前确认当前模式

#### Scenario: 跨业务会话保留原生附件

- **WHEN** 在带有文字和未发送附件的 Standard 上新建 Semantic 或打开来源会话，再从侧栏回到 Standard
- **THEN** 同一页面内原会话仍有原文字与附件，新会话不接收原会话的草稿
