## 1. Query preview

- [x] 1.1 更新 `SQLiteResult`、查询工作进程和 `query_sqlite` 的工具说明。先扩展 SQLite 回归断言，覆盖空结果、恰好达到行数上限、行数截断和体积截断。

## 2. Verification

- [x] 2.1 通过锁定的 DSH 原生会话验证模型收到截断结果和对应元数据，并运行项目测试、类型检查、构建及 OpenSpec 严格校验。
