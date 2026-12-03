# 交接说明：add-knowledge-object-workflows

**本变更已交付。** 任务全部完成，验收结果与已知偏差见 [验证记录](verification.md)；为什么这么做见 [设计](design.md)；可观察行为见[增量规格](specs/knowledge-object-workflows/spec.md)。

本文件只保留换机器后容易丢失的两条信息，其余事实不在此重复。

## 独立审阅的来源

后端增量由实施会话派生的独立审阅子代理核对：写锁内的校验与结算顺序、正文与审计快照逐字保留、发布前后中断按首次意图恢复、竞争写入与通用入口覆盖受管记录被拒。审阅结论为通过；浏览器与锁版宿主的真实会话验收随后由主任务完成，见验证记录。

## 不在本变更范围

删除与改名、变更列表按来源筛选、字段唯一性与引用合法性的前端预检、领域卡按名称选择关联、领域卡与指标的模型清单与分区差异，均由路线图后续批次处理，见[阶段 4 交付路线图](../../../../docs/workbench-visual-roadmap.md#执行顺序)。

## 复跑

`npm run typecheck`、`npm test`、`npm run build`、`npm run validate:schema`、`npx openspec validate add-knowledge-object-workflows --strict`，以及需要构建产物与边界的 `SEMANTIC_BROWSER_CHANNEL=msedge npm run test:browser`。命令与前提以 [README](../../../../README.md#验证) 为准。
