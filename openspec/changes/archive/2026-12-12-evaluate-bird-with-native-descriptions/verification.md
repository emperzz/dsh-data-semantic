# BIRD 原生说明 A/B 验收记录

2026-12-12 在 Windows 上使用 Node 24.14.0、DSH 0.2.2-rc.5、Chrome 和 Docker Desktop 的 Linux 引擎验收。用独立的 DSH home、运行目录及合成模型验证流程。真实 Dev 仅做只读导入核验。没有使用真实模型，不能据此估计开放说明的准确率收益或实际费用。

## 真实 Dev 导入

本机已登记的 `dev_20240627/dev_databases` 有 75 份 CSV。按[导入规则](design.md#decisions)反复预检得到相同指纹。库表均有至少一列有效说明，库覆盖 11/11，表覆盖 75/75，物理列覆盖 **698/798**。

| 对象 | SHA-256 |
| --- | --- |
| SQLite 快照内容 | `a6567081385f91762be155497d4c834a1bfc9a366beec85de7da2e3ea56c4dc1` |
| 说明资料版本 | `d2f009f7dba17ee309024937e6c51c96170800fe9a06ef66877b85f1400ec462` |
| 供工具读取的 JSON | `73d007a8a4c2347b46d3f10fbce575a61fed666f46629641581bf8c5dd9d3e66` |

- 99 列只有原列名。`financial/database_description/account.csv` 第 4 条逻辑记录在无名的第六列含有内容，无法确认字段归属。该记录单独排除，同时报告 `frequency` 缺少可绑定记录。这两条诊断只涉及一列。
- 4 份文件回退到 Windows-1252，分别是 `european_football_2` 的 `Player_Attributes.csv` 和 `Team_Attributes.csv`、`formula_1` 的 `qualifying.csv` 以及 `student_club` 的 `budget.csv`。
- `student_club/database_description/zip_code.csv` 第 3 条记录原有的 U+FFFD 保留并标记。其他 Dev 发布和其他历史编码未核验。未将真实库、CSV 或生成的资料写入仓库。

## 合成批次和答题边界

[浏览器验收](../../../../tests/bird-evaluation.browser.mjs)先走通[阶段一 A/A](../2026-12-12-compare-bird-batch-executions/verification.md)。A/B 用例重新生成 11 个候选库和固定题序 37、1、2。每库仅有 `sample.value`，另给 db0 增加 `samples` 表及十列。原 A 全部完成后预检，零有效说明时无法确认。加入三份 CSV 后[预检](evidence/bird-ab-preview.png)显示 2/11 库、3/12 表、12/21 列和九个缺失文件。确认 B 到待启动仍只有原 A 的九次请求。改写源 CSV 后显式启动 B，答题和刷新回查均使用此前冻结的记录。

- 共同条件为 `bird-fixture/synthetic`，上下文 65,536，输出上限 8,192，重试上限 0，同一题单和 SQLite 快照，同一 `bird-column-projection-ex-v1` 评分。两侧使用[README 所列镜像](../../../../README.md#从工作台运行和重评-bird-批次)，镜像 ID 为 `sha256:2c9694d2e84154f2a408113667d15d999164cc7943aaa5864bac604c673f603f`。
- A 使用 `bird-sqlite-v5`，仅声明 `list_sqlite_databases`、`get_sqlite_schema`、`query_sqlite` 和 `submit_answer`。B 使用 `bird-sqlite-v5-native-v1`，仅追加可选查阅指令和 `read_database_description`。三对首条用户消息逐字相同。所有请求均未出现评分标记 `SCORE_ONLY` 或参考 SQL，A 的请求均未出现 CSV 专用枚举解释。
- 两侧只读数据库探针通过，题集、参考 SQL、CSV 目录、原数据库根、评分资料和普通会话不可读。A 的 `unreadable.native_descriptions` 为 1。B 的 `descriptions_read_only` 为真，工具仅使用 `/bird-descriptions.json`，版本为 `3d2f02fa06e352b4135838c5136e57939b647465271d96e2b87c499d6e4df324`。
- [逐题对照截图](evidence/bird-ab.png)显示第 37 题双方都选 db0。A 的 `SELECT DISTINCT value + 7 FROM sample` 得 0 分，B 的 `SELECT DISTINCT value FROM sample` 得 1 分。两侧会话独立。展开 B 的原生轨迹可核对无效 ID、db1 的 `1 means RED_ONLY_IN_CSV`、db0 的 `samples` 两页（8 和 2 条）及最后的 db0 原文。文档调用引用提交失败，随后以成功 SQL 的查询引用提交成功。
- 第 37 题的第一次尝试中，`synthetic-5` 请求 db0 的 `sample.value`。从工具事件、发给模型的消息和页面复核到同一条结果。以下为返回内容，排版已展开。

~~~json
{
  "version": "3d2f02fa06e352b4135838c5136e57939b647465271d96e2b87c499d6e4df324",
  "status": "ok",
  "records": [{
    "column": "value",
    "source": "db0/database_description/sample.csv",
    "record": 2,
    "original_column_name": "value",
    "column_name": "",
    "column_description": "code",
    "data_format": "integer",
    "value_description": "0 means GREEN_ONLY_IN_CSV"
  }],
  "truncated": false,
  "next_cursor": null
}
~~~

## 计量复核

第 1 题仅 A 答对，B 查阅无说明的 db10。第 2 题双方直接查询并答对。两组 EX 均为 2/3，改善和退化各一题，净变化 0/3。B 已尝试 3 题，调用过工具 2 题，实际查阅 **1/3**，未完成和轨迹缺失均为 0。截图对应本次实测耗时，token 来自合成端点的固定用量。

| 范围 | 请求数 | 输入 token | 输出 token | 答题耗时（毫秒） | 工具调用 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A 全部三题 | 9 | 27 | 18 | 11,572 | 9 |
| B 全部三题 | 16 | 48 | 32 | 11,868 | 16 |
| A 双方均正确的第 2 题 | 3 | 9 | 6 | 3,787 | 3 |
| B 双方均正确的第 2 题 | 3 | 9 | 6 | 3,832 | 3 |

[四题报告测试](../../../../tests/bird-evaluation-web.test.mjs)另设一题失败重试后多次读到原文、一题空返回、一题直接作答、一题未运行。B 实际查阅 1/4，调用过 2 题，已尝试 3 题，EX 为 2/3。双方均正确的题按指标配对，输入 token 为 6 对 9，耗时 30 对 42 毫秒，工具 1 对 5 次，样本均为 1 题。输出 token 缺失，样本为 0，合计不可用。另测未传递返回、轨迹缺失、版本不符、模型条件不同和混合评分口径。

## 回归与交付

- [导入与发布测试](../../../../tests/bird-descriptions.test.mjs)覆盖 BOM、多行、引号、历史编码、空尾列、歧义与越界路径。重复和并发发布复用版本。子进程在发布前后分别强制退出，验证暂存内容不可见、已发布版本可复用。暂存时修改来源会要求重新预检。旧 B 续跑使用旧原文，新 B 使用新版本，资料损坏时阻止答题，已保存预测仍可离线重评。
- [宿主测试](../../../../tests/bird-evaluation-jobs.test.mjs)核对预检归属、来源变化、重复确认、重启、损坏阻断和原轮次不变。[答题契约测试](../../../../tests/semantic-eval-headless.test.mjs)及容器验收核对两侧工具白名单和查询引用。浏览器还验证桌面与 390 像素宽度、退化题、改善题、刷新回查及原生回放。
- [容器回归](../../../../tests/bird-docker-snapshot.test.mjs)在工具成功返回原文后模拟下一次 DSH 路由不可用。修复前该调用已被标记为传递，修复后仍记录工具返回且 `delivered` 为假，实际查阅率不增加。
- [README 验证入口](../../../../README.md#验证)中的锁版宿主、插件加载、构建、类型检查、样式校验通过。启用容器的完整测试通过 283 项，BIRD 浏览器测试通过 10 项，均无跳过。修复路由失败计数后再次运行 A/A 和 A/B，两项均通过，B 的版本、逐题请求数和示例原文一致。未跑其他业务的浏览器套件。
- 在临时副本中演练归档，核对后同步[离线规格](../../../specs/bird-offline-evaluation/spec.md)的一项修改、一项新增及[工作台规格](../../../specs/bird-web-evaluation/spec.md)的两项新增。归档前逐项核对，四项要求的正文和场景均与增量一致，并在各自主规格中只出现一次。
