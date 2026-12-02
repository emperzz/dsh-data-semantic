## Context

本变更是 [语义工作台视觉与审阅体验改进路线图](../../../docs/workbench-visual-roadmap.md) 五个变更之一。开工前先读该文档的"共享事实"与"变更清单与执行顺序"两节，确认本变更的前置是否已就绪。

宿主 DSH 0.2.2-rc.5 的浏览器端提供完整的 token 体系（`@deepseek-ai/dsh-client-ui-theme`），分四层：

| 层 | 前缀 | 说明 |
| --- | --- | --- |
| 静态色板 | `--dsw-static-<hue>-<step>` | 原始色，含 `deepseek`、`neutral-bluish`、`blue`、`green`、`amber`、`red`、`violet` 与透明度变体 |
| 语义别名 | `--dsw-alias-<role>` | 约 120 个，含 `bg-layer-1/2/3`、`border-l1..l4`、`label-primary/secondary/tertiary`、`brand-primary`、`state-*`、`interactive-bg-*`、`code-diff-*`、`file-diff-*` |
| 组件专用 | `--dsw-specific-<component>` | 22 个，含 `sidebar-fill`、`sidebar-nav-item-active`、`menu`、`selector` 等 |
| 基础轴 | `--dsw-radius-*`、`--dsw-font-*`、`--dsh-hairline-width` | 圆角与字体刻度 |

主题运行时 `ThemeRuntime` 提供两条通道：

- `ctx.theme.register(definition)` —— 注册一个可选主题（`{ id, colorScheme: 'light' | 'dark', tokens: Record<string,string>, icons? }`），内置只有 `light`、`dark` 两个；用户需在外观设置里手动选择。
- `ctx.theme.overrideTokens(source, tokens)` —— 叠加覆盖层，`tokens` 必须是 `Record<string, { light, dark }>`，裸字符串会抛错；同一 `source` 再次调用会整体替换该层，返回的 disposer 只拆除本层。

覆盖层按 `seq` 叠加、后层逐 token 覆盖，取值按当前明暗模式选择，最终由 `ThemePresenter` 写到 `document.body` 的内联 CSS 变量上。

当前工作台的实际用色（`packages/semantic-fullpage/src/workbench.css`）：

| 位置 | 现状 |
| --- | --- |
| `:7` | `--sw-accent: #176960` 自建强调色 |
| `:9` | `--sw-risk: #a53428` 自建风险色 |
| `:8` | `--sw-selected` 由强调色 9% 混入底色得到 |
| `:19` | 唯一的深色分支，`:root body[data-ds-dark-theme]` 下只覆盖强调色与风险色 |
| 其余 | 引用 `--dsw-alias-bg-layer-1/2`、`--dsw-alias-border-l2`、`--dsw-alias-label-primary/secondary`、`--dsw-specific-sidebar-fill` |

参照设计来自 Myceloom（对照基线 `d0d8346`）。其 `web/src/styles/tokens.css` 定义了 17 个颜色 token，采用冷灰底色加蓝绿强调色的配色：

```
--color-page #f3f6fa          --color-surface #fbfcfe
--color-surface-raised #ffffff --color-text #263445
--color-muted #6f7f93         --color-faint #93a1b3
--color-border #dfe6ef        --color-border-strong #c9d5e3
--color-accent #3d7a8c        --color-accent-strong #2f6373
--color-accent-soft #eaf2f8   --color-success #2f7d5d
--color-success-soft #e8f4ee  --color-danger #b4514c
--color-danger-soft #f8eceb   --color-warning #9a6b2f
--color-warning-soft #fbf3e6
```

该 token 表只有 `:root` 一个块，`web/index.html` 明确声明 `color-scheme: content="light"`，仓库内 `prefers-color-scheme` 与 `data-theme` 零命中——Myceloom 没有深色调色板。但其所有样式表只引用 `var(--color-*)`，token 层是唯一耦合点，这使得"换一套取值"不需要改任何组件样式。

## Goals / Non-Goals

**Goals:**

- 工作台与语义插件面板的全部颜色来自宿主 token，不再有自建色值。
- 用户切换宿主明暗模式、字号或字体族时，工作台跟随。
- 差异与状态有明确的语义配色，不复用选中态或普通文本色。
- 覆盖层是全局的：工作台、原生会话面板、原生侧栏与设置使用同一套配色。

**Non-Goals:**

- 不重新设计宿主自身的视觉，只提供别名层的取值覆盖。
- 不移植 Myceloom 的字体栈与字号刻度。Myceloom 的 `--font-ui` 写死 `system-ui, "Noto Sans SC", "Microsoft YaHei"`，与宿主的 `--dsh-font-family-text` 用户设置冲突；本变更只把工作台的字号与字体族改为引用宿主字体 token。
- 不实现 Myceloom 的产品外壳（页头、契约徽标、导航分组），那属于 `align-fullpage-shell-visuals` 变更的范围。
- 不改动领域契约、接口路径与写入规则。

## Decisions

1. **用 `overrideTokens` 覆盖层，不用 `register` 注册主题。**

   理由：覆盖层跨主题生效，用户把宿主切到 `light`、`dark` 或 `system` 时工作台都跟随，无需先在工作台里选中一个特定主题。`register` 出来的主题有单一 `colorScheme`，无法同时提供明暗两套取值，且需要用户在外观设置里主动选择，默认为浅色会在用户处于深色模式时产生割裂。

   `register` 仍可作为后续可选增强（注册一个"Myceloom 风"主题供用户挑选），但不能替代覆盖层，两者是叠加关系。

2. **明暗成对取值中，浅色取 Myceloom 原值，深色取宿主内置深色调色板对应值。**

   理由：Myceloom 没有深色调色板，手工推导一套深色值需要额外判断对比度，且一旦工作台与宿主原生面板（会话、侧栏、设置）用了不同的深色底色，同一页面上会出现两种深色。直接沿用宿主内置深色取值可保证工作台与原生面板在深色模式下完全同调，同时浅色模式下呈现 Myceloom 的配色。

   备选：为 Myceloom 色板手工推导深色值。排除——收益是"更统一的 Myceloom 风格"，代价是深色下工作台与原生面板割裂，且对比度需要逐项验证。

3. **覆盖范围是全局别名层，因此影响宿主全部界面。**

   理由：工作台与原生会话、原生侧栏并排显示，局部覆盖会让工作台单独成为异色块。覆盖 `--dsw-alias-brand-primary` 会同时改变宿主主按钮的强调色，这正是"同一套视觉语言"的含义。

   代价是原生界面的观感也随之变化，需要在浏览器中核对主要界面（会话、侧栏、设置、工作台四个业务页）在明暗两种模式下的可读性。

4. **token 映射表如下。** 浅色列取 Myceloom 原值；深色列取宿主 `--dsw-alias-*` 的内置深色取值，处理方式见下一条决策。

   | 语义 | Myceloom token | 浅色取值 | 宿主 token |
   | --- | --- | --- | --- |
   | 应用底色 | `--color-page` | `#f3f6fa` | `--dsw-alias-bg-base` |
   | 一级表面 | `--color-surface-raised` | `#ffffff` | `--dsw-alias-bg-layer-1` |
   | 二级表面 | `--color-surface` | `#fbfcfe` | `--dsw-alias-bg-layer-2` |
   | 主文本 | `--color-text` | `#263445` | `--dsw-alias-label-primary` |
   | 次文本 | `--color-muted` | `#6f7f93` | `--dsw-alias-label-secondary` |
   | 三级文本 | `--color-faint` | `#93a1b3` | `--dsw-alias-label-tertiary` |
   | 细边框 | `--color-border` | `#dfe6ef` | `--dsw-alias-border-l1` |
   | 强边框 | `--color-border-strong` | `#c9d5e3` | `--dsw-alias-border-l2` |
   | 强调 | `--color-accent` | `#3d7a8c` | `--dsw-alias-brand-primary` |
   | 强调底 | `--color-accent-soft` | `#eaf2f8` | `--dsw-alias-interactive-bg-hover-accent` |
   | 成功 | `--color-success` | `#2f7d5d` | `--dsw-alias-state-success-primary` |
   | 危险 | `--color-danger` | `#b4514c` | `--dsw-alias-state-error-primary` |
   | 警告 | `--color-warning` | `#9a6b2f` | `--dsw-alias-state-warn-primary` |

   覆盖只列出的语义别名，不覆盖 `--dsw-specific-*` 与 `--dsw-static-*`：前者是组件专用表面，覆盖会波及宿主组件的既有观感；后者是原始色板，语义别名已经引用它们。

5. **深色取值不硬编码。** 宿主深色取值定义在 `@deepseek-ai/dsh-client-ui-theme` 的样式表中，由 `ThemePresenter` 在 `body[data-ds-dark-theme]` 下应用。覆盖层必须提供成对值，因此实现时需要一份深色取值的显式副本。

   处理方式：在实现阶段从宿主主题样式表读出当前深色取值，作为覆盖层 `dark` 字段的初值写入代码，并在文件头注明来源与宿主版本；宿主升级导致取值变化时，该副本需要同步更新。为降低这个维护负担，覆盖层只覆盖上表列出的 13 个别名，其余 token 继续使用宿主值。

6. **差异语义色使用宿主现成 token。** 宿主提供 `--dsw-alias-code-diff-added`、`--dsw-alias-code-diff-deleted`、`--dsw-alias-file-diff-added-bg`、`--dsw-alias-file-diff-deleted-bg`、`--dsw-alias-file-diff-added-gutter`、`--dsw-alias-file-diff-deleted-gutter`、`--dsw-alias-file-diff-added-marker`、`--dsw-alias-file-diff-deleted-marker`，当前一个都没被使用。

   现有 `workbench.css:112` 用 `background: var(--sw-selected)`（选中蓝）表示变更后的取值，语义错误——"变更后"不是"被选中"。改为按列角色区分：变更前用 `--dsw-alias-file-diff-deleted-bg`，变更后用 `--dsw-alias-file-diff-added-bg`，行首标记用对应的 gutter 与 marker token。

7. **状态色使用 `--dsw-alias-state-*`。** 宿主提供 `state-success-primary/secondary/tertiary`、`state-warn-primary/secondary/tertiary`、`state-warn-label`、`state-error-primary/secondary`、`state-idle-primary`、`state-done-primary`。工作台的四种状态映射：

   | 工作台状态 | 宿主 token |
   | --- | --- |
   | 待审 | `--dsw-alias-state-warn-primary` |
   | 批准待结算 | `--dsw-alias-state-warn-label` |
   | 已批准 | `--dsw-alias-state-success-primary` |
   | 已拒绝 | `--dsw-alias-state-error-primary` |
   | 已保存 | `--dsw-alias-state-done-primary` |
   | 空闲 | `--dsw-alias-state-idle-primary` |

8. **字号与字体族改用宿主字体 token。** 宿主提供 `--dsw-font-xxxs-11`、`--dsw-font-xxs-12`、`--dsw-font-xs-13`、`--dsw-font-s-14`、`--dsw-font-m-18`、`--dsw-font-l-20`、`--dsw-font-xl-24` 等刻度，每个刻度分解出 `-font-family`、`-font-size`、`-font-style`、`-font-weight`、`-line-height`，以及 `--dsw-font-family`（用户字体列表在前）与 `--dsw-font-family-code`（等宽，用于标识符）。

   工作台当前在 `workbench.css` 写死 `font-size: 12px`、`13px`、`17px`、`25px` 等，并在 `asset-form.tsx:93-96` 用等宽语义弱化区分标识符。改为引用宿主刻度后，工作台与原生面板字号一致，标识符统一用 `--dsw-font-family-code`。

   Myceloom 的字号刻度（11/12/13/15/22）与宿主刻度（11/12/13/14/18/20/24）不完全一致，采用宿主刻度，不额外引入 Myceloom 的刻度。

9. **主题覆盖逻辑放在插件包，两个客户端入口共用。** 新增 `packages/semantic-plugin/src/workbench-theme.ts`，导出一个注册函数；`packages/semantic-plugin/src/client.tsx` 与 `packages/semantic-fullpage/src/client.tsx` 各自调用。来源标识统一用 `'semantic-workbench'`，同一来源重复调用会整体替换该层。

10. **插件客户端依赖声明补上主题插件。** `packages/semantic-plugin/package.json` 的 `dsh.client.inject` 当前没有 `@deepseek-ai/dsh-client-ui-theme`。标准 DSH Web 的浏览器名册里已包含该插件（`@deepseek-ai/dsh-web-app/cordis.patch.yml:258-259`），运行时可用，但显式声明依赖才能保证注入顺序与契约清晰，与全页 bundle 的声明方式一致。

## Risks / Trade-offs

- **[全局覆盖改变宿主原生界面观感]** → 这是本变更的目标而非意外，但必须核对宿主主要界面。浏览器回归覆盖会话面板、原生侧栏、设置页与工作台四个业务页，在明暗两种模式下检查对比度与状态可辨识度。
- **[深色取值存在副本，宿主升级后可能失配]** → 只覆盖 13 个别名，副本集中在单个模块并在文件头标注宿主版本；深色取值失配表现为工作台在深色下偏亮或偏暗，不影响功能。
- **[强调色改变后宿主主按钮对比度变化]** → Myceloom 的 `#3d7a8c` 比 DSH 默认品牌色更暗，浅色底上的白字对比度更高，深色底上则需要核对。在浏览器中核对主按钮、链接与焦点环。
- **[插件面板路径此前没有主题依赖，运行时 `ctx.theme` 可能未就绪]** → 通过依赖声明保证；同时在注册前检查 `ctx.theme` 存在，缺失时跳过覆盖而不抛出，使面板路径在缺少主题插件时仍可降级运行。
- **[同时装配两个入口时覆盖层被注册两次]** → 同一 `source` 的第二次调用会整体替换该层，不会叠加两份；返回的 disposer 在入口卸载时调用即可。

## Migration Plan

1. 新增主题覆盖模块，先只覆盖 13 个别名，在浏览器中核对明暗两套取值。
2. 把共享与外壳样式表里的自建色值替换为宿主 token，删除 `:19` 的手工深色分支。
3. 把差异视图改为差异语义色，状态改为语义状态色。
4. 把字号与字体族改为宿主字体 token。

回滚只需移除覆盖层的注册调用并恢复样式表中的 token 引用，无数据迁移、无接口变更。
