## Why

工作台能比较基础工具、原生说明和题目提示，但本地维护的 Semantic 知识只能通过独立实验用于答题，无法直接在同一批次复核其使用和效果。

## What Changes

- 新增内置 D，使用实例已发布的 Semantic 知识，在同一候选库快照上独立答题。
- 支持单批、整轮预检和确认、按版本续跑、逐题查阅证据、配对比较与重评。
- 首次确认新增 D 时允许现行 A/B/C 控制库保存 D，保留已有记录。更旧及损坏的库继续拒绝。

## Capabilities

### Modified Capabilities

- `bird-offline-evaluation` 受限答题与知识快照
- `bird-web-evaluation` 策略调度、预检、报告和控制库

## Impact

影响评测 Worker、受限镜像、控制库与工作台。新镜像从已有基础镜像构建，知识不写进镜像。原有 A/B/C 的答题输入、评分规则和镜像保持可用。
