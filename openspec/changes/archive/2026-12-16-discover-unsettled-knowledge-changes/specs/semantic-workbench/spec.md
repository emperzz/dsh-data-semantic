## MODIFIED Requirements

### Requirement: Semantic 原生身份和能力边界

全页 profile SHALL 注册名为 Semantic 的 semantic 预设。固定身份 SHALL 指导自主构建和持续维护知识库，说明 Asset、Field、Metric、Domain、Change 分工，维护前先查已发布内容和开放变更（待审与待结算），发现待结算时按原变更核实，不重复提交，跨表即使 exact 也核实语义，以数据验证、区分证据和推断、保留未知，按依赖推进可独立工作。普通问答不主动提交，受管写入经领域工具并复核待审、待结算或已发布结果。

#### Scenario: 首次问答

- **WHEN** 发送 Semantic 消息
- **THEN** 自动携带精简身份与技能目录，保留知识、SQLite、提案、文件和图片读取、搜索、附件、澄清、时间和压缩能力，不常驻完整契约、全库或技能正文
- **AND** 不加载开发指令文件、文件系统技能、宿主开发提示、Shell、任意写入编辑、插件管理、子代理、调度或开发工作流

#### Scenario: 按需加载

- **WHEN** 用户从斜杠菜单或模型经 skill 加载技能
- **THEN** 受管技能保持可用，Office 工具仅在对应技能成功加载后出现

#### Scenario: 其他预设

- **WHEN** 在 Standard 发送消息
- **THEN** 保留原生开发上下文及共享语义工具和技能，不注入 Semantic 身份
