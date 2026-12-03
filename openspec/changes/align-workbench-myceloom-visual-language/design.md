## Context

语义工作台当前有两份样式表：`packages/semantic-plugin/src/workbench.css`（共享内容层，136 行）和 `packages/semantic-fullpage/src/shell.css`（全页外壳层，173 行）。两者一共定义 13 个 `--sw-*` 语义别名，全部映射到宿主 DSH 的 `--dsw-*` token；本仓库不定义任何颜色、圆角或字阶。

宿主的 token 由 `@deepseek-ai/dsh-client-ui-theme@0.2.2-rc.5` 在运行时注入 `document.head`，取值来自 `design-platform.css` 的 `--dsw-static-*` 调色板。浅色下强调色为 `--dsw-static-deepseek-500`（`rgb(65,118,230)`），页面底为 `--dsw-static-neutral-bluish-00`（白），正文为 `--dsw-static-neutral-bluish-1000`（近黑），圆角为 4/8/12/16/20/28px 的 superellipse 阶梯，基准字号由宿主 `--dsh-content-font-size` 决定（默认 14px，用户可调 10–22px）。

Myceloom `d0d8346` 的 `web/src/styles/tokens.css` 只有 43 行，自带完整色板：页面底 `#f3f6fa`、表面 `#fbfcfe`、凸起 `#ffffff`、正文 `#263445`、强调 `#3d7a8c`、圆角 4/8px、字阶 11/12/13/15/22px，正文只有 13px；阴影用正文色 `rgb(38,52,69)` 染色而非黑色；无暗色模式。

1B 归档时的双端截图（`openspec/changes/archive/2026-12-03-align-workbench-information-architecture/evidence/`）显示两端差距集中在视觉层：白底对冷灰底、蓝强调对蓝绿强调、24px 页标题对 22px 页标题加 eyebrow、14px 表格对 12px 表格加 11px 大写表头、蓝色块状徽章对多色胶囊徽章。

后续 1C、1D 及各业务批次都会在这套视觉上继续叠加页面与控件。若不先固定基线，每批都会带着与 Myceloom 的差异累积，最后统一对齐的成本高于现在。

约束：锁版宿主仍为 DSH `0.2.2-rc.5`；`tests/workbench-styles.browser.mjs` 的 `assertNativeStyles` 守护「工作台样式不污染原生界面」；`scripts/compare-stylesheets.mjs` 守护两份样式表的类集合互斥；`docs/workbench-visual-roadmap.md` 的「逐阶段前端对照与验收」要求以 Myceloom `d0d8346` 的实际页面为基准。

本变更的视觉方向已在 [原型](prototype/workbench-myceloom-style.html) 中确定并比对：同一份 DOM 只切换令牌层，可对照现状与目标，并分别查看浅色、暗色与变更列表、资产目录、审阅详情三个页面。原型中的对比度取值与本设计一致。

## Goals / Non-Goals

**Goals:**

- 为工作台建立以 Myceloom `d0d8346` 为基准的自有视觉令牌层，包含明暗两套取值。
- 明暗切换与字号缩放继续由宿主设置驱动，不引入第二套设置入口。
- 令牌只作用于工作台自有元素，宿主原生侧栏、会话、右栏和设置不受影响。
- 移植 Myceloom 的视觉语法，使后续批次的页面有可直接复用的样式配方。
- 把工作台自有样式收敛到单一令牌来源，避免组件里散落颜色与字阶字面量。

**Non-Goals:**

- 不改信息架构。双语导航、中央目录表格、右侧详情、分区编辑页分别属于 1C 与 1D。
- 不改业务导航列宽度。当前 148px 的列宽是为现有中文导航准备的，双语导航落地时由 1C 一并决定。
- 不改领域规则、接口、数据格式、依赖版本。
- 不追求与 Myceloom 像素级一致。宿主外壳的栏求解、抽屉、拖拽手柄继续沿用 1B 的几何契约。

## Decisions

### D1 工作台新增自有令牌层，作用域限定在工作台根

新建 `packages/semantic-plugin/src/workbench-tokens.css`，把颜色、圆角、字阶、阴影集中定义在工作台自有根上：`.sw-top`、`.sw-business-nav`、`.sw-workbench`、`.sw-page`、`.sw-review-workbench` 与 `.sw-resize`。语义变量沿用既有的 `--sw-*` 命名。`workbench.css` 里现有的别名声明块随之删除，改为直接消费令牌层。

作用域限定在工作台自有根，而不是 `:root`，是本设计最关键的一条约束：`:root` 上的 `--sw-*` 虽然不会直接改变原生控件（原生读 `--dsw-*`），但会让工作台样式散落到全局可见范围，与 1A 记录的「样式限定在工作台自有元素」决策相冲突。

实施时又把作用域从 `.sw-frame` 收窄到上列自有根：`.sw-frame` 是宿主原生侧栏与原生会话的共同祖先，令牌挂在它上面会被原生区域继承。自有根逐个列出后，原生区域拿不到任何 `--sw-*`，边界可以被断言直接验证。

**Why not 全局覆盖 `--dsw-*`?** 原生侧栏、会话气泡、设置面板会一起变成蓝绿，与宿主其他插件页不一致；而且需要复制宿主的深色取值，宿主升级后必然失配。

**Why not 只改排版密度、保留 DSH 色板?** 色差是用户感知差异的主要来源。原型对照确认：只调字号与表格样式，两端仍然明显不像。

### D2 令牌层自带暗色取值，由宿主明暗开关驱动

Myceloom 无暗色模式，暗色取值是本次新增的设计。沿用 Myceloom 的色彩关系（冷灰底 + 蓝绿强调）向下推导：`body[data-ds-dark-theme] .sw-frame` 声明暗色一组变量。

选择「自建暗色」而不是「深色回落到 DSH 主题」，是因为后者会让同一页面在两种模式之间出现两套完全不同的观感（浅色蓝绿、深色蓝），用户会认为渲染错误。选择「固定浅色不跟随」则与宿主设置冲突，且违反现行 `workbench-visual-language` 的明暗跟随条款。

### D3 令牌只作用于工作台自有元素，承载宿主内容的容器显式隔离

`.sw-top`、`.sw-business-nav`、`.sw-page`、变更列表、审阅组件等自有元素改读 `--sw-*`。`.sw-sidebar`（承载宿主原生侧栏）、`.sw-chat`（原生会话）、`.sw-rightbar`（原生右栏）继续读 `--dsw-*`。

`.sw-native-panel` 原本没有自己的背景，会透出 `.sw-frame` 的底色。令牌层落地后工作台区域底色变为 Myceloom 冷灰，透到原生面板下方会造成边界渗漏，因此为该容器显式补上宿主底色。

工作台内渲染的宿主控件（审阅动作按钮、刷新按钮）走宿主 `Button` 原语，读 `--dsw-alias-button-primary-fill` 等按钮 token。为让它们与工作台色板一致，在工作台作用域内覆盖这几个按钮 token 与按钮用到的两个圆角 token。覆盖只作用于工作台自有根，原生区域读到的仍是宿主值。

这条边界由 `tests/workbench-styles.browser.mjs` 的 `assertNativeStyles` 持续守护：启用与禁用工作台三张样式表两次，比较原生控件的计算样式，必须完全一致；原生会话元素上的 `--sw-*` 必须为空。

### D4 字阶以宿主字号设置为基准按 Myceloom 比例换算

```
--sw-text-xs: calc(var(--dsh-content-font-size, 14px) * 0.786);  /* 11/14 */
--sw-text-sm: calc(var(--dsh-content-font-size, 14px) * 0.857);  /* 12/14 */
--sw-text-md: calc(var(--dsh-content-font-size, 14px) * 0.929);  /* 13/14 */
--sw-text-lg: calc(var(--dsh-content-font-size, 14px) * 1.071);  /* 15/14 */
--sw-text-xl: calc(var(--dsh-content-font-size, 14px) * 1.571);  /* 22/14 */
```

宿主默认 14px 时各档正好是 Myceloom 的 11/12/13/15/22px；用户调大字号时按同比例放大，保留宿主既有的可访问性设置。

**Why not 固定 13px?** 会切断宿主字号设置与工作台的联动，是能力回退。

**Why not 用 `em` 链?** `em` 相对于元素自身的 `font-size`，一旦工作台根设置了 13px，宿主在 `body` 上的字号设置就不再传递，等于固定字号。

### D5 弱化文本与强调色前景色单独取值，以满足对比度

Myceloom 的 `--color-muted: #6f7f93` 在 `#f3f6fa` 上对比度只有 3.09:1，`--color-faint: #93a1b3` 只有 2.42:1，两者都被用于 11–13px 正文，不满足 WCAG AA 的 4.5:1。令牌层把弱化文本调深到 `#5d6c7e`（5.03:1）与 `#5f6e80`（5.24:1）。

暗色下强调色 `#5aa3b8` 与白色文字的对比度只有 2.82:1，因此新增 `--sw-on-accent`：浅色为 `#ffffff`，暗色为 `#0d1418`（6.57:1）。

这是对 Myceloom 原值的有意偏离。原型阶段已确认取舍——逐像素照抄会引入可读性缺陷，而这两处偏离在视觉上几乎不可察觉。差异记入验收记录，作为路线图要求的「必要偏差」说明。

**Why not 照抄 Myceloom 原值?** 现行 `workbench-visual-language` 要求差异、状态和选中「同时通过文字和样式」可辨，弱化文本承担辅助语义，低对比度会削弱这一约束。

### D6 视觉语法移植清单

以 Myceloom `d0d8346` 的实际类为基准，移植以下可复用配方：

| Myceloom 来源 | 工作台落点 |
| --- | --- |
| `ListScaffold` / `AssetEditorPage` 的 eyebrow（11px、`letter-spacing .1em`、大写、强调色） | 资产目录页、变更页、审阅页的页头 |
| `ListScaffold` 表头（11px、大写、`letter-spacing .07em`、更弱色、surface 底） | 变更列表与资产目录表头 |
| `AssetsPage` / `ChangeSummary` 的 999px 胶囊徽章 | 记录状态与对象类型标记 |
| `ListScaffold` 选中行（强调浅底 + 左侧 2px inset 竖条） | 列表行选中态 |
| `ChangeRationale` / `sections` 的强调块（左侧 2–3px 强调色 + 强调浅底） | 变更理由、校验提示 |
| `forms` 的等宽 ID 与 `token` 样式 | 资产 ID、指标 ID、YAML 预览 |
| `ListScaffold` 的 `tabular-nums` | 表格数值与计数 |
| `global.css` 的焦点环（2px 强调色 + offset 2px） | 全局 `:focus-visible` |
| `forms` / `AssetEditorPage` 的按钮与表单控件配方 | 审阅动作按钮、筛选输入 |

几何上只调整两处：全页顶栏 55px → 48px，工作台页面内边距 `clamp(12px,2.1vw,30px)` → `20px 24px 40px`。业务导航列宽度保持 148px。

### D7 审阅组件内联样式迁入共享样式表

`packages/semantic-plugin/src/proposal-reviews.tsx` 现有 14 处内联样式，集中承担标题、标签、正文、分隔线和动作条。迁入 `workbench.css` 后由 `.sw-review-*` 类承载，作用域沿用文件里已预留但从未被使用的 `.sw-review-workbench`。

同时补上 `asset-directory.tsx` 使用但两个样式表都没有规则的 `sw-definition`，并移除只在选择器里出现、没有对应元素的 `sw-nav`。

### D8 令牌注入路径与现有机制一致

新增 `packages/semantic-plugin/src/workbench-tokens.css`，由 `workbench-styles.ts` 导出的注入函数以独立 marker 属性注入，机制复用既有的 `injectStyle`（同一文档只注入一次，标记属性互不干扰）。全页客户端在注入共享工作台样式表之前先注入令牌表。

令牌表不定义任何类规则，只声明自定义属性，因此 `scripts/compare-stylesheets.mjs` 的类集合互斥检查不受影响。

### D9 路线图插入 1B2 批次

在 `docs/workbench-visual-roadmap.md` 的执行顺序表中，1B 与 1C 之间插入 1B2 行，先决条件为 1B 已交付的信息架构与现有的工作台主题映射，可独立验收的结果是「工作台自有区域呈现 Myceloom 视觉基线，宿主原生区域保持宿主观感」。

编号用 1B2 而不是重排 1C 之后的批次，是因为 1A、1B 已归档，重排会破坏已归档 change 的链接与历史批次编号。

## Alternatives considered

### 放弃令牌层，直接把 Myceloom 的 `tokens.css` 复制进本仓库

Myceloom 的样式体系是 CSS Modules + 一个 43 行的全局 `tokens.css`，复制过来不解决作用域问题：`tokens.css` 里的 `:root` 变量对整个文档可见，而本项目的样式以运行时注入 `<style>` 的方式进入宿主页面，和原生界面共处一个文档。需要额外重写为受限作用域，等价于重新设计一遍。

**落选原因**：与 Myceloom 的组织方式耦合过深，收益不匹配；本项目是组件类名驱动，Myceloom 是 CSS Module，类名与作用域模型不同。

### 放弃新增令牌层，改为在组件样式里逐处写死 Myceloom 色值

改动看起来更少。

**落选原因**：与 1A 刚做完的 token 化决策相反。色值会散落在几十个选择器里，暗色需要第二套写死值，且 `assertNativeStyles` 之后还要再加一层「工作台内部不得出现字面色值」的守卫才能防止回流。集中令牌是唯一能长期维护的做法。

### 放弃承载宿主内容的容器隔离，让整个全页外壳统一用 Myceloom 令牌

视觉上最统一。

**落选原因**：`.sw-sidebar`、`.sw-chat`、`.sw-rightbar` 里的内容由宿主渲染，宿主读 `--dsw-*`。要让它们变成蓝绿，只能在工作台作用域内重新声明 `--dsw-*`，这会污染宿主的会话气泡、代码块和 diff 底色，且与 `assertNativeStyles` 的守护目标直接冲突。这是宿主适配边界，不属于工作台自有界面。

### 放弃把字号完全固定为 Myceloom 的 11/12/13/15/22px

与 Myceloom 完全一致。

**落选原因**：宿主已有可调字号设置，固定字号会切断联动。改用比例换算后，宿主默认 14px 时结果与 Myceloom 完全相同，用户调整字号时按同比例缩放，两边的好处都保留。

### 放弃照抄 Myceloom 的弱化文本色

严格还原参考实现。

**落选原因**：`#6f7f93` 在 `#f3f6fa` 上只有 3.09:1，用于 12–13px 辅助文本时不满足 WCAG AA，且与现行 `workbench-visual-language` 对「文字与样式同时可辨」的要求相抵。调深到 5.03:1 后视觉差异几乎不可察觉，因此选择可读性优先并把偏差写入验收记录。

### 不做 1B2 批次，直接在 1C 里顺带改视觉

少一个批次、少一次验收。

**落选原因**：1C 的验收目标是「中央资产表格、右侧详情、分区编辑」的信息架构与交互，把它和视觉基线混在一起会让两个独立可验收的结果耦合到一个批次，出问题时无法定位是视觉改动还是布局改动。路线图本身按「可独立验收的结果」组织批次，本变更恰好是一个独立结果。

## Risks / Trade-offs

- **[宿主深色取值会与自建暗色漂移]** → 令牌层在 `.sw-frame` 作用域内声明自己的暗色值，不复制也不依赖宿主的 `--dsw-*` 深色取值，宿主升级不影响工作台暗色观感。代价是工作台暗色与宿主原生区域深浅不完全一致，属于已声明的适配边界。
- **[令牌层与宿主 token 同名概念引起误用]** → 令牌使用 `--sw-*` 前缀且只在工作台根声明；`scripts/compare-stylesheets.mjs` 增加检查，工作台样式表中出现裸颜色字面量时报错。
- **[弱化文本调深后与强调色的层级差变小]** → 层级差同时由字号、字重和字距承担（表头 11px 大写、eyebrow 650 字重），不单靠颜色。原型确认层级仍清晰。
- **[CSS 变量改动波及面广]** → 分两步落地：先加令牌层并让组件改读 `--sw-*`（视觉不变），再切换令牌取值（视觉改变）。第一步可通过现有浏览器回归验证无回归，第二步由截图对照验收。
- **[宿主字号设置在极端值下排版可能拥挤]** → 字号按比例换算，用户设置 22px 时正文 20.4px、表头 15.4px，密度下降但布局仍成立；在验收中取宿主默认 14px 与较大字号两档核对。

## Migration Plan

1. 新增令牌表与注入入口，令牌取值先与现状一致（映射到 `--dsw-*`），组件继续读 `--sw-*`，验证无视觉回归。
2. 把令牌取值切换为 Myceloom 基准，补齐暗色一组取值。
3. 移植视觉语法：eyebrow、表头、徽章、选中竖条、强调块、等宽标识、按钮与表单控件配方、统一焦点环。
4. 迁移审阅组件内联样式，补 `sw-definition`，清理 `sw-nav`。
5. 调整顶栏高度与页面内边距。
6. 更新浏览器回归断言，改读 `--sw-*`，补「工作台令牌与宿主原生 token 不串色」与对比度断言。
7. 采集双端对照截图，写入 `evidence/`。

回滚策略：令牌层与组件改动在同一 change 内提交，回滚即回退该 change。若只回滚取值而保留令牌层，界面回到现状但保留结构，无中间破损状态。

## Open Questions

无。批次编号 1B2、顶栏高度与页面内边距的调整、业务导航列宽度保持不变，均已确定。
