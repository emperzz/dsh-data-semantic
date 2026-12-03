# 验收记录：工作台 Myceloom 视觉基线对齐

## 验证环境

| 项 | 值 |
| --- | --- |
| 宿主 | DSH `0.2.2-rc.5`（锁版，未升级） |
| 参考实现 | Myceloom `d0d8346`（`web/src/styles/tokens.css`） |
| 浏览器 | Google Chrome（`SEMANTIC_BROWSER_CHANNEL=chrome`），Playwright 1.58.2 |
| Node | v24.13.1 |
| 视口 | 桌面 1440×900，窄屏 390×850 |
| 主题 | 宿主浅色与深色两档，由原生设置切换 |
| 合成样例 | 字段 `01K00000000000000000000001`、资产 `analytics.orders`、一条待审资产更新提案，字段与工作台浏览器回归一致 |

Myceloom 侧基准截图复用 1B 归档的同一提交产物：[Myceloom 桌面](../../archive/2026-12-03-align-workbench-information-architecture/evidence/myceloom-desktop.png) 与 [Myceloom 窄屏](../../archive/2026-12-03-align-workbench-information-architecture/evidence/myceloom-narrow.png)，视口与合成样例相同。

## 双端对照

| Myceloom `d0d8346` | 本次交付 | 截图 |
| --- | --- | --- |
| 页头 eyebrow「CHANGES」小号大写蓝绿标签 | `.sw-eyebrow`，变更页「CHANGES」、资产页「ASSETS」、审阅页「REVIEW」 | [workbench-desktop.png](evidence/workbench-desktop.png) |
| 页标题 22px 粗体 + 灰色说明行 | `--sw-text-xl`（宿主 14px 时 22px）+ 弱化说明 | 同上 |
| 筛选标签在上、控件在下 | `.sw-changes-filters` 标签在上、控件在下 | 同上 |
| 表格白卡 + 1px 边框 + 8px 圆角 | `.sw-changes-table-wrap` 同值 | 同上 |
| 表头 11px 大写、字距 .07em、浅灰底 | `.sw-changes-table-wrap thead th` 同值 | 同上 |
| ID 用等宽字体 | `analytics.orders` 等宽呈现 | 同上 |
| 「修改」为素色、「新建」为蓝绿描边胶囊 | `.sw-change-operation` 描边胶囊，创建态用强调色描边 | 同上 |
| 「审核」为蓝绿链接 | `.sw-change-link` 用强调色 | 同上 |
| 冷灰页面底 `#f3f6fa` | `--sw-bg` 同值 | 同上 |
| 蓝绿强调 `#3d7a8c` | `--sw-accent` 同值 | 同上 |

深色侧：本项目自建暗色一组取值，冷灰底 `#11161d`、表面 `#161c25`、蓝绿强调 `#5aa3b8`，由宿主明暗开关驱动，见 [workbench-dark.png](evidence/workbench-dark.png)。Myceloom 无暗色模式，暗色侧无可对照基准，属本次新增设计。

窄屏：导航折叠为横向行、抽屉与遮罩正常，见 [workbench-narrow-drawer.png](evidence/workbench-narrow-drawer.png)、[workbench-narrow-review.png](evidence/workbench-narrow-review.png)、[workbench-narrow-asset.png](evidence/workbench-narrow-asset.png)。

## 作用域边界

- 令牌声明在 `.sw-top`、`.sw-business-nav`、`.sw-workbench`、`.sw-page`、`.sw-review-workbench`、`.sw-resize` 上，宿主原生侧栏、原生会话、原生右栏不继承任何 `--sw-*`。
- 工作台内的宿主控件（按钮）通过工作台作用域内的 `--dsw-alias-button-primary-fill` 等按钮 token 跟随工作台色板；原生区域不受影响。
- `assertNativeStyles` 在启用与禁用工作台三张样式表两种情况下比较原生控件的计算样式，结果一致；原生会话元素上的 `--sw-selected` 与 `--sw-accent` 均为空。

## 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `openspec validate align-workbench-myceloom-visual-language --strict` | valid |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过 |
| `npm test` | 77 项通过 |
| `SEMANTIC_BROWSER_CHANNEL=chrome npm run test:browser` | 5 项通过（样式回归 1、功能回归 4） |
| `node scripts/compare-stylesheets.mjs` | 无问题：76 个类各有唯一归属，76 个组件在用类全部有规则，40 个令牌全部有声明，组件样式表中无字面色值、字阶与圆角 |

## 行为约束的回归

- 差异、状态与选中仍同时以文字和样式表达：差异行保留「新增 / 删除 / 修改」文字，状态保留「待审 / 批准待结算 / 已批准 / 已拒绝」文字，选中行保留「已选」文字。状态徽章从左侧竖条改为胶囊底色，四种状态底色互不相同，回归断言由 `borderInlineStartColor` 改为 `backgroundColor`。
- 宿主明暗切换仍驱动工作台切换，键盘焦点环在两档下均可见。
- 宿主字号设置仍联动：工作台正文为宿主 `--dsh-content-font-size` 的 13/14，回归断言按该比例核对。

## 必要偏差

1. **弱化文本与更弱文本调深。** Myceloom 的 `#6f7f93` 在 `#f3f6fa` 上对比度 3.09:1、`#93a1b3` 为 2.42:1，均不满足 12–13px 正文的 WCAG AA。本项目取 `#5d6c7e`（5.03:1）与 `#5f6e80`（5.24:1），视觉差异不可察觉。浏览器回归按 WCAG 公式核对表头文字、状态徽章与正文的对比度不低于 4.5:1。
2. **新增强调色上的前景色。** 暗色下 `#5aa3b8` 与白色文字的对比度只有 2.82:1，另设 `--sw-on-accent` 为浅色 `#ffffff`、暗色 `#0d1418`（6.57:1）。
3. **暗色一组取值为本次新增。** Myceloom 无暗色模式，本项目的暗色值在保持冷灰与蓝绿色相关系的前提下自行推导，与宿主原生区域的深色并置时属于两套系统，这是宿主适配边界的必然结果。
4. **业务导航仍为单行中文。** Myceloom 的导航项为英文标题加中文副标的双行结构，属于信息架构范畴，按本 change 的非目标留给 1C 与 1D。

## 仍待验证

- 业务导航列宽仍为 148px，是为现有中文导航准备的。双语导航落地时由 1C 一并决定，本 change 未改动。
- 后续批次新增的页面与控件是否都从令牌表取值，由 `node scripts/compare-stylesheets.mjs` 在每次改动时检查，本 change 无法预先证明。
