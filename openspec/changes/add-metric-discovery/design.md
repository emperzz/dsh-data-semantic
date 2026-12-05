## Context

参考 Myceloom `d0d8346` 的 `MetricEditorPage.tsx`、`DerivedMetricForm.tsx`、`MetricStructure.tsx`、`shared/metrics/catalog-validation.ts` 的 `matchMetricDraft` 和 `match_metric`。对照等价口径、可选择上级、父级与本层条件、共享节点、失效引用和结果列导航。当前工作台的 [`knowledge-object-directory.tsx`](../../../packages/semantic-fullpage/src/knowledge-object-directory.tsx) 已显示直接依赖、反向引用和结果列。领域层已有[依赖图](../../../packages/semantic-core/src/metrics/dependency-graph.ts)和[条件比较](../../../packages/semantic-core/src/metrics/condition-comparison.ts)。

## Decisions

1. 匹配限于合法的当前版本派生口径。基于同一已解析的原子来源和有效条件计算等价及严格包含，沿用目录判重的归一化，将无法证明的条件关系留作无匹配。`OR` 等子组作为整体参与可证明的比较，保持原筛选表达式用于展示和保存。
2. 根据当前草稿和正在编辑的 ID 发起只读匹配，排除自身和会形成环的父级。返回等价指标及可安全采纳的上级，工作台仅使用对应于最新草稿的结果。选择上级前展示有效口径和继承来源；仅当重算可保持原有效条件与合法父级结构时，应用新的父级与剩余本层条件。
3. 结构树沿真实的来源与公式输入边展开，按各条路径呈现共享依赖。详情同时显示直接使用关系和资产结果列。可以展示由口径关系推断的归属，样式和文字与已保存的继承关系有区别。无效边以路径定位，其余分支可继续展开。
4. 匹配结果是当前目录的只读提示。创建与更新继续走已有校验、冲突和审计入口。保存发现更近提交的等价指标时，保留当前草稿和跳转选项。

## Alternatives considered

1. 仅按指标名、SQL 文本或父级 ID 列表判断会漏掉异名、不同父级顺序与同义外层条件。基于现行依赖图和有效条件可使查询与保存的判断一致。
2. 自动替换父级会改变草稿并决定其未来随哪条口径变化。显式选择加预览可让用户保留手填条件或确认继承。
3. 只显示扁平依赖会失去公式位置与共享依赖的上下文。把推断归属也作为已保存树边会误报依赖。分别显示实际结构、使用关系和推断结果可保留它们的含义。
4. 将查到的同口径结果作为保存授权会产生查询与写入的竞态。沿用保存时的目录级校验仍能阻止并发重复。
