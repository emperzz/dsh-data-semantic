# Web 人工新建资产验收

2026-12-04 使用 Windows Edge `158.0.4370.61`，比较 Myceloom `d0d8346` 和锁定的 DSH `0.2.2-rc.5`。两端以独立临时目录启动，视口为 1440 × 900，使用同一个合成字段 `return_id`，从空目录建档 `analytics.returns`。

| 状态 | Myceloom | DSH |
| --- | --- | --- |
| 空资产目录 | [页头 New asset](evidence/myceloom-empty-catalog.png) | [页头新建资产](evidence/dsh-empty-catalog.png) |
| 填写物理身份和首列，选择已有字段 | [新建表单](evidence/myceloom-create-form.png) | [新建表单](evidence/dsh-create-form.png) |
| 保存前查看候选 | [YAML 预览](evidence/myceloom-yaml-preview.png) | [YAML 预览](evidence/dsh-yaml-preview.png) |
| 直接发布并可查记录 | [保存后的资产](evidence/myceloom-saved-asset.png) | [统一变更页的人工创建记录](evidence/dsh-creation-audit.png) |

Myceloom 从空目录打开分区表单，填写数据库、表名和源系统，关联已有字段，保存后进入新资产。核对接口读取结果和磁盘上的一份人工审计。DSH 使用相同的资产身份派生与保存顺序，成功后在目录选中新资产。布局和交互适配见[设计](design.md)。

DSH 的占用目标提交返回 409，身份和列草稿仍可编辑。修正表名后用 Enter 保存，焦点移至新资产标题。目录历史和统一「变更」均可查询操作者和完整保存快照。

领域回归核对无效字段引用、已有目标、待审创建提案、同请求重试以及发布前后的中断续做。已有资产匹配后像时保留磁盘原字节，内容不符时保留待结算记录。宿主回归核对 DSH 所有者权限、来源注入和拒绝伪造字段。

独立增量审阅发现的历史响应兼容问题和键盘焦点问题，分别由既有 HTTP 断言和新建浏览器场景覆盖。

OpenSpec 严格校验通过。契约校验、类型检查、构建和 Git 差异检查通过。Node 回归通过 107 项，锁版 DSH 的 Edge 浏览器回归通过 9 项。运行方式见[项目验证说明](../../../../README.md#验证)。

已同步[资产目录与编辑规格](../../../specs/asset-catalog-navigation/spec.md)和[知识存储规格](../../../specs/knowledge-storage/spec.md)。
