## REMOVED Requirements

### Requirement: Read-only BIRD batch dashboard

**Reason** 用户不再需要独立 HTML 导出。工作台继续提供批次进度、统计、筛选与逐题证据。

**Migration** 移除脚本中的 `batch-dashboard` 调用。查看批次使用工作台「评测 → 查看结果」，离线查题使用 `show`。原有报告和批次文件无需迁移。
