## Why

资产可以引用已建档字段和指标。新资产及其新依赖经分别提交会让引用和审核分离，也无法按一个单元结算和恢复。

## What Changes

- 用统一记录结构区分纯字段包及字段加指标包，并保留单资产创建入口。
- 所有者在同一次审阅中核对拟新增依赖和已存在依赖证据。
- 以一个审批和结算单元发布新资产及新依赖，支持中断续做和冲突诊断。

## Capabilities

### New Capabilities

- `asset-dependency-import` 规定资产与新依赖联合建档。

### Modified Capabilities

无。

## Impact

联合建档输入、记录 schema、目录投影与多文件恢复、全页导入预览和审阅。
