# BIRD Dev 批次验收

## 真实两题续跑和离线重评

2026-12-08 在 Windows、Docker Linux 引擎和 Node.js `24.13.1` 上以 `MiniMax-M3.1-Flash` 的 Anthropic 兼容接口运行。使用 `D:\GitRepo\bird\dev\dev_20240627` 的固定顺序 `0,195`。复现命令见 [README](../../../../README.md#运行-bird-批次并查看-dashboard)。

| 题号 | 目标库 | 评分 | 答题耗时 | 模型请求 |
| --- | --- | --- | --- | --- |
| 0 | `california_schools` | `correct`，EX = 1 | 41.57 秒 | 8 |
| 195 | `toxicology` | `invalid_submission`，EX = 0 | 41.96 秒 | 9 |

- 首个进程在北京时间 15:30:46 发布第 0 题评分后按 `--limit 1` 退出，暂停导出显示 1 题已评分和 1 题待答。续跑进程只处理第 195 题，第 0 题 `answer.json` 的 SHA-256 未变，两题分别保留一次尝试。完成后再运行一次时返回 `processed: 0`。
- 第 195 题的最终文本在 JSON 前带有说明。保留原文，按现行提交契约记为无效提交。离线重评未传凭据，读取同一份快照并生成两条独立评分，结果与批次一致。
- 两个 DSH 会话的 ID 和网络命名空间不同。探针确认各自使用新 DSH home、只有回环网络、11 个库文件均可发现且挂载为只读。两题都实际调用了列库工具。请求门确认题干和 3 个 SQLite 工具，答题端与评分端的 11 个发现 ID 按相对路径关联。探针无法读取原题集、参考 SQL、CSV 说明、原始数据库目录、批次与评分记录、普通会话和 Docker socket。两题共用的快照为 1,493,287,936 字节。

## 浏览器

用 Chromium 实际打开本机 `%TEMP%\bird-batch-milestone-20261208-0-195\dashboard.html`。总览显示已发布 2/2，未完成与基础设施失败均为 0，选库 1/2、选对库后的 SQL 1/1、端到端 1/2。组合筛选 `toxicology`、`simple` 和「提交无效」后仅显示第 195 题，展开核对题干、参考 SQL、工具轨迹、用量和判定。切换到无交集的筛选值后出现空态。在 390 px 视口展开详情，页面宽度保持 390 px。

## 镜像与验证边界

真实两题和合成容器回归使用前一阶段保留的 DSH `0.2.2-rc.5` 镜像 `dsh-semantic-eval-bird:0.2.2-rc.5`，实际 ID 为 `sha256:7bf054e06647ea74840eb71cfd440d2622e16080a4bc97a8a4f43ac9031d3cd2`。标准 Dockerfile 以独立标签重试，Docker Hub 的两个基础层在约 10 分钟内只拉取到 4.19/49.20 MB 和 9.44/28.23 MB。停止此构建时尚无新镜像，标准 Dockerfile 构建仍待验证。

真实里程碑记录了 17 次请求上报的输入和输出 token。缓存用量的额外字段在审阅后补入，通过合成流验证，真实里程碑的缓存字段显示「未取得」。审阅后加入的快照发布保护通过合成修改快照和进程退出测试。使用最终版本对同一真实批次再次执行无待办续跑、重评和 Dashboard 导出。

## 合成回归与构建

- 设置 `BIRD_TEST_CONTAINER=1` 后运行 `npm test`，227 项通过，无失败或跳过。包含真实受限容器中的合成模型，以及固定队列、单写者、答题与评分发布边界、快照失稳、模型失败重试、离线重评和 Dashboard 统计。
- `npm run typecheck`、`npm run build` 与 `openspec validate run-bird-batches --strict` 均通过。
