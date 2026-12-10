## 2026-12-10 验收

Windows Docker Desktop Linux Engine 29.3.1。沿用实际 BIRD 批次绑定的答题镜像和 11 库快照，版本 `a6567081385f91762be155497d4c834a1bfc9a366beec85de7da2e3ea56c4dc1`。首次发布 1,493,287,936 字节，用时 44.56 秒。

通过锁定镜像的 DSH 答题器运行四个独立会话，以合成模型驱动真正的 `query_sqlite` 和 `submit_answer`。四个容器均记录复用了同一个只读卷。挂载检查确认 `/databases` 是只读 ext4，共包含 11 个候选库目录。数据库发现 ID 仍根据 `/databases` 生成。计时取 DSH 原生会话的工具调用和结果时间差。四条提交均通过宿主快照上的完整 SQL 验证。

| 数据库 | 查询 | 修改前 | 本次用时 |
| --- | --- | --- | --- |
| `card_games` | `SELECT availability, COUNT(*) FROM cards GROUP BY availability` | 10 秒工具超时 | 523 ms，10 个分组，共 56,822 行卡片 |
| `codebase_community` | 统计 `posts` 中标题非空的行 | 10 秒工具超时 | 755 ms |
| `codebase_community` | 通过用户显示名连接 `badges` 和 `users` | 10 秒工具超时 | 925 ms |
| `codebase_community` | 统计高分评论里的显示名差异 | 10 秒工具超时 | 2689 ms |

合成模型验收未写入原批次的答题和评分记录。浏览器回归在独立宿主目录中覆盖了真实 DSH 评测设置、重启、两题评分、会话回放和输出上限诊断。

Docker 专项覆盖了旧 API 拒绝、复制到最后一个库时发现等长内容不符、并发发布、同卷复用、新版本独立发布，以及卷清理后从空卷恢复。

`npm test` 通过 267 项，默认跳过的 Docker 专项单独启用后通过。类型检查、构建、OpenSpec 严格校验和 Git 差异检查均通过。
