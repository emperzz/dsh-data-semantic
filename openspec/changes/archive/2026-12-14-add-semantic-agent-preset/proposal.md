## Why

工作台需要可直接用于知识问答和持续维护的原生会话。当前开发身份会带入代码仓库指令和文件修改能力。

## What Changes

- 注册 Semantic，限制默认能力并按需发现技能。
- 增加独立新建入口，区分业务发起、继续当前会话、来源定位与回放。

## Capabilities

### Modified Capabilities

- semantic-workbench：固定身份与能力边界。
- fullpage-asset-workflow：业务会话路由。
- assistant-object-context：无主会话询问的身份与并发保护。

## Impact

涉及全页 profile、客户端与锁版宿主集成测试。保持领域接口、模型选择和全局默认配置。
