## Context

本变更是 [语义工作台视觉与审阅体验改进路线图](../../../docs/workbench-visual-roadmap.md) 五个变更之一。开工前先读该文档的"共享事实"与"变更清单与执行顺序"两节，确认本变更的前置是否已就绪。

### 框架约束：为什么必须自建 root

`@deepseek-ai/dsh-client-ui-layout` 的 `AppFrame` 注册在 `root` 槽，并同时声明 `sidebar`、`main`、`rightbar`、`shell.bottom`、`shell.overlay`、`shell.leading` 六个子槽。

`@deepseek-ai/dsh-client-ui-slots` 的注册校验（`src/index.ts:1266-1386`）规定：

- `single` 槽同优先级二次注册**抛错**；
- 不同优先级形成遮蔽，优先级数字最小者渲染；
- **注册时若 `children` 里声明了已被占用的子槽键，同样抛错**（`:1314-1321`）。

因此遮蔽式接管 root 会失去对这些子槽的 `renderSlot` 授权。仓库现有做法——`packages/semantic-fullpage/cordis.patch.yml` 中 `- id: ui-layout, disabled: true` 加 `insert` 替换插件 bundle，由全页入口自占 root——是当前框架下唯一可行的路径。

同时，宿主 `AppFrame` 的 `main` 槽是二选一的：`MainPanel` 用 `renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })`（`AppFrame.tsx:46-52`），工作台与原生会话无法同屏。而 `fullpage-asset-workflow` 规格要求"工作台 SHALL 提供可展开和收起的原生会话"，即同屏。

结论：**保留自建 root 是正确的**，本变更不是要换掉它，而是把 `AppFrame` 具备而当前外壳缺失的能力补回来。

### 当前外壳

`packages/semantic-fullpage/src/client.tsx:41-121` 的 `WorkbenchFrame` 自建三段式网格：

```
grid-template: 55px minmax(0, 1fr) auto / var(--sw-sidebar) minmax(0, 1fr)
```

宽度计算是手写夹取（`client.tsx:53-55`）：

```ts
const sidebarWidth = narrow ? Math.min(268, width - 48) : geometry.sidebar || 56;
const sidebarCollapsed = narrow ? !geometry.narrowExpanded : geometry.sidebar === 0;
const rightbarWidth = Math.min(geometry.rightbar ?? 360, Math.max(0, width - 390));
```

`AppFrame` 用的是宿主自己的列求解（`AppFrame.tsx:191-196`）：

```ts
const normal = computeColumns(viewport, !layoutInfo.rightbarShown && narrow ? 0 : sidebarPreference,
  rightbarPreference, collapsedWidth, centeredSidebar);
```

`computeColumns`、`clampWidth`、`CENTER_MIN`、`SIDEBAR_AUTO_COLLAPSE`、`SIDEBAR_DRAWER_BREAKPOINT`、`SIDEBAR_COLLAPSED`、`SIDEBAR_DEFAULT`、`RIGHTBAR_MIN`、`RIGHTBAR_MAX_RATIO` 都在 `@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts`，而该包的 `exports` 开放了 `"./src/*": "./src/*"`。全页入口已经深引了其中的 `columns.ts`（`client.tsx:3`）、`service.ts`（`:4`）、`stores.ts`（`:5`）与 `theme-presenter.ts`（`:6`）。

### AppFrame 已具备而当前外壳缺失的能力

| 能力 | 位置 | 当前外壳的状态 |
| --- | --- | --- |
| 拖拽手柄 | `AppFrame.module.css:220-255`、`AppFrame.tsx:66-126` | 无。栏宽只能改设置或窗口尺寸 |
| 轨道缓动 | `AppFrame.module.css:16-24`、`:53-57` | 无。宽度变化瞬时 |
| 抽屉遮罩 | `AppFrame.module.css:310-324` | 无。窄屏侧栏以 `box-shadow: 3px 0 18px #0003` 浮在内容上，点击外部不关闭 |
| 抽屉侧栏 | `AppFrame.module.css:272-308` | 部分。`workbench.css:65` 用绝对定位加阴影 |
| 收起导轨 | `AppFrame.module.css:165-167`、`:175-186`、`:263-270` | 无。收起后仍画分隔线 |
| 受保护的列宽 | `columns.ts` 的 `computeColumns` | 无。手写夹取，中心区无最小宽度保护 |
| 悬浮层与 leading 席位 | `AppFrame.module.css:363-372`、`:204-212` | 有基础版本（`workbench.css:63-62`） |

### 页面呈现的两处具体问题

1. **空态**：资产目录没有资产时，`.sw-split` 下并排出现 `.sw-index`（搜索框加"目录尚无资产。"）与 `.sw-sheet`（"选择一项资产查看详情。"）两个只有 1px 边框的空盒子，占满整个内容区。

2. **左栏接缝**：`.sw-nav` 有 `border-bottom`（`workbench.css:30`），它与原生侧栏自身的右边框构成一道横贯的接缝；业务入口是三个无图标的纯文字按钮，与下方原生侧栏条目（带图标、有间距）风格不连续。

## Goals / Non-Goals

**Goals:**

- 外壳的列宽由宿主列求解决定，中心区有受保护的最小宽度。
- 用户可拖拽调整侧栏与右栏边界。
- 窄屏下侧栏以带遮罩的抽屉出现，点击遮罩关闭。
- 轨道开合有缓动，且在用户要求减少动效时关闭。
- 侧栏收起时不画分隔线。
- 业务入口与原生侧栏视觉连续。
- 业务页的空态是引导式呈现。

**Non-Goals:**

- 不改回宿主 `ui-layout` 插件，不改 root 槽的注册方式。框架约束已在 Context 中说明。
- 不移植平台适配（Windows 标题栏区域、macOS 透明与晕影、`prefers-reduced-transparency` 降级）。全页 profile 运行在浏览器标签中，这些能力在宿主原生窗口里才有意义。
- 不引入 CSS Modules。工作台的样式是跨组件的语义类（`.sw-field`、`.sw-diff`），不是组件私有样式；保持全局样式表与 `align-workbench-theme-tokens` 变更建立的共享样式表一致。
- 不把 `ui-layout` 从全页 bundle 的依赖中 external 化。深引的 `stores.ts`、`service.ts`、`theme-presenter.ts` 由 esbuild 内联进产物，已通过浏览器验收；外部化后运行时能否按深路径解析模块 id 未经验证，属于风险大于收益的改动。
- 不改动宿主布局插件、领域契约、接口路径与写入规则。

## Decisions

1. **保留自建 root，把 `AppFrame` 的能力按需移植，而不是整体套用 `AppFrame.module.css`。**

   `AppFrame.module.css` 的规则绑定 `AppFrame` 自己的 DOM 结构与网格定义（`css.frame`、`css.sidebarCol`、`css.centerCol`、`css.rightbarCol`），而全页外壳有额外的 55 像素顶栏行与并排的会话栏，DOM 结构不同。直接套用会引入大量无效规则并形成结构耦合。

   决策：把需要的能力按语义拆出来，写进 `packages/semantic-fullpage/src/shell.css`，DOM 结构保持自有。

2. **列宽改用宿主的 `computeColumns`。**

   用 `computeColumns(viewport, sidebarPreference, rightbarPreference, collapsedWidth, centeredSidebar)` 取代 `client.tsx:53-55` 的手写夹取。`collapsedWidth` 按 `AppFrame.tsx:186-188` 的规则取值：`drawer` 或 macOS 或 Windows 标题栏时为 0，否则为 `SIDEBAR_COLLAPSED`。

   理由：宿主列求解已经处理了中心区最小宽度、右栏轨道的上限与下限、以及窄屏时侧栏让位给中心区的规则。手写夹取没有这些保护。

   `centeredSidebar` 依赖宿主布局插件的 `foldedLandscape` 钩子（`AppFrameInjected`），该插件在全页 profile 被禁用，取不到。决策：`centeredSidebar` 取 `false`，即折叠横向布局下不做居中侧栏。这是禁用宿主布局插件带来的既定代价。

3. **拖拽手柄按 `AppFrame` 的交互模式重新实现。**

   `AppFrame` 的 `DragHandle` 是该包内部组件，未导出，无法直接引用。移植其模式：8 像素命中条骑在列边界上、`cursor: col-resize`、指针捕获、基于拖拽起点的位移增量配合 `requestAnimationFrame` 节流、拖拽期间关闭轨道缓动。

   侧栏手柄在侧栏右边界，右栏手柄在视口右边界减去右栏宽度处；右栏全屏或瞬时模式下不显示手柄。

   理由：可调栏是全页工作台与原生会话并排时的核心操作——用户需要把会话收起、给目录更多空间，或把右栏拉宽看差异。

4. **窄屏侧栏改为带遮罩的抽屉。**

   移植 `AppFrame.module.css:310-324` 的遮罩：绝对定位、从框架顶部起算、`--dsw-alias-bg-mask-1` 背景、`--dsw-mask-blur` 背景模糊、透明度过渡；侧栏本体在抽屉态改为绝对定位并带高于遮罩的层级。

   遮罩点击关闭侧栏，与宿主 `AppFrame` 的 `drawerMask` 行为一致。

   理由：当前窄屏侧栏浮在内容上且没有遮罩，内容仍可点击，用户难以判断侧栏是覆盖层还是布局的一部分。

5. **轨道缓动只作用于离散开合，不作用于视口驱动的连续变化。**

   移植 `AppFrame.module.css:16-24` 的意图：轨道模板变化时加 `data-animating` 标记并启用过渡，视口尺寸变化导致的连续宽度变化保持瞬时，拖拽期间关闭过渡；`prefers-reduced-motion: reduce` 时关闭。

   理由：这是 `AppFrame.module.css:16-24` 注释里写明的设计约束——窗口缩放时中列若走缓动会呈现橡皮筋抖动。

6. **侧栏收起时不画分隔线。**

   移植 `AppFrame.module.css:165-167` 的意图：收起态下侧栏与内容之间不画边框，避免对空气画缝；展开态恢复。

7. **业务入口与原生侧栏在视觉上连续。**

   做法：移除 `.sw-nav` 的 `border-bottom`，改用留白分隔；业务入口改为带图标的条目样式，与原生侧栏条目的间距、字号与悬停态对齐；选中态使用与原生侧栏一致的处理。

   图标取自 `@deepseek-ai/dsh-client-ui-primitives` 的图标集（202 个 `Icon*` 组件，两档描边），资产目录、资产审批、指标提案各选一个语义合适的图形。

   理由：业务入口与原生侧栏条目同属一个导航区域，分隔线与纯文字按钮会让它读起来像两个独立产品。

   限制：原生侧栏由 `renderSlot('sidebar', {...})` 渲染，其条目列表在宿主插件内部，全页入口无法向其中注入条目。业务入口只能通过样式与图标对齐来接近，不能合并进同一个列表。

8. **空态改为引导式呈现。**

   做法：内容区在无选中项或无数据时，不再渲染一个与左栏等大的带边框空盒子。改为在内容区渲染一个居中的引导块，说明当前状态与下一步动作。

   三个页签的空态分别是：

   | 页签 | 空态内容 |
   | --- | --- |
   | 资产目录 | 说明资产由会话中的提案创建或由人工编辑登记，提供跳转到原生会话的入口 |
   | 资产审批 | 说明当前没有符合筛选条件的提案，提供切换筛选条件的入口 |
   | 指标提案 | 说明当前没有指标提案，提供跳转到原生会话的入口 |

   理由：当前两个等大的空盒子既不传达信息也不提供动作。

9. **会话或原生面板缺失时用槽的 `fallback` 兜底。**

   `renderSlot` 支持 `{ fallback: <ReactNode> }`（`@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx:1449-1455`）。当 `renderSlot('main', {}, { entryKey: 'conversation' })` 找不到对应条目时，用一个兜底块说明会话不可用，而不是渲染空白。

   注意：工作台自身的业务页不是槽渲染，`renderSlot` 的 `fallback` 不适用于业务页空态——业务页空态是普通组件的条件渲染。两者不要混用。

10. **业务页签的常驻机制保持现状。**

    当前 `client.tsx:96-104` 用 `visited` 集合加 `hidden` 属性切换页签：已访问过的页签保持挂载，未访问过的不挂载。`hidden` 不卸载组件，因此表单草稿与滚动位置在切换后保留，这满足 `fullpage-asset-workflow` 规格中"切换后保留选择和未保存表单"的要求。

    框架另有 `kind: 'chain'` 与 `{ overlay: true }` 的条件路由机制（`scoped-slots.tsx:1470-1489`、`:1508-1521`）可替代这段手写逻辑，但页签内容并非槽渲染，改用该机制需要把业务页重构成槽条目，代价大于收益。本变更不重构，只在设计中记录该替代路径。

11. **实施按四个可独立验收的阶段推进。**

    | 阶段 | 内容 | 可验收点 |
    | --- | --- | --- |
    | 1 | 列宽改用 `computeColumns`，外壳网格随之调整 | 各视口宽度下三段布局不再被手写夹取截断，中心区有最小宽度 |
    | 2 | 拖拽手柄与轨道缓动 | 可拖拽调整侧栏与右栏宽度，开合有缓动，减少动效设置下缓动关闭 |
    | 3 | 抽屉遮罩与收起导轨 | 窄屏侧栏带遮罩，点击遮罩关闭；收起态不画分隔线 |
    | 4 | 业务入口连续性与空态 | 左栏无接缝，入口带图标；三个页签的空态为引导块 |

## Risks / Trade-offs

- **[`computeColumns` 的参数语义与当前手写值不同，外壳尺寸会变]** → 逐个视口宽度核对三段宽度与既有验收截图的差异，确认中心区不被挤压。
- **[手柄拖拽与 `useSelection` 的页签状态、宿主快捷键可能冲突]** → 手柄只处理指针事件并阻止默认行为，不参与键盘；核对宿主的侧栏切换快捷键仍可用。
- **[抽屉遮罩拦截内容点击]** → 遮罩只在抽屉态渲染，收起或展开态不出现；核对桌面宽度下不残留遮罩。
- **[业务入口加图标后与原生侧栏条目仍有细微差异]** → 只能接近不能完全一致，接受该限制并在验收记录中说明。
- **[空态改动影响既有浏览器验收的定位]** → 既有验收用例按区域与角色定位，空态块使用独立角色名称，避免与既有选择器冲突。
- **[`centeredSidebar` 恒为 false]** → 折叠横向布局下不做居中侧栏，是禁用宿主布局插件的既定代价，已在 Non-Goals 记录。

## Migration Plan

1. 先替换列宽计算，保持其余不变，核对各视口下的布局。
2. 再加手柄与缓动。
3. 再加抽屉遮罩与收起导轨。
4. 最后改业务入口与空态。

回滚只需逐项还原样式与入口逻辑，无数据迁移、无接口变更。
