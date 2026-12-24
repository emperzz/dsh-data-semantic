## Why

正式问答缺少明确的业务定义优先级。评测 C 把查阅知识列为可选，现有镜像也未提供资产展开，难以验证助手能否找到并采用维护好的口径。

## What Changes

- 指导 Semantic 按问题核实并复用适用的已发布定义，区分定位、取数、事实核验与业务推断，保留未知和冲突。
- 指导维护者沿用业务语言和必要的来源术语，仅在有实质价值且有依据时修订。
- C 沿用四项只读知识工具，明确绑定与依赖展开，更新独立指令和镜像，验证真实接线与成本。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `semantic-workbench` 增加只读业务问答的依据选择与澄清场景。
- `managed-assistant-skills` 补充建模时的语言、限定与证据边界。
- `assistant-knowledge-discovery` 在模型可见的更新参数中说明别名列表及其原值格式。
- `bird-offline-evaluation` 使 C 按正式问答原则使用冻结知识，检验工具和版本。

## Impact

涉及 Semantic 预设、知识工具说明、默认技能、C 答题契约及构建说明。保持知识格式、读写授权、A/B、资料冻结与评分不变。旧 C 执行不能换用新指令续答，不改写历史记录。
