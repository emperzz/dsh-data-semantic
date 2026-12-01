
# 阶段 1 验收记录

## 环境与契约来源

2026-12-01 在 Windows 临时目录中复制新项目的源码及锁文件，以 Node.js 24.13.1、npm 11.8.0 执行 `npm ci`。领域包实际加载 Ajv 8.20.0、ajv-formats 3.0.1 和 YAML 2.9.1。OpenSpec 为 1.5.0，项目锁定的 DSH 为 0.2.2-rc.5。知识目录由合成样例构造，领域校验运行时无需启动 DSH。

六份 JSON Schema 与两份模型清单的 Git blob 哈希逐文件等于 Myceloom 提交 `d0d83464a1377380dc2c533cbbbd7dbf6e4b2a91`。另比对了 67 份原样迁入的样例及错误预期文件。指标说明按机器契约写明当前 3.0 以及 1.0、2.0 的兼容分支。[契约说明](../../../packages/semantic-core/schema/README.md)

## 命令及结果

| 命令 | 结果 |
| --- | --- |
| `npm run validate:schema` | 退出 0。资产清单覆盖 40/40，字段清单覆盖 9/9。五类文档的 24 份正例、47 份反例符合预期。 |
| `npm run validate:schema`，临时改错一项反例预期 | 退出 1，报告 `missing-required-field.yaml` 的 `keyword-mismatch`，实际关键字为 `required`。随后还原临时副本。 |
| `npm run validate:catalog -- "./acceptance data/linked"` | 退出 0。五类共 5 份关联文档，零诊断。 |
| `npm run validate:catalog -- "./acceptance data/empty"` | 退出 0，零文档。 |
| `npm run validate:catalog -- "./acceptance data/invalid"` | 退出 1，同时报告 YAML 解析位置 2:1 和变更目标缺失。 |
| `npm run validate:catalog -- "./acceptance data/missing"` | 退出 1，`CATALOG_INPUT` 指向不存在的路径。 |
| `node --test tests/knowledge-contract.test.mjs tests/knowledge-catalog.test.mjs` | 17 项领域测试通过。 |
| `npm run typecheck`、`npm run build` | 均退出 0。 |
| `npm test` | 20/20 通过，包含 17 项领域测试及 3 项 DSH 回归测试。 |
| `openspec validate migrate-knowledge-schema-validation --strict` | 实施前及交付前严格校验通过。 |

## 场景核对

- 五个根契约离线编译成功，拒绝未支持的版本。测试副本破坏跨文件引用后，加载错误指出 schema 文件和引用。候选诊断带类型、来源及文档路径，覆盖缺少必填字段、双重或缺失列绑定、指标版本分支与 pending 携带审阅字段。[契约测试](../../../tests/knowledge-contract.test.mjs)
- 两份模型清单核对了嵌套数组路径及其派生约束。独立修改清单副本后，报告分别列出缺漏和过期路径。[契约测试](../../../tests/knowledge-contract.test.mjs)
- 目录用例覆盖资产与字段身份冲突、悬空绑定、血缘成环、领域卡互引、指标名称归一化和依赖失效传播。读取失败和 YAML 解析错误可与其他文档的诊断同时返回。[目录测试](../../../tests/knowledge-catalog.test.mjs)
- 变更用例覆盖四种记录状态、已存在的待建档目标、应用快照、只含旧 ID 的历史重命名节点及删除历史。解析错误与待恢复诊断可同时返回。校验前后文件集合及逐文件 SHA-256 相同。[目录测试](../../../tests/knowledge-catalog.test.mjs)

## 相对基线的适配

- 契约资源随工作区包加载，目录入口与 CLI 均接收显式 catalog 根。根路径错误返回领域报告，缺省资源子目录视为空。诊断统一携带资源类型、文件及可用的行列或文档路径。
- 资产血缘与卡片关联使用已通过结构和身份检查的目标索引。字段绑定及指标计算继续检查引用目标的有效性。变更记录沿用基线的目标存在性、重命名和历史删除判定。
- 本阶段迁入 Myceloom 固定提交内的证据契约和只读规则。写入、审批应用、附件日志及恢复由后续阶段接入。
