## Why

语义工作台当前的界面完全映射到 DSH 宿主主题 token，呈现为白底、DeepSeek 蓝强调、14px 基准字号和 12px superellipse 圆角，与 Myceloom `d0d8346` 的冷灰底 + 蓝绿强调、13px 密集字阶、4/8px 小圆角观感差别明显。后续 1C、1D 及各业务批次都会在这套视觉上继续叠加页面与控件，先把视觉基线对齐到 Myceloom，才能让后续每批交付都落在同一套语言上，而不是各自带着差异累积。

## What Changes

- 为语义工作台新增一套自有视觉令牌层，以 Myceloom `d0d8346` 的 `web/src/styles/tokens.css` 为基准：冷灰页面底与表面、蓝绿强调色、4/8px 圆角、11/12/13/15/22px 字阶、正文色系以正文色染色的柔和阴影。
- 令牌层自带暗色对应值，由宿主明暗开关驱动切换，暗色下同样保持冷灰 + 蓝绿的色彩关系，不出现深浅两套割裂观感。
- 字阶以宿主 `--dsh-content-font-size` 为基准按 Myceloom 比例换算，宿主字号设置仍然联动。
- 令牌只作用于工作台自有元素。宿主原生侧栏、原生会话、原生右栏和设置继续使用宿主 token，视觉保持 DSH 观感。
- 移植 Myceloom 的视觉语法：页头 eyebrow 小标签、11px uppercase 表头、胶囊徽章、强调色左竖条选中标记、等宽字体显示 ID 与 YAML、强调块与提示条、统一的按钮与表单控件配方、统一焦点环。
- 审阅组件的 14 处内联样式迁入共享样式表，清除 `sw-definition` 有类名无规则和 `sw-nav` 空占位选择器。
- 工作台外壳的顶栏高度与页面内边距按 Myceloom 基准调整，业务导航列宽度保持不变，留给后续信息架构批次。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `workbench-visual-language`: 将「使用锁版宿主的主题与字体 token」改为「使用工作台自有令牌层，以 Myceloom 为基准」，并补充视觉语法、明暗跟随、作用域边界与对比度要求。

## Impact

- 新增 `packages/semantic-plugin/src/workbench-tokens.css` 及其注入入口；改写 `packages/semantic-plugin/src/workbench.css`、`packages/semantic-fullpage/src/shell.css`、`packages/semantic-fullpage/src/client.tsx`、`packages/semantic-plugin/src/proposal-reviews.tsx`。
- 浏览器回归 `tests/workbench-styles.browser.mjs`、`tests/workbench.browser.mjs` 的颜色与字号断言改为读取工作台自有 token。
- 同步修订 `openspec/specs/workbench-visual-language/spec.md`，并在 `docs/workbench-visual-roadmap.md` 插入本批次。
- 不改动领域规则、接口、数据格式与依赖版本；锁版宿主仍为 DSH `0.2.2-rc.5`。
