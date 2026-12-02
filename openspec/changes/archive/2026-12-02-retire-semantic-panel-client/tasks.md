## 1. 修订未开始变更的工件

- [x] 1.1 在 `openspec/changes/align-workbench-theme-tokens/design.md` 把主题覆盖层的注册方改为全页客户端入口，删除插件面板路径的降级说明
- [x] 1.2 在同变更的 `proposal.md`、`specs/workbench-visual-language/spec.md` 与 `tasks.md` 去掉语义插件面板的表述，删除给插件包补 `@deepseek-ai/dsh-client-ui-theme` 的任务
- [x] 1.3 在 `openspec/changes/port-review-interaction-patterns/proposal.md` 与 `specs/semantic-workbench/spec.md` 删除面板内的差异呈现与批准门控表述与场景
- [x] 1.4 对这两个变更分别运行 `openspec validate <change> --strict`

## 2. 删除面板客户端入口

- [x] 2.1 删除 `packages/semantic-plugin/src/client.tsx`
- [x] 2.2 删除只被面板引用的 `packages/semantic-plugin/src/asset-editor.tsx`
- [x] 2.3 删除 `packages/semantic-plugin/src/status.ts`，并从 `packages/semantic-plugin/src/host.ts` 移除就绪状态路由的注册

## 3. 插件包降级为实现库

- [x] 3.1 删除 `packages/semantic-plugin/cordis.patch.yml`
- [x] 3.2 在 `packages/semantic-plugin/package.json` 删除 `exports["./client"]`、`dsh.client` 段与 `dsh.bundle.patch`，并从 `files` 移除 `cordis.patch.yml`
- [x] 3.3 从 `packages/semantic-plugin/package.json` 的 `peerDependencies` 删除只服务客户端入口的 `dsh-client-ui-layout`、`dsh-client-ui-renderer`、`dsh-client-ui-sidebar`、`dsh-client-ui-slots`，并刷新 `package-lock.json`

## 4. 清理开发装配路径与回归

- [x] 4.1 从 `scripts/dev.mjs` 删除 `semantic-workbench-panel` profile 与 `--profile` 选项
- [x] 4.2 从 `tests/support/dev-host.mjs` 删除 `options.profile` 参数
- [x] 4.3 从 `tests/workbench-styles.browser.mjs` 删除以面板为对象的第一项回归
- [x] 4.4 把 `tests/host.test.mjs` 的路由挂载释放用例改用资产列表路由
- [x] 4.5 把 `tests/dev.test.mjs` 端口占用用例的未认证与认证核对改用资产列表路由
- [x] 4.6 从 `README.md` 删除面板 profile 的说明

## 5. 记录决定与验证

- [x] 5.1 在 `docs/workbench-visual-roadmap.md` 写明全页工作台是唯一操作面、语义插件面板退役
- [x] 5.2 运行 `npm run typecheck`、`npm run build`、`npm test`
- [x] 5.3 运行 `npm run test:browser`，核对面板退役后全页的资产审批与指标提案路径仍然成立
- [x] 5.4 运行 `openspec validate retire-semantic-panel-client --strict` 与 `openspec validate --specs --strict`
- [x] 5.5 写验收记录，写明已验证的行为与仍待验证的部分
