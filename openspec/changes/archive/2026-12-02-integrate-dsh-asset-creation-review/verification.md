# 阶段 3B 验收记录

2026-12-02，在 Windows、Node.js 24.13.1、npm 11.8.0 和 Chrome 上验收。宿主使用项目锁定的 DeepSeek Harness `0.2.2-rc.5`。会话测试使用全新 DSH_HOME、显式指定的独立知识目录和本地 Messages 测试端点。

## 命令与结果

| 命令 | 结果 |
| --- | --- |
| `openspec validate integrate-dsh-asset-creation-review --strict` | 实施前通过。补充独立安装及续批场景后，在修改对应实现前再次通过。 |
| `openspec validate --all --strict` | 两项变更及三份现行规格均通过。 |
| `npm run validate:schema` | 五类契约、两份模型清单和契约正反例通过。 |
| `npm run typecheck`、`npm run build` | 均通过。 |
| `npm test` | 49 项通过，覆盖领域冲突、重试及两处进程中断，也覆盖宿主来源绑定、权限、续批和插件释放。 |
| `$env:SEMANTIC_BROWSER_CHANNEL='chrome'` 后运行 `npm run test:browser` | 2 项通过，覆盖状态加载与失败、真实会话提案、页面审阅、返回会话及重启后的查询。 |
| `npm pack --workspace dsh-semantic-plugin --dry-run` | 包内含宿主入口、浏览器入口、装配补丁及六份 JSON Schema。 |
| `npm pack --workspace dsh-semantic-plugin` 后在工作区外安装包及 `@deepseek-ai/dsh@0.2.2-rc.5` | 在独立 profile 从安装包启动真实宿主，无需安装 `dsh-semantic-core`。带绝对 `catalogRoot` 的插件创建五个知识子目录。无认证请求返回 401，认证后的状态和空提案列表均返回 200。 |

全量项目测试沿用阶段 3A 的 Windows 验收方式。测试进程将 `TEMP` 和 `TMP` 指向完整路径，确保锁清理测试的故障注入按仓储解析后的路径匹配。

## 场景证据

- 在一个新建 DSH 会话中发起 `analytics.orders` 和 `analytics.returns`。本地模型端点向真实 DSH 工具执行链返回两次 `submit_asset_creation` 调用，并接收两次成功工具回执。两条记录保存各自的完整候选、理由、DDL 证据及侧栏所选的同一会话 ID。审批前 `assets/` 为空。
- 从原生侧栏进入工作台，核对候选全文和证据。批准 `analytics.orders` 并填写 DDL 核对意见，拒绝 `analytics.returns` 并填写暂缓意见。审批请求在途时，页面暂停切换和刷新，避免丢失另一条提案的审阅草稿。返回后仍是原会话。
- 停止 DSH，在原端口使用同一运行目录重启。从工作台查询两条结果与意见。磁盘只有批准项的资产文件，其内容与审批记录中的创建后像一致。拒绝记录可查询，拒绝目标无资产和后像。目录校验通过。
- 不带 Cookie 的 GET 和 POST 被真实宿主拒绝。宿主接口测试还覆盖非 owner peer、伪造来源和审阅者、无效证据、已结算后二次决定及待结算批准续做。续做保留原审阅人、时间、意见和创建后像。真实进程中断由领域回归覆盖，宿主续做测试从审批意图已落盘且写锁已释放的状态开始。
- 独立审阅及复核覆盖来源和权限、打包装配、待结算恢复与审批提交时的页面交互。根据审阅修订安装包、遗留锁说明、在途交互和资产 ID 参数说明。

验收使用本地合成模型响应。外部模型服务和真实 API Key 未纳入本次验收。
