# 退役语义插件面板 · 验收记录

2026-12-02，在 Windows 11、Node.js `24.13.1`、npm `11.8.0` 和本机 Google Chrome（`SEMANTIC_BROWSER_CHANNEL=chrome`）上验证。所有宿主使用新建的专用 DSH_HOME。

## 实际命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过。工作区内不再有面板客户端入口与就绪状态模块的引用 |
| `npm run build` | 通过。插件包只产出 `lib/host.js`，全页包产出 `lib/client.js` |
| `npm test` | 74 项通过，0 项失败 |
| `npm run test:browser` | 5 项通过，0 项失败。面板那条回归已删除，其余四项覆盖全页的资产审批、指标提案、表单编辑与差异呈现 |
| `openspec validate retire-semantic-panel-client --strict` | 通过 |
| `openspec validate --all --strict` | 12 项通过，0 项失败 |
| `npm install --package-lock-only --offline` | 通过。锁文件同步了插件包 peerDependencies 的删除 |

## 删除范围核对

| 类别 | 内容 |
| --- | --- |
| 面板客户端入口 | `packages/semantic-plugin/src/client.tsx` |
| 只被面板引用的组件 | `packages/semantic-plugin/src/asset-editor.tsx` |
| 只服务面板的宿主接口 | `packages/semantic-plugin/src/status.ts` 与 `api/semantic-workbench.status` 路由 |
| 独立安装能力 | `packages/semantic-plugin/cordis.patch.yml`、`dsh.bundle.patch`、`exports["./client"]`、`dsh.client` 段 |
| 只服务客户端入口的依赖声明 | `dsh-client-ui-layout`、`dsh-client-ui-renderer`、`dsh-client-ui-sidebar`、`dsh-client-ui-slots` |
| 开发装配路径 | `scripts/dev.mjs` 的 `semantic-workbench-panel` profile 与 `--profile` 选项、`tests/support/dev-host.mjs` 的 `options.profile` |

保留项核对：插件包的宿主入口、三个提案工具、五条审阅接口、审阅组件（`proposal-reviews.tsx`、`asset-diff.tsx`）、共享样式表（`workbench.css`）与注入辅助（`style.ts`、`workbench-styles.ts`）全部保留；全页包的 `host.mjs` 继续再导出插件的 `apply`。全页客户端入口对插件组件与共享样式表的相对路径引用未变。

仓库内 `grep` 核对：`packages/`、`tests/`、`scripts/` 中已无 `semantic-workbench.status`、`statusPath`、`isWorkbenchStatus`、`WorkbenchStatus` 的引用，也无 `packages/semantic-plugin/cordis.patch.yml` 的引用。`.dsh/` 下留有此前运行产生的本地 profile 目录，其中仍含旧的插件 bundle 记录，属于未纳入版本控制的运行产物。

## 覆盖范围核对

被删除的三条面板形态要求与 `fullpage-asset-workflow` 能力的现有要求逐项对照：

| 被删要求覆盖的行为 | 全页能力的对应要求或场景 |
| --- | --- |
| 创建提案的列出、候选、理由、证据、会话来源 | `审批和历史展示资产变更` |
| 批准、拒绝与可选意见 | `审批和历史展示资产变更` |
| 待结算记录复用原审批继续执行 | `恢复待结算记录` |
| 资产创建与指标的既有入口 | `验证现有创建及指标入口` |
| 指标提案的创建、更新、冲突提示 | `审批和历史展示资产变更`、`直改冲突后从同一会话重提` |

面板的"从原生侧栏打开并返回会话"由全页的 `独立全页工作台保留宿主会话与设置` 承担，其 `在工作台保持原会话` 场景已覆盖会话标识不变。

## 两个未开始变更的工件修订

- `align-workbench-theme-tokens`：主题覆盖层的注册方由"两个客户端入口"改为全页客户端入口；`proposal.md` 与 `specs/workbench-visual-language/spec.md` 去掉语义插件面板的表述；删除"给插件包补 `@deepseek-ai/dsh-client-ui-theme`"的任务。主题 token 契约、明暗成对覆盖、差异语义色与状态语义色的范围不变。
- `port-review-interaction-patterns`：删除 `proposal.md` 里 `semantic-workbench` 一项 Modified Capabilities，以及整个 `specs/semantic-workbench/spec.md` 增量（该增量修改的要求正随本次退役删除）。差异呈现、定位反馈、兄弟冲突并显与批准门控的范围与任务不变，全页侧的要求保留在既有的 `fullpage-asset-workflow` 增量中。

两个变更各自重新运行 `openspec validate <change> --strict` 均通过。

## 主规格同步

归档前把本变更的增量应用到 `openspec/specs/semantic-workbench/spec.md`：删除三条面板形态要求，把共享视觉样式要求按 RENAMED 与 MODIFIED 改写为面向全页工作台。现行 Purpose 原文描述"从原生侧栏打开工作台、读取宿主侧服务状态"，随面板退役一并改写为"从 DSH 会话提交资产提案，并让全页工作台的审阅内容沿用共享视觉样式"。同步后 `semantic-workbench` 规格与全量严格校验均通过。

## 仍待验证

- 插件包重命名：退役后 `dsh-semantic-plugin` 不再是插件，但保留原名以免牵动全页包的清单、`host.mjs`、构建脚本与工作区。改名属于独立的打包整理。
- 插件包的发布形态：它仍可被 `npm publish`，但不再是可独立安装的 bundle。若要与全页包的发布保持一致，需要单独确认。
- 本次浏览器回归只在 Google Chrome 上执行，未覆盖其他浏览器引擎。
- `align-workbench-theme-tokens` 等后续变更落地后，主题覆盖层与共享样式表的叠加效果需要重新核对。
