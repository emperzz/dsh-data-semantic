# 语义工作台视觉与审阅体验改进路线图

本文记录阶段 4 全页工作台交付后的一批改进变更。这些变更是**同一次评审的产物**：初版全页工作台的规格只约束功能，未约束任何视觉表现，因此实现出来是功能正确但观感粗糙；评审时对照 Myceloom（基线 `d0d8346`）的界面后，拆出五个可独立验收的变更。

本文面向**分多次会话执行**的场景：每个会话只需要读自己负责的那个变更目录，加上本文的"共享事实"一节即可开工。

## 已定的产品边界

**全页工作台是语义工作台唯一的操作界面。** 阶段 0 到阶段 4 期间并存的两套操作面里，语义插件面板（装进标准 DSH Web 后从原生侧栏打开的那一个）已由 `retire-semantic-panel-client` 变更退役：面板客户端入口、只服务面板的就绪状态接口、面板专用的组件与装配路径都已删除，插件包 `dsh-semantic-plugin` 降级为全页工作台的实现库。

本批五个变更因此只针对全页工作台。变更 1 在退役之前完成，共享样式表的归属不因退役而改变；变更 2 与变更 4 的工件已按退役决定修订，去掉面板形态的规格与任务。

## 变更清单与执行顺序

| 序号 | 变更 | 目录 | 依赖 | 独立验收点 |
| --- | --- | --- | --- | --- |
| 1 | 修复插件面板样式泄漏 | `openspec/changes/archive/2026-12-02-fix-plugin-panel-style-leak` | 无 | 工作台的审阅内容沿用共享视觉样式，差异表与快照块有样式 |
| 2 | 工作台主题与 token | `openspec/changes/align-workbench-theme-tokens` | 1 | 工作台与原生会话在明暗两种模式下共用一套配色 |
| 3 | 分区与字段元数据驱动 | `openspec/changes/derive-asset-sections-from-model` | 1 | 表单按契约六分区渲染，字段标签与说明取自契约 |
| 4 | 审阅交互移植 | `openspec/changes/port-review-interaction-patterns` | 3 | 叶子级差异、分区计数、定位反馈、兄弟冲突并显、批准门控 |
| 5 | 外壳视觉能力对齐 | `openspec/changes/align-fullpage-shell-visuals` | 2 | 可拖拽栏边界、抽屉遮罩、轨道缓动、入口连续性、引导式空态 |

依赖只表示**建议顺序**，不是硬约束。各变更的实现细节里都写了退化路径，可以单独落地。但若要拿到完整收益，按 1 → 2 → 3 → 4 → 5 推进。

变更 4 内部按五个阶段推进（纯函数 → 差异呈现 → 定位反馈 → 兄弟冲突 → 批准门控），每个阶段可独立结束一个会话。变更 5 内部按四个阶段推进（列求解 → 手柄与缓动 → 抽屉与导轨 → 入口与空态）。

## 共享事实

以下是五个变更都会用到的既有事实，集中记录以免每个会话重复调研。

### 客户端入口与宿主入口

| 角色 | 位置 | 说明 |
| --- | --- | --- |
| 客户端入口 | `packages/semantic-fullpage/src/client.tsx` | 唯一的前端入口 |
| 宿主入口 | `packages/semantic-plugin/src/host.ts` | 领域服务、工具与五条审阅接口 |
| 组合入口 | `packages/semantic-fullpage/host.mjs` | 再导出插件宿主入口的 `apply` |

语义插件面板的客户端入口已退役，`dsh-semantic-plugin` 不再是可独立安装的 bundle。全页 profile 的 `packages/semantic-fullpage/cordis.patch.yml` 禁用 `ui-layout` 并以 `dsh-semantic-fullpage` 替换插件 bundle。全页客户端入口复用插件的组件源码（相对路径 `../../semantic-plugin/src/...`），esbuild 会一并打包。

### 框架约束：为什么全页必须自建 root

`@deepseek-ai/dsh-client-ui-layout` 的 `AppFrame` 注册在 `root` 槽并声明了 `sidebar`、`main`、`rightbar`、`shell.bottom`、`shell.overlay`、`shell.leading` 六个子槽。`@deepseek-ai/dsh-client-ui-slots` 的注册校验规定同优先级二次注册抛错、声明已占用的子槽键同样抛错（`src/index.ts:1314-1321`），因此遮蔽式接管 root 会失去子槽的 `renderSlot` 授权。

宿主 `AppFrame` 的 `main` 槽是二选一的（`entryKey: panelId ?? 'conversation'`），工作台与原生会话无法同屏，而 `fullpage-asset-workflow` 规格要求同屏。

结论：**禁用 `ui-layout` 并自建 root 是当前框架下的唯一可行路径**，不是妥协。变更 5 的目标是把 `AppFrame` 具备的能力补回来，不是换掉自建外壳。

### 主题运行时

`@deepseek-ai/dsh-client-ui-theme` 提供两条通道：

- `ctx.theme.register({ id, colorScheme, tokens, icons? })` —— 注册可选主题，内置只有 `light` 与 `dark`。
- `ctx.theme.overrideTokens(source, tokens)` —— 叠加覆盖层，`tokens` 必须是 `Record<string, { light, dark }>`，裸字符串会抛错；同一 `source` 重复调用整体替换该层，返回的 disposer 只拆本层。

覆盖层按 `seq` 叠加、取值按当前明暗模式选择，最终由 `ThemePresenter` 写到 `document.body` 的内联 CSS 变量。深色模式由 `body[data-ds-dark-theme]` 属性选择。

### 契约元数据已迁移

`packages/semantic-core/schema/model.json` 已迁入 Myceloom 的分区元数据，六个分区与字段数逐项一致：

| 分区 id | 标题 | 字段数 |
| --- | --- | --- |
| `identity` | 身份 | 8 |
| `semantic` | 语义 | 4 |
| `structure` | 结构 | 13 |
| `lifecycle` | 生命周期 | 5 |
| `lineage` | 血缘 | 4 |
| `quality` | 质量 | 6 |

每个字段带 `path`、`label`、`description`。领域层已有 `loadModelManifest`（`packages/semantic-core/src/model-manifest.ts:236`）。

浏览器端**尚未使用**它：`packages/semantic-fullpage/src/asset-form.tsx:18-24` 另写了一份 `assetLabels`，并已在 12 个字段上与契约元数据漂移。变更 3 消除这个双真源。

### 契约路径与表单路径是两套

契约模板路径用 `columns[].field_id`、`partitioning.keys`；表单实例路径用 JSON Pointer 风格 `/columns/0/field_id`、`/partitioning/keys`，由 `data-field-path` 属性承载。变更 3 引入匹配器统一解释，变更 4 复用它。

### 现有只读接口

宿主已注册五个经所有者认证的 Connection 接口（`packages/semantic-plugin/src/review-api.ts:3-7`）：

```
api/semantic-workbench.asset-creations
api/semantic-workbench.asset-updates
api/semantic-workbench.asset-edits
api/semantic-workbench.assets
api/semantic-workbench.metric-proposals
```

变更 3 新增第六个（契约元数据），变更 4 扩展其中两个的返回体（增加字段，不改路径）。

### 领域层已迁但未暴露的能力

`packages/semantic-core/src/changes/` 下有 `column-patch.ts`、`deletion.ts`、`rename-chain.ts`，但都未从 `packages/semantic-core/src/index.ts` 导出，也没有对应接口。这批变更不引入依赖它们的界面。

### Myceloom 中不移植的部分

- **零持久化**：`web/src` 下 `localStorage`、`sessionStorage`、`indexedDB`、`cookie` 零命中。草稿与筛选状态全在 URL query 与 `useState`，刷新即丢。DSH 已归档规格要求"切换后保留选择和未保存表单，重新载入后恢复页签和选择"，**存储策略保留 DSH 现有方案**，只移植差异计算与批准条件判定。
- **产品外壳**：logo、契约徽标、48 像素页头、固定 280 像素 inspector、路由结构。与 DSH 宿主直接冲突，不移植。
- **导入预览与依赖变更确认**：依赖 `import_fields`、`import_metrics`、`importToken`、`dependencyChanges` 等服务端机制，DSH 侧未在审阅接口暴露，不移植。

### 构建约束

- 插件侧的组件原本大量使用内联样式，且其视觉类只定义在全页 bundle 的样式表里。变更 1 已把跨 bundle 复用的内容类移到 `packages/semantic-plugin/src/workbench.css`，由全页客户端入口注入；插件包的构建只产出宿主入口，不再有客户端构建。
- `packages/semantic-fullpage/build.mjs:12` 已有 `loader: { '.css': 'text' }`，样式以文本形式在运行时注入 `document.head`。全页 build 未把 `@deepseek-ai/dsh-client-ui-layout` 列为 external，深引的 `stores.ts`、`service.ts`、`theme-presenter.ts` 会被内联进产物；这是**有意保留**的——外部化后运行时能否按深路径解析模块 id 未经验证。
- 本批不引入 CSS Modules。工作台样式是跨组件的语义类，保持全局样式表。

## 不在本批范围内

- 领域卡、字段库选择器、指标选择器、批量导入、删除与改名资产、联合建档——依赖领域层接口扩展，由后续独立变更交付。
- 域级资产编辑与域审阅页。
- 契约版本策略调整，见 `docs/legacy-contract-compat-review.md`。

## 验收约定

每个变更的验收按 AGENTS.md 的"按改动选择验证"执行：

- 样式与呈现类改动无法被 `openspec validate --strict` 覆盖，必须有浏览器回归（`npm run test:browser`，锁版 DSH、独立运行目录、合成知识）。
- 视觉类改动需要明暗两种模式各一次截图核对，并在验收记录中写明仍待验证的部分。
- 每个变更归档前运行 `openspec validate <change> --strict` 与 `npm run typecheck`、`npm run build`、`npm test`。
