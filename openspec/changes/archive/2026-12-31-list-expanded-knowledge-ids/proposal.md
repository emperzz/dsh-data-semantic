## Why

主会话委派前常只需定位依赖的稳定 ID。现有展开逐处返回列名、路径和摘要，宽表重复绑定会占用大部分回执。

## What Changes

- 为 get_knowledge 双向展开增加 view=ids，保留范围、未解决项、待结算和分页信息。
- 指引主会话逐项选择授权目标，沿用显式 updates。

## Capabilities

### Modified Capabilities

- `assistant-knowledge-discovery` 紧凑定位和回执边界。

## Impact

扩展只读展开和建设指引。无新工具、委派参数或授权方式。
