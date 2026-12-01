# 阶段 0 验收记录

2026-12-01，在 Windows 11、Node.js `24.13.1`、npm `11.8.0` 和本机 Google Chrome 上验证。将项目快照检出至系统临时目录，从空依赖目录执行 `npm ci`。每个真实宿主测试使用新建的专用 DSH_HOME，浏览器测试按首次启动流程选择稍后配置模型凭据。

## 实际命令与结果

| 命令 | 结果 |
| --- | --- |
| `npm ci` | 通过，干净检出安装 685 个包 |
| `npm run typecheck`、`npm run build` | 均通过 |
| `npm run dev -- --version`、`dsh --version` | 项目启动入口报告 `0.2.2-rc.5`，本机全局 CLI 报告 `0.1.2-rc.1` |
| `npm run dev -- --dump-config` | 临时 profile 的组成包含唯一一条 `semantic-workbench` 行，对应 `dsh-semantic-plugin` |
| `npm pack --workspace dsh-semantic-plugin --dry-run` | 包内容包含清单、装配补丁、宿主入口和浏览器入口 |
| `npm test` | 3 项通过。验证锁定版本与装配、外部配置文件、端口冲突与停止后同端口重启，以及宿主路由释放 |
| `$env:SEMANTIC_BROWSER_CHANNEL='chrome'` 后运行 `npm run test:browser` | 1 项通过。覆盖新会话、状态加载、真实状态响应、失败显示和两次返回同一会话 |
| `openspec validate bootstrap-semantic-workbench --strict` | 通过 |

端口冲突时锁版宿主报告 `EADDRINUSE`，原监听服务继续响应。测试触发 DSH 的 SIGINT 处理后，宿主以 `130` 退出，并可在同一端口重新启动。真实宿主拒绝未认证请求，认证后 `GET /api/semantic-workbench.status` 返回 `200` 和 `{ "ready": true }`。Cordis 释放插件后，状态路由返回 `404`。

浏览器测试从空 DSH_HOME 启动，从原生侧栏打开工作台。测试延迟后放行首次状态请求以检查加载和就绪，第二次用 `503` 检查失败反馈。两次返回都核对了原会话标识，默认工作区也位于测试专用 DSH_HOME 内。

下一项变更的范围是完整知识 schema、模型清单、共享校验入口及验证正反例，详见 [架构与迁移设计](design.md)。
