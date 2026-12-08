# BIRD Dev 单题 headless 验收

## 真实模型与 BIRD Dev

2026-12-08 使用 Windows 上的 Docker Linux 引擎、Node.js `24.13.1`、DSH `0.2.2-rc.5` 和 `MiniMax-M3.1-Flash`。从 `D:\GitRepo\bird\dev\dev_20240627` 的 1,534 道题中按 `question_id` 选择第 `0` 题。复现、查询和重评命令见 [README](../../../../README.md#用受限-dsh-headless-答一道题)。

- `bird-sqlite-v2` 的新会话自主选中 `california_schools`。6 次转发都返回 HTTP 200。模型执行了 1 次列库、1 次读结构及 5 次试查。请求门校验了固定系统指令、唯一用户题干和每次请求的 3 个工具声明。
- 以容器 UID/GID `65532` 执行正反探针。工作区可写，DSH home 新建，网络接口只有回环，挂载的 11 个 SQLite 文件可读且不可写。原始题集、`dev.sql`、CSV 说明目录、原始数据库目录、评分路径和日常会话路径均无法打开。
- 11 个答题端发现 ID 均与评分端 ID 不同，按相对路径一一对应。`answer.json` 中的原始提交与 headless 最终文本一致。`score/predictions.json` 只有键 `0`，使用 `california_schools/california_schools.sqlite` 对应的评分端 ID。评分和重评各包含 1 条结果，均为 `correct`、`EX = 1`。
- 本机运行目录为 `%TEMP%\bird-headless-flash-6dd3fb3e`。北京时间 15:02:16.780 发布答题记录，15:02:16.792 发布预测，15:02:16.799 发布评分清单，15:02:17.812 发布结果。
- 最初的 `bird-sqlite-v1` 运行使用同一道题。模型完成工具调用后在 JSON 前加了说明，按 `invalid_submission` 记录，原评分和重评均为 `EX = 0`。该运行保存在 `%TEMP%\bird-headless-flash-440b0dc1`。

Docker Hub 的两个基础镜像层拉取卡在 Docker Desktop 的内容锁。本机验收镜像改由 Linux 上安装的锁定 npm 依赖和同版本 Node.js 装配，再叠加仓库的 headless 入口。验收使用的镜像保留在本机 `dsh-semantic-eval-bird:0.2.2-rc.5`，其 ID 为 `sha256:7bf054e06647ea74840eb71cfd440d2622e16080a4bc97a8a4f43ac9031d3cd2`。README 中的标准 Dockerfile 构建在本次环境中没有跑完。

## 合成回归

- 临时题集与 SQLite 库覆盖题干投影、发现 ID 转换、仅评所选题、评分异常后保留提交、原评分和重评、无效提交与模型或宿主故障的分类。
- 真实受限 DSH 容器通过 OpenAI Chat Completions 协议依次列库、读结构、查询和提交。合成 Anthropic 服务覆盖另一条模型路由。HTTP 429 测试保留故障类别，评分目录保持缺失，服务响应正文未进入记录。
- 启用 `BIRD_TEST_CONTAINER` 后运行全量 `npm test`，220 项通过，无失败或跳过。`npm run typecheck`、`npm run build` 与该变更的 OpenSpec 严格校验通过。
