# BIRD DSH 模型链路验收

验收使用指定工作树、本机 Docker Linux 引擎、项目锁定的 DSH `0.2.2-rc.5` 和 Chrome。题集、候选库、DSH home、凭据和运行目录均为测试夹具。外部模型流由本机合成端点生成。

## 镜像来源

标准 Dockerfile 在 Docker 构建客户端停止后继续运行，BuildKit 记录 18 步完成，总耗时 46 分 36 秒。最终 Chrome 验收使用 `dsh-semantic-eval-bird:0.2.2-rc.5-dsh-native`，镜像 ID 为 `sha256:e8904d27b3e322f062ab836c3a659a6f6baab5edbe6d57153553f1d115ab2b56`。基础镜像为 `node:24.13.1-bookworm-slim`，摘要为 `sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2`。镜像历史包含 `npm ci` 步骤。三个 Headless JavaScript 文件的 SHA-256 与工作树一致，镜像内 DSH 版本为 `0.2.2-rc.5`。

标准构建等待期间的初轮验收使用本地 v4 镜像 `sha256:5127c2e954be95b89f53303e6e338cd564715b8239240ac5017722be1f49beff`，覆盖工作树中的 `runner.mjs`、`profile.mjs` 和 `dsh-relay.mjs`，生成临时验收镜像 `sha256:cc396dc86dc6fa82e3f74a9d2da78d6b7e086a84c6f2dc6d1cbac83222f7d547`。

## 真实 DSH 与 Chrome

- 工作台选择的 DSH 模型把输出上限 `12,345` 传到合成端点。批次记录 `65,536` 的上下文窗口、零次自动重试、配置摘要和答题镜像。
- 题 37 完成查询和结构化提交并得到 EX=1。三次模型请求的用量为输入 9 token、输出 6 token。容器可读取 11 个候选库的只读快照，私有题集和评分材料的隔离检查通过。
- 题 1 的首次答题保存 `model_max_tokens` 和原生 `max-tokens` 终止原因。显式续跑后得到 EX=1。题 37 的上游请求数仍为 3，题 1 的上游请求数从 1 增至 4。
- 浏览器关闭后批次继续。暂停按题目边界生效，宿主中断后从原批次显式续跑，已发布评分的文件哈希维持一致。关闭合成模型端点后发起离线重评，两题均为 EX=1。更新源库后新批次使用新的快照版本，原版本仍含原来的 11 个文件。

## 回归命令

- `npm run typecheck`、`npm run build` 和 `git diff --check` 通过。
- `npm test` 通过全部 266 项。
- 锁版 DSH 和 Chrome 的 `tests/bird-evaluation.browser.mjs` 通过全部 5 项，包含抽样续跑、轮次恢复、未配置时的引导和外部批次的受限报告。
- `openspec validate use-dsh-models-for-bird --strict` 与 `openspec validate --all --strict` 通过，覆盖 26 项规格和变更。

## 设置、恢复和离线操作

- 所有者通过 DSH 目录选择模型。切换测试的旧登记保留已知配对的每批 10 题，并在保存时移除旧地址和凭据字段。原位外部报告仍可读取。
- 背景 worker 单独退出会关闭逐题请求端口，宿主取消正在执行的请求。重启后原作业标为中断，显式继续会为该题发起新的答题尝试。
- 逐题启动前持久化 Docker 守护进程、容器和镜像身份。回收流程验证身份后删除容器。请求端意外断开时，宿主按记录的身份尝试回收。worker 无法确认时保留容器身份，续跑时重新核验。
- CLI 帮助包含 `prepare`、`databases`、`score`、`show`、`batch-dashboard` 和 `regrade`。`answer`、`batch-create`、`batch-run` 已移除。代码检索核对了独立凭据装载、供应商请求校验和 SSE 用量解析、旧容器中继和逐块跨线程流的移除。

## Git 差异

相对 `8046778`，含尚未跟踪的新增文件。实现和依赖清单增加 502 行、删除 419 行。测试增加 246 行、删除 285 行。移除路径集中在 `cli.ts` 的答题子命令、`model-gateway.ts` 的供应商配置及消息校验、`telemetry.ts` 的 SSE 解析、`container.ts` 的供应商转发分支和 `evaluation-dsh-models.ts` 的逐块 worker 通道。
