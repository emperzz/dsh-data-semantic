## 1. 共享报告与宿主读取

- [x] 1.1 读取[总入口](../../../../docs/bird-web-evaluation-roadmap.md)、[设计](design.md)和[增量规格](specs/bird-web-evaluation/spec.md)，从根目录严格校验该 change。
- [x] 1.2 在现有批次报告回归上先锁定 [A1](acceptance.md#合成回归) 的混合指标与缺失值，提取可供宿主和导出共享的报告投影。确认静态 Dashboard 保持原判定、计数、筛选及转义。
- [x] 1.3 以 [A2](acceptance.md#合成回归) 的目录、旧格式和错误场景锁定已登记批次读取。在插件宿主配置、构建和所有者精确路由接入三种 GET 视图，核对敏感 DTO 及并发读已发布记录。

## 2. 评测页和原位 CLI 验收

- [x] 2.1 在全页业务导航接入「评测」，实现列表、报告、组合筛选、详情和活动页刷新。覆盖 [A3](acceptance.md#锁版-dsh-web-验收) 的加载、空态、恢复、认证和窄屏场景。
- [x] 2.2 在独立临时运行目录上走通 [A4](acceptance.md#锁版-dsh-web-验收)，确认 CLI 在实例目录外创建的原位批次能够进入页面、最新结果与静态导出一致，现有 SQLite 数据源和 DSH 会话可继续使用。
- [x] 2.3 将浏览器回归纳入 `npm run test:browser`，运行[验证命令](acceptance.md#验证命令与完成定义)。应将已交付配置及入口命令补到 README，记录实际验收证据和入口契约，并按[总入口](../../../../docs/bird-web-evaluation-roadmap.md#开发顺序)完成交接。
