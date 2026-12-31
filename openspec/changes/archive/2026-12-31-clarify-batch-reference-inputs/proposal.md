## Why

独立预检和引用提交对 key 的要求不同。声明生成时替换了原始条目，丢掉省键提示，容易导致重抄和错配。

## What Changes

- 精简最终模型可见的独立条目声明，明确预检必填键、引用默认键、原键匹配和删除例外。
- 同步默认提案指引，核对实际宿主发送的 Schema 和工具行为。

## Capabilities

### Modified Capabilities

- `assistant-knowledge-discovery` 预检与提交的引用参数声明。

## Impact

仅涉及工具声明、指引和回归。维持现有引用解析、批次身份、审批和重试。
