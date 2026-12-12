# BIRD 同批次 A/A 验收记录

2026-12-12，Windows、Node.js 24.14.0、DSH 0.2.2-rc.5、Chrome、Docker Desktop Linux 引擎。按 [README 的容器和浏览器步骤](../../../../README.md#从工作台运行和重评-bird-批次)构建答题镜像，镜像 ID 为 `sha256:797e378d12908f35d114767add2baeaa16d3bc927e87761942ec77bb932c746a`。全程使用临时运行根、合成 SQLite 数据和本地受控模型。没有调用商业模型，没有使用真实 BIRD Dev 评测盘，也未测量真实模型质量或费用。

## 重建夹具

[浏览器测试](../../../../tests/bird-evaluation.browser.mjs)中名称含 `A/A` 的用例从 [birdFixture](../../../../tests/support/bird-evaluation-fixture.mjs) 开始。它在 db0 到 db10 分别放一张含单行的 sample 表，把第二道题的目标库改为 db1。通过 managedBirdHost 启动临时 DSH 和 synthetic 模型，按顺序创建固定批次 37、1。两题的参考查询都是 `SELECT value FROM sample`。模型逐题列库、运行 `SELECT DISTINCT value FROM sample` 并提交查询引用。

从原生侧栏进入评测，运行原批次后，在「查看结果」选择该批次并新增 A。新执行待启动时仍只有原执行的 6 次请求。显式启动后共 12 次，两侧均答对 2/2。每侧两题共记录输入 18、输出 12 token 和 6 次工具调用。展开第 37 题，分别从两侧打开独立原生会话。核对 390 像素宽度、切换原版口径、延迟旧比较响应后交换左右执行、刷新后从「运行模型」找回选中执行。未认证访问执行列表、创建和比较均被拒绝。

阶段二可在同一测试中保留原批次及两个 A，在临时源库目录补充随库 CSV，再按批次 ID 追加 B。测试结束会清理运行根，每次重新生成 ID。

## 接口与来源

- 原执行 ID 等于批次 ID。管理批次沿用 `batch-<UUID>`，外部批次沿用登记的 `legacy-*`。新增执行使用 `exec-<UUID>`，控制库 `execution_links` 保存归属、原位置和两份计划摘要。作业与容器表的 `batch_id` 是内部运行 ID。对外回执同时返回 `batchId`、`executionId`、`jobId`。
- 补跑写入 `runRoot/batches/<executionId>`，计划保存 `execution`，策略为 A，资料版本为空。v1 解析原批次的 `snapshot/`，v2 从原批次所在的 `batches/` 同级解析 `snapshots/<snapshot_id>/databases/`。不复制数据库和先前输出。使用原模型路由和新增时解析的设置、镜像、指令及评分契约。缺失条件显示未知。
- 沿用所有者接口 `api/semantic-workbench.evaluation`。GET 的 `view=executions` 接受 `batchId`，`report` 和 `question` 可带 `executionId`，省略时读取原执行。POST 的 `action=add-execution` 使用 `batchId` 和 `requestId`，启动、暂停、继续、重评可指定 `executionId`。独立重评按 `jobId` 读取，显式修正只更新目标执行，整轮继续读取原执行。
- GET 的 `view=compare` 接受 `batchId`、`left`、`right` 及 `basis`。按题号关联，`current` 只配对已知同版本的当前 EX，`bird` 使用原版评分记录中的 EX 或新版记录明确保存的 `bird_ex`。两侧独立分母按所选口径计算。净变化分子为仅右对数减仅左对数，分母为可比题数，分母为零时不可用。
- 成本按题汇总答题尝试，成功尝试取已发布预测，失败尝试取结束记录。排除补评分、排队、暂停与独立重评。输入、输出 token、毫秒和工具次数分别统计总量和记录完整的题数。工具调用在各次尝试内按 `call_id` 去重。缺失指标不填零，无法确定完整用量时不计入相应样本。

## 回归结果

- [离线测试](../../../../tests/semantic-eval-batch.test.mjs)覆盖 v1 和 v2、移走源题集、跨库顺序、原计划与输出逐字节保持、快照损坏和 CLI 查看、导出与离线重评。
- [宿主测试](../../../../tests/bird-evaluation-jobs.test.mjs)覆盖旧控制库升级、重复与并发受理、外部登记、缺失来源和指令、创建发布前后中断、交叉暂停、预测后中断只补评分、错题修正、不同镜像和预算、跨批次拒绝及整轮归属。篡改补跑题单或损坏快照时答题请求为零。
- [报告测试](../../../../tests/bird-evaluation-web.test.mjs)保留六题，右侧乱序、基础设施失败一题、未完成一题。四格各一题，配对各对 2/4，净变化 0/4。单侧分别为 4/6 和 2/4。另测不同版本、零对、重试、重复工具 ID 和缺失用量。
- [README 验证](../../../../README.md#验证)中的版本检查、类型检查、构建与样式检查通过。启用容器的 `npm test` 通过 275 项。锁版 BIRD 浏览器文件通过 9 项，均无跳过。补充延迟响应和缺失来源断言后分别复跑对应 A/A 用例通过。未运行与 BIRD 无关的浏览器套件。构建产物仅供本机验收，未发布。
- OpenSpec 在临时副本演练归档，对照合并结果同步[离线规格](../../../specs/bird-offline-evaluation/spec.md)和[工作台规格](../../../specs/bird-web-evaluation/spec.md)，新增要求分别为一项和两项。正式归档时已核对三项增量要求在现行规格中各出现一次。
