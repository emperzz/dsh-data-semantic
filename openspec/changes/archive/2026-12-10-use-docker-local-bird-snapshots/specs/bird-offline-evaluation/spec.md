## ADDED Requirements

### Requirement: Reuse Docker-local candidate database snapshots

答题器 SHALL 在批次首个待答题前，从该批次绑定的宿主快照验证并发布候选库到 Docker Linux 本地卷。卷 MUST 绑定完整快照的内容标识，同一 Docker daemon 上同版本的题目、批次以及重启后的继续执行 SHALL 复用已发布内容。答题容器 MUST 只读挂载该版本的候选库目录并继续使用既有发现 ID。SQL 验证、评分和重评 SHALL 使用绑定的宿主快照。

#### Scenario: Reuse one published version

- **WHEN** 首个答题容器使用该快照版本，随后同一版本的另一道题或批次在同一 daemon 答题
- **THEN** 首次发布逐库验证内容指纹，后续容器复用同一已发布卷
- **AND** 容器将候选库目录只读挂载到原发现路径，查询使用既有工具预算

#### Scenario: Publish a changed version

- **WHEN** 新批次绑定不同候选库内容版本
- **THEN** 新版本使用独立卷，原批次仍可使用原卷

#### Scenario: Recover interrupted volume publication

- **WHEN** 同一版本的发布请求并发，或前次复制中断，或已发布卷被清理
- **THEN** 答题仅可读取完成且与批次指纹一致的版本，重试可以从宿主快照恢复完整卷
- **AND** 发布失败时不会开始当题的模型调用
