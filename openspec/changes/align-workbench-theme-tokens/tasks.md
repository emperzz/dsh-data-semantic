## 1. 主题覆盖层

- [ ] 1.1 新增 `packages/semantic-plugin/src/workbench-theme.ts`，导出工作台 token 覆盖层定义与注册函数，来源标识用 `semantic-workbench`
- [ ] 1.2 按设计文档的映射表写入 13 个语义别名的浅色取值（Myceloom 原值）与深色取值（宿主内置深色取值副本），文件头标注宿主版本与取值来源
- [ ] 1.3 在注册函数中检查 `ctx.theme` 存在，缺失时跳过覆盖而不抛出
- [ ] 1.4 在 `packages/semantic-plugin/src/client.tsx` 与 `packages/semantic-fullpage/src/client.tsx` 调用注册函数，并在入口卸载时调用返回的 disposer
- [ ] 1.5 在 `packages/semantic-plugin/package.json` 的 `dsh.client.inject` 补上 `@deepseek-ai/dsh-client-ui-theme`

## 2. 样式表改用宿主 token

- [ ] 2.1 在共享样式表中删除 `--sw-accent`、`--sw-risk`、`--sw-selected` 三个自建色值定义
- [ ] 2.2 把 `--sw-bg`、`--sw-surface`、`--sw-border`、`--sw-text`、`--sw-muted` 替换为 `--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-border-l2`、`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`
- [ ] 2.3 把强调、选中、风险等引用点改为对应的宿主 token（`--dsw-alias-brand-primary`、`--dsw-alias-interactive-bg-hover-accent`、`--dsw-alias-state-error-primary`）
- [ ] 2.4 删除样式表 `:19` 处 `:root body[data-ds-dark-theme]` 的手工深色分支
- [ ] 2.5 在共享样式表与外壳样式表中检查不存在残留的十六进制颜色取值

## 3. 差异与状态语义色

- [ ] 3.1 把差异表中变更前的取值改为 `--dsw-alias-file-diff-deleted-bg`，变更后的取值改为 `--dsw-alias-file-diff-added-bg`
- [ ] 3.2 为差异行首加入 `--dsw-alias-file-diff-added-gutter` 与 `--dsw-alias-file-diff-deleted-gutter` 标记
- [ ] 3.3 把审批列表与资产历史的状态文本改为 `--dsw-alias-state-*` 语义色，覆盖待审、批准待结算、已批准、已拒绝、已保存与空闲六种状态

## 4. 字号与字体族

- [ ] 4.1 把样式表中写死的字号改为宿主字体刻度的 `-font-size` 与 `-font-weight` token
- [ ] 4.2 把标识符类名（如 `<code>`、`.sw-id`）的字体改为 `--dsw-font-family-code`
- [ ] 4.3 把正文字体改为 `--dsw-font-family`，确认用户字体设置在工作台生效

## 5. 验证

- [ ] 5.1 在浏览器中核对工作台四个业务页在浅色与深色两种模式下的呈现，并核对同屏的原生会话与原生侧栏使用同一套配色
- [ ] 5.2 核对差异表在两种模式下变更前后可区分，状态色在两种模式下可区分
- [ ] 5.3 核对主按钮、链接与焦点环在新的强调色下对比度可用
- [ ] 5.4 运行 `npm run typecheck`、`npm run build`、`npm test`
