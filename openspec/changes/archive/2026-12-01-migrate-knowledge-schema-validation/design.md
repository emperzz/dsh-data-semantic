# 阶段 1 设计

## 契约来源与采用范围

基线为 Myceloom 提交 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91`。采用提交内的六份 JSON Schema、两个模型清单、共享类型、校验实现及配套用例。按机器契约和校验器核对版本。源工作树另有未提交的 `evidence[].attachment` 扩展，本批使用提交内的证据契约；涉及 DSH 材料身份的扩展在提案阶段按需要另行设计。

| 资源 | 基线与迁入要点 |
| --- | --- |
| common、data-asset、field | JSON Schema 2020-12；保留逻辑 `$id` 和跨文件 `$ref`。资产、字段版本 4.1。保留身份、可缺省字段、字段与指标的列绑定规则 |
| domain、metric | 领域卡版本 1.0。指标当前版本 3.0，校验器仍识别 1.0、2.0 的各自契约；用合成样例验证版本分支 |
| change | 版本 1.0；保留来源、操作、状态、提案、审阅及应用快照之间的约束。目录校验可报告未结算记录 |
| model、field-model | 从清单加载分组、标签及说明，从 schema 推导字段约束；校验嵌套与数组路径的覆盖差异 |

## 包、输入与结果

建议在现有 npm workspaces 中建立 `packages/semantic-core`，在包内保存 `schema/` 和验证入口。复用 Myceloom 的 `shared/validation`、`shared/catalog/validate-catalog.ts` 及 fields、metrics、domain、changes 下对应的规则和测试。只迁入所需类型和校验依赖，沿用 Ajv 2020、ajv-formats 与 YAML 解析器。领域包可由 Node 直接使用；阶段 2 的仓储和阶段 3 的提案入口均调用这个包。

源校验器从同一个 repoRoot 找 schema 和 catalog。本批将两者解耦，契约资源随包定位，目录入口接收显式 catalog 根。在全新的临时目录中放入 assets、fields、metrics、domain、changes 合成文件即可验证；已存在的空目录产生零文档报告，路径拼错或不可读应返回输入错误。

提供三种库操作：加载契约与模型清单、按种类校验内存中的候选文档、只读校验给定目录。CLI 使用同一实现。诊断保留资源种类、输入位置、可用的文档路径以及 schema 关键字或领域规则码；YAML 错误有解析位置时保留行列。跨文档验证先建立索引并验证被引用对象，再核对引用。扫描时收集独立错误，失败结果也可供调用方处理。

## 交付与边界

先以 schema 编译及模型覆盖建立基线，再迁入候选文档和跨文档规则，最后接入根 npm 脚本 `validate:schema`、`validate:catalog -- <catalog-root>`。从新项目目录运行全部验收，用临时数据校验成功与失败两条路径。保留阶段 0 的宿主回归测试；本阶段的校验本身可在没有 DSH 进程时运行。

通过校验只表示输入满足契约。建档、持久化、审批和中断恢复分别由后续批次接入。对于 `applying` 等需要恢复的状态，本批只读报告异常。
