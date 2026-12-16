---
name: 资产维护
description: 已明确表、列与业务语义后，选择资产创建、联合建档或基线更新，处理依赖、完整列和定向补丁。提交核验见 proposal-tools。
---
## 根据现状选择一条资产路径

目标明确后先用 list_pending_changes 传 status=open 查资产及依赖，按 kind、document_id 核对联合包成员。若 truncated，按 next_cursor 续查或缩小范围。按 ID 用 get_knowledge_change 回查。遇到 applying 或 applying_changes 按 proposal-tools 核对落盘情况，报待结算，请所有者从「变更」继续原记录，不重提或报发布。

多库同名且无法从明确引用或用户指定的库唯一定位时先澄清，不能按列名猜库。查资产或字段契约时，get_knowledge_schema 先只传 kind。概要足够就直接建模，缺少约束时用 path 补查，如 /columns/0。核对同源资产、待审意图与每列依据。完整资产包含所有物理列，每列只绑定 field_id 或 metric_id 之一。计算输入属于指标定义。grain_columns 是二维数组，每个内层数组是一组有依据的完整粒度列，如 [["tenant_id","device_id"]]，表内特例写在本表。只有样本而无码表或声明约束的状态列用保守文本定义，列举观测值时说明范围。没有可信绑定时先处理可独立工作，勿丢列或造引用。

提交前逐项核对可选属性，新建时省略缺少依据的属性。仅凭 SQLite 主键位置或样本无 NULL，不能填 nullable=false。数据粒度不能证明刷新频率。描述、notes 和 usage_notes 只写有依据的结论，不能把不同文本键写成不同业务实体，不能把编码沿用写成 upstream。known_issues 只记已核实的资产问题，本轮查证范围和局限写在证据与答复中。

创建和更新均仅在明确要求维护指标时才新建指标，按启用目录加载 semantic-metric-modeling。单表任务缺少必需指标时说明阻塞，不能擅自补建。

### 新资产

按预检诊断纠正参数，勿创建测试字段或单独提交来探路。相同错误纠正一次仍失败时，报告阻塞，不为取 ID 拆包。

- 引用全已发布且定义相符，预检完整资产后 submit_asset_creation。
- 至少一个新字段与表一起登记时，直接整包预检。新成员已有正式 ID 就沿用，未取号时可用包内唯一的 @短名，两种写法可以混用。例如字段 id 为 @status，列的 field_id 也填 @status。已发布对象只引用原 ID。已有等价待审则报告原变更 ID 并等待，不能重新打包。
- 用 validate_knowledge_candidate 直接传完整 asset、非空 fields、metrics（无新指标传 []）和 include_candidate=true。不要带 kind、operation 或 entries。fields、metrics 只放由资产直接或间接用到的新定义，每个都带 id。逐一核对列、指标输入和父指标的引用，已发布对象只引用原 ID。
- 依据 local_ids 对照诊断或相似提示中的正式 ID 与短名。整包 ok=true 并核实 warnings 后，将本目标最近通过的 candidate 的 asset、fields、metrics 原样传 submit_asset_import，另附理由和可用证据。提交只用正式 ID。引用报错先逐字比对原候选，纠正抄写错误时保留原口径。定义或绑定有变则重新整包预检，短名会重新取号。按 proposal-tools 回查整包，不拆开提交。
- 已授权且只缺新指标时先走指标提案，确认发布后再预检、创建资产。不能传空 fields 凑包。

### 已有资产

1. get_knowledge 重读基线，保留人工信息。先提授权范围内缺少的依赖，逐项确认已发布且符合预期再绑定。待审就报告阻塞，继续其他独立工作。已有表不用联合建档。
2. 只改已有列属性时，用 asset_id 和 column_patch，省略 proposal。每个列名与属性组合只写一次。预检另带 kind=asset、operation=update。
   - name 精确匹配原列，before 取已读原值。缺省用不带引号的 JSON null，字符串 "null" 表示文本。原值冲突时重读核对，不能改用完整列覆盖。
   - after 按证据填写。要求照录原文时，逐字核对指定文本，若材料用引号划定说明，只取引号内文字，外围解释放入 evidence。例 [{"name":"status","property":"notes","before":null,"after":"记录下单时的支付状态快照"}]。
   - submit_asset_update 原样沿用预检通过的 asset_id 和 column_patch，值为 null 的 before 或 after 也必须保留，另加理由和可用证据。
3. 普通更新传 asset_id 和只含变化顶层维度的 proposal，数组整体替换，移除可选维度用 null。新增、删除、重排或同时修改其他维度时，列变化用完整 proposal.columns，保留无关列及属性，省略 column_patch。来源缺列先核实是否删列。
4. 对照预检候选与基线，无实质差异停止，不为标签、措辞或重复样本发起更新。冲突重读目标、待审及旧变更，重算并预检，不覆盖并发修改。同会话同请求重试沿用 request_id 与原输入。明确替代本会话待审才带 replaces 和新 request_id，撤回仅按明确要求用 withdraw_asset_update。最终按 proposal-tools 回查。
