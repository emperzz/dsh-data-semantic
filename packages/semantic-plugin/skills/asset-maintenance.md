---
name: 资产维护
description: 表和列语义明确后，选择单项创建、联合建档或基线更新，处理依赖和列补丁。
---
## 根据现状选择一条资产路径

核实同源资产和列依据，多库同名无法唯一定位先澄清。按 semantic-proposal-tools 查开放变更（list_pending_changes 传 status=open，get_knowledge_change 核对相关 ID）。完整资产包含所有物理列，每列只绑定 field_id 或 metric_id 之一。计算输入属于指标定义。grain_columns 是二维数组，每个内层数组是一组有依据的完整粒度列，如 [["tenant_id","device_id"]]，表内特例写在本表。没有可信绑定时先处理可独立工作，勿丢列或造引用。

新建和更新都只写有依据、会影响理解或使用的信息。SQLite 主键位置或样本无 NULL 不能证明 nullable=false，粒度不能证明刷新频率。

- columns[].notes 只补这列的角色、位置、存储格式或特殊含义，不复述共享定义和整组规则。单列可空条件在该列按原意写一次，例如“条件 X 下允许为空”。这不能改写为“为空表示 X”。
- 特殊取值与资料不符时，核对同粒度的状态或原因字段和业务依据。原有备注若把存储现象直接解释成缺失、失败等状态，在授权内收窄到已核实的事实，同步检查据此补零或剔除记录的建议。
- usage_notes 只写影响选列、关联或汇总的表内规则。例如多组备选供应商的编号和名称须按相同组号配对，在表上说明一次。不要在这里重复解释单列的空值，也不顺带写入个别报表或例题的筛选和展示方式。
- quality_notes 可记已核实且影响使用的整体质量限制。只有确证违反规则或造成错误才记 known_issues。查询范围、当次计数和查证局限放在证据或答复中，不随快照刷新重写定义。

在维护范围内需要新指标时按 semantic-metric-modeling 核实。必需指标超出授权时说明阻塞，不能擅自补建。

### 新资产

检查加工来源。只有明确加工链路才填 upstream。能指出哪段 SQL、原文或确认说目标表实际从某表生成吗？若只知道复用字段、引用指标或值匹配，省略整个 upstream。已有表绑定了计算所用字段，只能证明它使用这些定义，不能证明它给新表供数。

- 引用全已发布且定义相符，预检完整资产后用 candidate_ref 调 submit_asset_creation。
- 至少一个新字段与表一起登记时，直接整包预检。新成员已有正式 ID 就沿用，未取号时可用包内唯一的 @短名，两种写法可以混用。共享的新字段只放一份，如 id 为 @supplier_id，两列的 field_id 都填 @supplier_id。已发布对象只引用原 ID。已有等价待审则报告原变更 ID 并等待，不能重新打包。
- 用 validate_knowledge_candidate 直接传完整 asset、非空 fields、metrics（无新指标传 []）。需要核对完整规范化包时才传 include_candidate=true。不要带 kind、operation 或 entries。fields、metrics 只放由资产直接或间接用到的新定义，每个都带 id。逐一核对列、指标输入和父指标的引用。
- 依据 local_ids 对照诊断或相似提示中的正式 ID 与短名。整包 ok=true 并核实 warnings 后，用本次 candidate_ref 调 submit_asset_import，另附理由和可用证据，程序沿用全部正式 ID 和绑定。不要重传 asset、fields 或 metrics。定义或绑定有变则重新整包预检，短名会重新取号。按 semantic-proposal-tools 回查整包，不拆开提交。
- 已授权且只缺新指标时先走指标提案，确认发布后再预检、创建资产。不能传空 fields 凑包。

### 已有资产

先从改动中去掉重复表达。已有字段定义和 grain_columns 也是已登记的知识，不必再抄到描述、列备注或粒度说明。仅缺可选的主键、可空等标记，或发现样本格式差异，都不足以触发更新。除用户指定的修改外，去掉这些后仍有影响使用的缺口或错误才继续，否则到此结束。

1. 以 get_knowledge 读到的当前基线为准，保留人工信息。先提授权范围内缺少的依赖，逐项确认已发布且符合预期再绑定。待审就报告阻塞，继续其他独立工作。已有表不用联合建档。
2. 只改已有列属性时，默认直接调 submit_asset_update，传 asset_id 和 column_patch，省略 proposal。每个列名与属性组合只写一次。
   - name 精确匹配原列，before 取已读原值。缺省用不带引号的 JSON null，字符串 "null" 表示文本。原值冲突时重读核对，不能改用完整列覆盖。
   - after 按证据填写。要求照录原文时，逐字核对指定文本，若材料用引号划定说明，只取引号内文字，外围解释放入 evidence。例 [{"name":"status","property":"notes","before":null,"after":"记录下单时的支付状态快照"}]。
3. 普通更新直接传 asset_id 和只含变化顶层维度的 proposal 和同键原值 before，数组整体替换，移除可选维度用 null。新增、删除、重排或同时修改其他维度时，列变化用完整 proposal.columns，保留无关列及属性，省略 column_patch。来源缺列先核实是否删列。
4. 按 semantic-proposal-tools 附理由和可用证据、按需预检并核实结果。冲突重读目标、开放变更及旧变更，重算差异，不覆盖并发修改。同会话同请求重试沿用 request_id 与原输入。只有明确替代本会话待审时才带 replaces 和新 request_id。核对基线、差异和证据后直接提交替代补丁。withdraw_asset_update 仅用于明确要求撤回的本会话待审资产更新，不能撤回联合创建。
