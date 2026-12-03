# 交接说明：add-knowledge-object-workflows

本文件记录本变更当前的真实状态，供换机器接手时对齐口径。**它描述现状，不替代** `design.md`（决策）、`tasks.md`（任务）、`specs/knowledge-object-workflows/spec.md`（行为约定）和 `verification.md`（验收记录）；这些文件若与本文件冲突，以那些文件为准，并回来修正本文件。

起点提交：`d7396df`（已推送到 `origin/main`）。该提交包含本变更的首批实现：核心层工作流标记与契约扩展、三类对象的目录与表单、插件侧提案工具与审阅差异、新增测试，以及 30 张 Myceloom / DSH 对照截图。

## 1. 一句话状态

主体实现已经落地并有测试护底，**差的主要不是功能，而是浏览器回归、测试空洞和验收口径**。`tasks.md` 只勾选 4.1（1/6），与代码实际完成度（约 80%）明显脱节；`verification.md` 的「结果」一节写得比实际验证更满。

**接手时请以代码事实和实跑结果为准，不要按 `tasks.md` 的未勾选状态重做已经写好的部分。**

## 2. 换机器后的第一手实测结果

在 `d7396df` 上于 Windows 11 / Edge 158 实跑：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 92 passed / 0 failed（约 57s） |
| `npm run build` | 通过（fullpage 与 plugin 两个包） |
| `npm run validate:schema` | 通过（asset 40/40、field 9/9 路径映射，样例全部匹配） |
| `npx openspec validate add-knowledge-object-workflows --strict` | valid |
| `npm run test:browser` | **8 个用例，6 通过，2 失败**（均可复现，非偶发） |

浏览器回归的两个失败见第 3 节。修好之前，4.2 不能勾选。

## 3. 两个失败用例

### 3.1 `tests/workbench-styles.browser.mjs:253` —— 本次改动引入的回归

断言内容是：从导航「资产」按钮按 Tab 后，焦点应落到「变更」按钮。

导航顺序在本次改动中由 `[资产, 变更]` 扩为 `[资产, 字段, 领域知识, 指标, 变更]`（`packages/semantic-fullpage/src/workbench-panel.tsx:10-11`），因此 Tab 现在落在「字段」上。

处理方向：**改测试，不要改产品**。对照证据已经支持当前顺序——Myceloom 侧导航为 业务 / Assets / Fields / Metrics / 领域知识 / Changes / 开发工具（`evidence/myceloom-field-catalog.png`），对象目录同样排在 Changes 之前；DSH 侧为 业务 / 资产 / 字段 / 领域知识 / 指标 / 变更（`evidence/dsh-field-catalog.png`），原则一致。断言应改为匹配新顺序（从「资产」Tab 到「字段」）。

一处待对齐的小偏差：Myceloom 是 Fields → Metrics → 领域知识，DSH 是 字段 → 领域知识 → 指标，指标与领域知识的相对次序不同。按路线图「逐阶段前端对照与验收」，这种可对齐项应写成显式偏差说明或调整顺序，不要在验收记录里略过。

### 3.2 `tests/knowledge-object-workflows.browser.mjs:222-223` —— 新测试的预期与窄屏布局不符

失败点是找不到 `字段列表` 表里的 `order_state` 行按钮。

实测定位：在 390 × 850 窄屏下，**选中任一对象后，目录列表被详情面板整体取代**——页面上只有详情内容与「返回字段列表」按钮，表格和搜索框都不在可访问性树内（`getByRole('table')` 计数为 0，DOM 里 6 张表全部对辅助技术隐藏）。测试却假设窄屏下表格仍在。

处理方向：测试在窄屏断言前先点「返回字段列表」，再定位行按钮。同时确认「窄屏详情取代列表」是否符合阶段 1A 的窄屏导航要求；若要求列表与详情同屏可见，则改产品布局而不是改测试。

## 4. 各层完成度

### 4.1 核心层（`packages/semantic-core`）—— 主体完整

工作流标记（`changes/knowledge-object.ts`、`schema/change.schema.json:53`）、专用写入入口（`catalog/knowledge-store.ts:470-611`）、完整前后像与基线比较（`:620-653`）、冲突与恢复（`:613-618`、`:645-651`）、通用入口拒写受管记录（`:1065-1069`）均已实现且有测试覆盖。旧记录不带新字段仍合法，契约向后兼容。

一处需判断的设计归属：字段唯一性、领域关联卡存在性、指标依赖与计算口径这三条业务规则只存在于目录层（`fields/checks.ts:43-53`、`domain/checks.ts:46-77`、`metrics/catalog-validation.ts`、`metrics/dependency-graph.ts`），通过 `knowledge-store.ts` 的写入校验链路生效，但**没有写进 `changes/checks.ts`**。若认为变更层需要直接承载这些诊断，这是缺口；否则应在 `design.md` 记明「业务规则留在目录层，变更层只校验记录一致性」。

### 4.2 前端（`packages/semantic-fullpage`）—— 主体完整

字段、领域卡、独立指标三套目录、详情、专用表单、枚举编辑、Markdown 正文、计算口径编辑、资产用法、对象历史入口全部落地，无 TODO 或空实现。导航接入见 `workbench-panel.tsx:58-93`（懒加载、每类对象独立选中态、跨页跳转）。

### 4.3 插件侧（`packages/semantic-plugin`）—— 主体完整，四处缺口

`submit_field_proposal` / `submit_domain_proposal` 已注册进 DSH 原生会话（`host.ts:316`），审阅路由、差异定位、返回原会话、`applying` 态「继续批准」均已实现。

缺口：

1. **提案工具没有接字段元数据**：`knowledge-proposal-tool.ts` 不引用 `field-metadata.ts`，`field` 参数是 `additionalProperties: true` 的自由对象（`:9-15`），模型看不到语义类型、枚举结构和字段说明，只能提交后靠服务端报错纠偏。字段元数据目前只服务人工表单与差异渲染。
2. **更新补丁的合法顶层键未写进工具描述**：白名单在 `semantic-core/src/changes/keys.ts:46-63`，工具描述只说「只给顶层变更」（`knowledge-proposal-tool.ts:26`）。
3. **领域卡与指标没有模型清单**：`review-comparison.tsx:15-16` 中 `domain`、`metric` 为 `undefined`，差异分区退化为硬编码中文标签；仓库内不存在 `domain-model.json`。
4. **提案的对象 ID 由模型自带，不是宿主分配**：`knowledge-proposal-tool.ts:13` 要求模型给 `id`，与 `design.md:17`「新建时由宿主分配对象和审计 ID」不一致（人工路径一致）。另 `proposer` 固定为 `dsh-assistant`（`:52`）、审阅人固定为 `dsh-owner`（`host.ts:29`）。

### 4.4 测试 —— 覆盖度不错，但有明确空洞

**未覆盖的具体能力：**

| 缺口 | 位置 |
| --- | --- |
| HTTP 层 metric 人工维护（列表、保存、写前校验）完全未测 | `tests/host.test.mjs:256` 只跑 `['field','domain']` |
| HTTP 层续做入口未测 | `packages/semantic-plugin/src/host.ts:276` |
| field 与 metric 的中断重试未测 | `tests/knowledge-object-workflows.test.mjs:167-170` 参数化只覆盖 domain |
| 字段重名在**提案路径**被拒无断言 | 规则在 `fields/checks.ts:44-50`，只有人工写入路径有断言 |
| 领域卡自引用、重复关联两条规则无断言 | `domain/checks.ts:52-66` |
| 人工编辑路径下关联卡缺失的拒绝无断言 | — |
| 指标名唯一性、循环依赖未测 | `metrics/catalog-validation.ts:133-138`、`:76-78` |
| 未认证矩阵只覆盖三个端点 | `tests/knowledge-object-proposals.browser.mjs:40-42` |

## 5. 产品侧待补（按优先级）

1. 提案工具接入 `field-metadata.ts`，并把补丁白名单键写进工具描述（补上 4.3 的 1、2）。
2. 变更列表增加「记录来源」筛选（人工编辑 / 提案 / 资产依赖包）；现在只能靠文档类型、状态、提案人三个维度组合过滤（`changes.tsx:82-96`）。
3. 领域卡关联编辑换成按名称选择器并标出可用性；现在只有自由文本加 `datalist`（`knowledge-object-fields.tsx:166-170`），与资产侧的 `asset-binding-picker` 体验不一致。
4. 字段唯一性、领域引用、指标依赖补前端预检或表单内联提示；现在只在右侧校验栏出现服务端诊断。
5. 指标目录区分「独立维护」与「随资产依赖包发布」；现在两类同列一张表，只有变更页靠 `asset-import` 记录区分（`changes.tsx:52`、`:120`）。
6. 从对象页发起 Agent 提案时不预填目标对象上下文（`workbench-panel.tsx:16`、`:44`）。

删除与改名不在本批范围，由路线图第 3 批 `add-reference-safe-delete-and-rename` 交付。

## 6. 文档口径需要修正的地方

- **`tasks.md`**：只有 4.1 勾选。1.1 / 2.1 / 3.1 的主体功能已实现，应按实跑结果逐条核对后更新；4.2 在浏览器回归转绿前不能勾。
- **`verification.md`**：「结果」一节（`:25-28`）写得像全部验收通过。逐条对照实跑结果后改写，未覆盖的写成明确的待办，不要沿用原文断言。
- **`design.md`**：若确认业务规则留在目录层，把该决定写进 `## Decisions`，并在 `## Alternatives considered` 记下被否方案。

## 7. 环境前提

- 锁版宿主 DSH `0.2.2-rc.5`，由 `scripts/dev.mjs` 拉起；浏览器测试自带宿主，不需要预先启动服务。
- **必须先 `npm ci` 和 `npm run build`**：`tests/host.test.mjs:11` 导入的是 `packages/semantic-plugin/lib/host.js` 构建产物，`packages/*/lib/` 已被 `.gitignore` 忽略，缺构建产物会跑到旧 bundle。
- 浏览器测试用 `chromium.launch({ channel: process.env.SEMANTIC_BROWSER_CHANNEL })`（`tests/knowledge-object-workflows.browser.mjs:43`）。不设该变量时用 Playwright 自带 chromium（需 `npx playwright install chromium`）；本机实测设 `SEMANTIC_BROWSER_CHANNEL=msedge` 可用。
- 浏览器测试不需要外网、真实模型或真实 Myceloom 实例：模型响应由 `tests/support/proposal-model.mjs` 的本地 SSE 服务合成，目录与 DSH home 都指向临时目录。

## 8. 建议的下一步顺序

1. 修 3.1 与 3.2 两个失败用例（先确认导航顺序与窄屏布局的产品意图，再决定改测试还是改产品）。
2. 补 4.4 表中的测试空洞，优先 HTTP 层 metric 与 field/metric 中断重试。
3. 补 5.1 提案工具的元数据接线。
4. 在锁版 DSH 上按路线图「逐阶段前端对照与验收」逐对象走查，把结果写进 `verification.md`。
5. 据实更新 `tasks.md` 勾选，再按 `AGENTS.md` 归档。

## 9. 不要做的事

- 不要按 `tasks.md` 未勾选就重写已实现的目录、表单、提案工具或差异渲染。
- 不要把 `verification.md` 现成的「结果」当作已验证结论直接引用。
- 不要在未核对 Myceloom 对照顺序前就改导航顺序的断言（顺序已核对，见 3.1；但指标与领域知识的相对次序仍需决定是改产品还是写偏差说明）。
