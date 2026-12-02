## Context

阶段 3A 的 `KnowledgeStore` 负责提案校验、审阅和中断后的批准续做。锁版 DSH 0.2.2-rc.5 的工具注册接口为 `ctx.tools.register`，执行上下文的 `agent.session.id` 是会话来源。Web 宿主生成的 ID 可为 `session-<UUID>`，现行 `thread` 字段要求 ULID。DSH Connection 的精确路由经过宿主的 Host、Origin 和浏览器认证检查，并由 owner principal 调用。

## Goals / Non-Goals

交付在 DSH 会话发起单资产创建提案、在原生工作台做出人工决定并持久查询的闭环。批量、多对象及其他操作继续沿用阶段 4 排期。

## Decisions

1. `submit_asset_creation` 接受完整 JSON 对象、理由和可选证据。工具要求执行上下文有会话，从宿主取 ID，并以 `dsh-assistant` 作为提案人。`KnowledgeStore` 将可选 `dsh_session_id` 保存到现行 1.0 变更记录。已有记录可继续读取。工具参数声明资产的必填核心字段，完整校验归现行领域契约。
2. 插件启动时从绝对 `catalogRoot` 装配一个 `KnowledgeStore`。项目启动脚本解析 `SEMANTIC_CATALOG_ROOT`，默认显式使用本实例的 `<DSH_HOME>/knowledge`。工作台和工具共享该实例。安装包将私有领域包编入宿主入口并附带当前的 JSON Schema 资源，保留工作区以外的打包装配。
3. 复用精确 Connection 路由。`GET api/semantic-workbench.asset-creations` 读取列表摘要，添加 `id` 查询参数读取全文。`POST` 仅接受变更 ID、决定与可选意见。此锁版宿主提供 owner 角色，审阅记录使用 `dsh-owner` 表示经认证的宿主所有者。使用领域校验和重试规则，HTTP 无副作用查询和审阅入口分别使用 GET 与 POST。
4. 工作台采用 DSH 原生面板和按钮。提案列表优先显示待审与待结算项，已结算结果可继续打开。详情显示完整新增文档、理由、证据、会话标识和已记录审阅。点击批准或拒绝时在详情区域确认并允许附意见。未结算批准提供继续入口。返回按钮交由原生布局，保持进入工作台时的会话。
5. 验收使用锁版 DSH、独立 profile 与知识目录，并通过本地合成模型响应从真实会话触发注册的工具。浏览器经原生侧栏审阅两条记录并返回会话，重启后核对两条详情与磁盘。模型响应确定化，以便复跑并隔离真实凭据。

## Risks / Trade-offs

- 宿主 owner 授权表达本地单用户实例的人工审阅。单条记录用角色标记审阅人。
- 来源 ID 用于追溯，会话是否仍可打开由 DSH 生命周期决定。证据来源、说明和定位由工具提交，工作台按纯文本展示。
- 批准续做依赖阶段 3A 的目录写锁。进程异常退出后如果遗留锁，确认无写入者并清理锁后再续做。
