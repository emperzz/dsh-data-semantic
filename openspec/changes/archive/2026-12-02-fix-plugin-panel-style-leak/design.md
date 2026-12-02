## Context

本变更是 [语义工作台视觉与审阅体验改进路线图](../../../docs/workbench-visual-roadmap.md) 五个变更之一。开工前先读该文档的"共享事实"与"变更清单与执行顺序"两节，确认本变更的前置是否已就绪。

工作台的浏览器实现分两套装配：

| 装配 | 客户端入口 | 样式来源 |
| --- | --- | --- |
| 标准 DSH Web（`dsh-semantic-plugin`） | `packages/semantic-plugin/src/client.tsx` | 无 |
| 全页 profile（`dsh-semantic-fullpage`） | `packages/semantic-fullpage/src/client.tsx` | `packages/semantic-fullpage/src/workbench.css` |

全页 bundle 的 `host.mjs` 直接再导出插件的 `apply`，两个入口共用同一批领域服务和 HTTP 端点，但各自渲染不同的外壳。

插件侧目前有两处引用只存在于全页样式表的类：

- `packages/semantic-plugin/src/asset-diff.tsx:47` — `<section className="sw-diff">`
- `packages/semantic-plugin/src/proposal-reviews.tsx:171` — `<details className="sw-snapshots">`

`packages/semantic-plugin/build.mjs` 的客户端构建没有样式表 loader，插件包也不含任何样式文件；`packages/semantic-fullpage/build.mjs:12` 则有 `loader: { '.css': 'text' }`，由 `src/client.tsx:125-127` 手动把 CSS 文本注入 `document.head`。两份样式表因此只有一个注入点。

## Goals / Non-Goals

**Goals:**

- 插件面板和全页工作台共用同一份工作台视觉样式来源。
- 样式注入具备幂等性，两个入口在同一页面同时装配时不重复注入。
- 保留全页外壳与布局的独立样式边界，为后续按外壳能力单独调整留出空间。

**Non-Goals:**

- 不在本变更中统一插件侧的内联样式。`packages/semantic-plugin/src/proposal-reviews.tsx` 现有 20 处内联样式对象与 5 个复用常量属于表现层收敛，由 `align-workbench-theme-tokens` 变更处理。
- 不引入 CSS Modules。工作台的样式是跨组件的语义类（`.sw-field`、`.sw-diff`），不是组件私有样式；保持全局样式表，与 `align-fullpage-shell-visuals` 变更的取舍一致。
- 不改动领域层、契约、接口路径与写入规则。

## Decisions

1. **共享样式表归插件包所有**，路径 `packages/semantic-plugin/src/workbench.css`。

   插件包是工作台 UI 组件（`proposal-reviews.tsx`、`asset-diff.tsx`、`asset-editor.tsx`）的实现拥有者，全页 bundle 是这些组件的一个更宽的渲染宿主。把样式放在组件拥有者一侧，新增组件时不会出现"样式留在旧宿主、新宿主漏样式"的重复问题。

   备选：放进 `packages/semantic-core`。排除——core 是领域层，不含任何表现代码，引入样式表会污染领域包的发布物。

   备选：新建独立的 `dsh-semantic-ui` 包。排除——当前只有两处复用，为两处复用引入第三个包并新增发布与依赖关系不划算。

2. **全页样式表按职责拆分**：新增 `packages/semantic-fullpage/src/shell.css` 承接原 `workbench.css` 中的外壳与布局专属类（`sw-frame`、`sw-sidebar`、`sw-nav`、`sw-native-sidebar`、`sw-top`、`sw-content`、`sw-main`、`sw-panes`、`sw-pane`、`sw-native-panel`、`sw-chat`、`sw-rightbar`、`sw-bottom`、`sw-overlay`、`sw-page`、`sw-metric`），其余内容类（`sw-split`、`sw-index`、`sw-sheet`、`sw-row`、`sw-metadata`、`sw-description`、`sw-tags`、`sw-column-table`、`sw-diff`、`sw-history`、`sw-history-entry`、`sw-snapshots`、`sw-field`、`sw-form`、`sw-form-fields`、`sw-form-section`、`sw-fields`、`sw-entries`、`sw-entry`、`sw-entry-heading`、`sw-actions`、`sw-remove`、`sw-error`、`sw-page-title`、`sw-record-title`、`sw-id`）迁入共享样式表。

   两份样式表的变量定义（`--sw-bg`、`--sw-surface`、`--sw-border`、`--sw-text`、`--sw-muted`、`--sw-accent`、`--sw-selected`、`--sw-risk`）随内容类一并迁入共享样式表；`--sw-sidebar`、`--sw-rightbar` 两个由外壳布局计算的内联变量留在 `shell.css`。

   拆分的实际收益是让后续变更能分别改"内容视觉"和"外壳视觉"而不必在同一文件里反复冲突。

   实施补充：这八个变量原本定义在 `.sw-frame` 上，只在全页外壳内生效。插件面板不在任何 `.sw-frame` 内，变量必须改挂到 `body` 才能被面板继承。`body` 也是 DSH 自身主题变量（`--dsw-alias-*`）所在的元素，两层变量作用域一致，`--sw-selected` 等派生值在明暗两种模式下与拆分前逐项相同。深色覆盖由 `:root body[data-ds-dark-theme] .sw-frame` 改为 `body[data-ds-dark-theme]`，作用元素与原选择器等价。

3. **注入使用带标识的 `<style>` 节点并做幂等检查**。两个客户端入口各自注入共享样式时，节点带 `data-semantic-workbench-style` 属性；注入前先按该属性查询，已存在则跳过。

   理由：当前两个 bundle 互斥装配（`packages/semantic-fullpage/cordis.patch.yml` 以 `- id: ui-layout, disabled: true` 加 `insert` 替换插件 bundle），但 DSH 的 bundle 装配顺序由 profile 决定，幂等检查避免未来同时装配时出现重复样式表和注入顺序竞争。

4. **插件客户端构建加入 `loader: { '.css': 'text' }`**，与全页 bundle 的做法一致；新增 `packages/semantic-plugin/src/css.d.ts` 声明 `*.css` 导出字符串。

   理由：与全页 bundle 保持同一注入模式（CSS 文本 → 手动 `<style>`），改动面最小；样式表按职责拆分为共享与外壳两份后，两份都用同一注入方式，归属划分不变。

   实施补充：工作区在一个 TypeScript 程序里校验全部包，两处 `declare module '*.css'` 会因导出的 `stylesheet` 重名而报 TS2300。声明只保留插件包一份，全页包删除自己的 `css.d.ts`；全页包本来就依赖插件包，两处样式表导入共用这一条环境声明。

5. **`packages/semantic-fullpage/src/client.tsx` 继续自行注入共享样式**，不依赖插件客户端入口。

   理由：全页 bundle 的客户端入口是 `packages/semantic-fullpage/src/client.tsx`，插件的客户端入口不会被装配。把共享样式表放进插件包的 `src` 目录并由全页入口用相对路径 `../../semantic-plugin/src/workbench.css` 引入，与现有对插件组件源码的跨包引用方式（`client.tsx:12-13` 引用 `../../semantic-plugin/src/browser-state.ts` 与 `proposal-reviews.tsx`）保持一致，esbuild 会把样式文本内联进全页 bundle。

6. **注入逻辑拆成两个模块**：`packages/semantic-plugin/src/style.ts` 只放与样式表无关的 `injectStyle` 与标识常量，`packages/semantic-plugin/src/workbench-styles.ts` 引入 `workbench.css` 并导出 `injectWorkbenchStyles`。

   理由：`style.ts` 不含 CSS 导入，可以被 Node 直接引入，幂等行为能在单元测试里用最小 DOM 桩覆盖；CSS 文本的传递留在单独的模块里，两个客户端入口都只依赖 `injectWorkbenchStyles`。

## Risks / Trade-offs

- **[跨包相对引用样式文件在打包后不可解析]** → 全页构建对 `../../semantic-plugin/src/workbench.css` 的引用发生在打包期，esbuild 按 `'.css': 'text'` loader 读取源文件并内联文本，不产生运行时路径依赖。构建后核对 `packages/semantic-fullpage/lib/client.js` 中包含共享样式文本即可确认。
- **[样式拆分时遗漏某个类导致视觉回退]** → 拆分后逐条比对两份样式表的规则集合，确认每个类只在一处定义；`scripts/compare-stylesheets.mjs` 把这条比对固化为可重复执行的检查。
- **[重复注入导致样式表体积翻倍]** → 幂等检查按 `data-semantic-workbench-style` 节点判定，`tests/style-injection.test.mjs` 用最小 DOM 桩覆盖"同一标识只注入一次、只有注入方能移除节点"。当前框架无法把两个客户端入口装配到同一页面（见验收记录），因此浏览器回归分别核对两个入口各自只注入一个节点，且注入内容与共享样式表源文件逐字一致。
- **[插件构建产物变大]** → 共享样式表约一百余行，内联进客户端产物体积增量可忽略。

## Migration Plan

1. 先在插件包建立共享样式表并迁入内容类，确认插件面板获得样式。
2. 再从全页样式表迁出同一批内容类，确认全页视觉不变。
3. 两者都验证通过后再删除原文件中的重复定义。

回滚只需把样式定义搬回原处，无数据迁移、无接口变更。
