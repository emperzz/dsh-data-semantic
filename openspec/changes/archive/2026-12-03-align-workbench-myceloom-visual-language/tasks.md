## 1. 令牌层

- [x] 1.1 新建 `packages/semantic-plugin/src/workbench-tokens.css`，在工作台自有根上声明 Myceloom 基准的颜色、圆角、字阶与阴影；字阶以 `--dsh-content-font-size` 按比例换算。
- [x] 1.2 补齐令牌层的暗色一组取值，由 `body[data-ds-dark-theme]` 驱动切换；逐档核算正文、弱化文本、徽章与强调色上的前景色对比度。
- [x] 1.3 删除 `workbench.css` 中重复的别名声明块，改为消费令牌层；新增 `--sw-on-accent` 区分强调色上的前景色。
- [x] 1.4 在 `workbench-styles.ts` 导出令牌表注入函数，使用独立 marker 复用 `injectStyle`，由全页客户端在共享样式表之前注入。

## 2. 视觉语法

- [x] 2.1 移植页头 eyebrow 小标签、大写紧凑表头、胶囊徽章、强调浅底加左竖条的选中标记，以及表格数值等宽对齐。
- [x] 2.2 移植等宽字体显示标识与 YAML、强调块与提示条、统一按钮与表单控件配方，并统一 `:focus-visible` 焦点环。
- [x] 2.3 调整全页顶栏高度与工作台页面内边距；为承载宿主内容的 `.sw-native-panel` 补显式宿主底色，避免边界渗漏。
- [x] 2.4 保留差异、状态与选中的文字线索，颜色只作辅助，两套明暗取值下均可辨。

## 3. 结构清理

- [x] 3.1 把 `proposal-reviews.tsx` 的 14 处内联样式迁入 `workbench.css` 的 `.sw-review-*` 类，启用已预留的 `.sw-review-workbench` 作用域。
- [x] 3.2 补 `asset-directory.tsx` 使用但无规则的 `sw-definition`，移除无对应元素的 `sw-nav`。
- [x] 3.3 扩展 `scripts/compare-stylesheets.mjs`，报告令牌表之外的字面颜色与字阶。

## 4. 验收

- [x] 4.1 更新 `tests/workbench-styles.browser.mjs` 与 `tests/workbench.browser.mjs` 的颜色与字号断言改读 `--sw-*`，补「工作台令牌与宿主原生 token 不串色」与对比度断言。
- [x] 4.2 在锁版 DSH 全页 profile 对 Myceloom `d0d8346` 采集 1440×900 与 390×850 的明暗双端截图，写入 `evidence/`。
- [x] 4.3 核对 `assertNativeStyles` 仍通过，原生侧栏、会话与设置的计算样式不变。
- [x] 4.4 运行 `openspec validate align-workbench-myceloom-visual-language --strict`、类型检查、构建与仓库及浏览器回归。
- [x] 4.5 在 `docs/workbench-visual-roadmap.md` 插入 1B2 批次并记录必要偏差。

## 5. 实施中的偏差

- [x] 5.1 令牌作用域从 `.sw-frame` 收窄为工作台自有根（`.sw-top`、`.sw-business-nav`、`.sw-workbench`、`.sw-page`、`.sw-review-workbench`、`.sw-resize`），避免原生侧栏与会话继承工作台令牌。
- [x] 5.2 工作台内的宿主按钮改读工作台色板：作用域内覆盖按钮填充、前景、描边与圆角 token，原生区域不受影响。
- [x] 5.3 状态徽章由左侧竖条改为胶囊底色，四种状态底色互不相同；回归断言相应改为读取 `backgroundColor`。
