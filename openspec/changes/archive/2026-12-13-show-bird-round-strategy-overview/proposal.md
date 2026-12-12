## Why

整轮结果按执行策略分成多个入口。同一轮只跑过 B、不同批次覆盖不同策略或已有多轮时，操作者难以确认比较范围，也容易把不同题目的准确率之差误认为同题变化。

## What Changes

- 「查看结果」按轮次或独立全量固定批次选择，首先并列展示 A 和 B 的正式成绩、缺口与用量。
- 对同一冻结批次内的同题判定进行配对，跨批汇总两种口径的同题变化、不可比原因和双方均正确时的成本。
- 从轮次定位批次、策略、分类与题目，沿用现有控制、证据、回放和独立重评。

## Capabilities

### Modified Capabilities

- `bird-web-evaluation` 调整整轮入口、成绩汇总、比较、下钻和刷新。

## Impact

涉及 semantic-plugin 只读报告、semantic-eval 共用统计、semantic-fullpage 评测页面与验收用例。保持离线评分、管理目录和执行发布契约。阶段边界见[路线图](../../../../docs/bird-web-evaluation-roadmap.md)。
