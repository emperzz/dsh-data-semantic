## ADDED Requirements

### Requirement: Preserve saved BIRD work when a prediction is unavailable

评测器 SHALL 在有正式评分、已有评分尝试或答题尝试已进入评分阶段时保护对应预测。若该预测已无法读取，MUST 阻止再次答题，提示修复原记录。

#### Scenario: Recover a failed scoring attempt without repeating an answer

- **WHEN** 已保存的预测在评分阶段发生故障，随后预测文件暂时丢失
- **THEN** 读取与恢复拒绝把该题视作未答题，修复后使用原预测补评分，模型没有新请求

#### Scenario: Interrupt the first score before any result exists

- **WHEN** 首次答题已持久保存预测，刚进入评分时退出，尚无尝试结束记录、暂存或正式评分，重启前预测文件又变得不可用
- **THEN** 持久证据能识别已保存的预测。单批和整轮均不得重答，复原后只补评分。确实在取得预测前中断的尝试仍可显式续答

#### Scenario: Keep the managed execution directory boundary while running

- **WHEN** 受理后题目、尝试或记录路径不再属于原受检执行，或等待答题、评分时写入目标失效
- **THEN** 受影响的执行停止，不沿失效路径读写，不重新发布或覆盖已有成果。恢复真实目录后仍可显式继续

#### Scenario: Check the active attempt and staging directory after an asynchronous operation

- **WHEN** 等待答题或评分期间尝试起始记录消失、有效预测换成另一条 SQL，或暂存评分目录被替换成同名真实目录
- **THEN** 在变化后的记录上不发布结果，不继续答下一题。新保存的预测凭据可核对原提交，未带该凭据的现行批次仍可按已有证据恢复

#### Scenario: Refuse incomplete question restores

- **WHEN** 单题目录回退到空尝试，或已结束的评分目录丢失，但仍有独立预测凭据、抽样判分账或已评分尝试
- **THEN** 单批和整轮均不得把该题当成未答或待评重新处理。恢复原目录后只有未完成的题能显式继续
