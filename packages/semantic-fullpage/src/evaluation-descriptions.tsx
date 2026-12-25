import type { SemanticPreview } from '../../semantic-eval/src/semantic.ts';
import type { EvaluationMaterialPreview, ExecutionConditions } from '../../semantic-plugin/src/evaluation-api.ts';

const conditions = { strategy: '策略', materialVersion: '资料版本', provider: '提供商', model: '模型',
  maxTokens: '输出上限', contextWindow: '上下文', reasoningEffort: '推理强度', retry: '重试与策略指纹',
  settings: '配置指纹', image: '镜像', promptVersion: '指令版本', prompt: '指令原文', scorer: '创建时评分版本' };

export function Conditions({ a, b, preview }: { a?: ExecutionConditions; b?: ExecutionConditions; preview?: boolean }) {
  const keys = Object.keys(conditions) as (keyof typeof conditions)[];
  if (!a || !b) {
    const source = a ?? b;
    return <details>
      <summary>运行条件{!preview && source?.strategy && ' · 策略 ' + source.strategy}</summary>
      <dl>{keys.map(key => <div key={key}><dt>{conditions[key]}</dt>
        <dd>{source?.[key] === null ? '无' : source?.[key] ?? '未知'}</dd></div>)}</dl>
    </details>;
  }
  const changed = keys.filter(key => a?.[key] !== b?.[key]);
  const unknown = keys.filter(key => a?.[key] === undefined || b?.[key] === undefined);
  const display = (value: string | number | null | undefined) => value === null ? '无' : value ?? '未知';
  return <details>
    <summary>运行条件{changed.length > 0 && ' · 差异项 ' + changed.map(key => conditions[key]).join('、')}
      {unknown.length > 0 && ' · 未知项 ' + unknown.map(key => conditions[key]).join('、')}
      {changed.length || unknown.length ? ' · 仅供描述性比较' : ' · 两侧一致'}</summary>
    <table className="sw-eval-table"><thead><tr><th>运行条件</th><th>{preview ? '当前执行' : '策略 ' + a.strategy}</th>
      <th>{(preview ? '拟新增 ' : '策略 ') + b.strategy}</th></tr></thead>
      <tbody>{keys.map(key => <tr key={key}>
        <th scope="row">{conditions[key]}{changed.includes(key) && '（不同）'}</th>
        <td>{display(a?.[key])}</td><td>{display(b?.[key])}</td>
      </tr>)}</tbody></table>
  </details>;
}

const issues = { excluded_text: '已排除疑似评测内容', missing_file: '缺少说明文件', unknown_table: '未知表', ambiguous_table: '表名歧义',
  duplicate_table: '重复表文件', invalid_csv: 'CSV 格式异常，已排除', encoding: '按 Windows-1252 解码',
  unknown_column: '未知列', ambiguous_column: '列名歧义', duplicate_column: '重复列', missing_column: '缺少列记录',
  unverified_enum: '值域未核实，已排除', empty: '空说明', replacement_character: '源文件含替换字符' };

export function SemanticCoverage({ counts, version }: SemanticPreview) {
  return <>
    <p>已发布知识 · 资产 {counts.asset} · 字段 {counts.field} · 指标 {counts.metric} · 领域卡 {counts.domain}</p>
    <small>知识版本 <code>{version}</code></small>
    <small>新增 C 时，宿主同时冻结维护集划分和累计开放记录，供报告分组使用。已有 C 沿用原记录。</small>
    <p>每题只发送原题。模型可按需读取本实例全部已发布定义，不提供原生说明、题目提示或变更记录。请确认这些知识可向所选模型提供。</p>
  </>;
}

export function MaterialPreview({ value, current }: { value: EvaluationMaterialPreview; current?: ExecutionConditions }) {
  if ('counts' in value) return <>
    <h4>执行 C · 本地 Semantic 知识</h4>
    <SemanticCoverage {...value} />
    <Conditions a={current} b={value.conditions} preview />
    {value.usable ? <p>确认后冻结本版知识，另行启动才会调用模型。</p> :
      <p role="alert">当前实例没有可用的已发布知识，无法新增 C。</p>}
  </>;
  const { version, diagnostics, coverage: { databases, tables, columns } } = value;
  return <>
    <h4>执行 B · 额外文本资料</h4>
    <p>模型可按需查阅原生说明。仅 BIRD Dev 随题提供非空 evidence。KaggleDBQA 只发送原题。</p>
    <p>有效覆盖 · 库 {databases.join(' / ')} · 表 {tables.join(' / ')} · 列 {columns.join(' / ')}</p>
    <small>资料版本 <code>{version}</code></small>
    {diagnostics.length > 0 && <details><summary>导入诊断（{diagnostics.length}）</summary>
      <ul className="sw-eval-diagnostics">{diagnostics.map((d, i) => <li key={i}>{issues[d.code]} · {d.source}
        {d.record && ' · 记录 ' + d.record}{d.column && ' · ' + d.column}</li>)}</ul>
    </details>}
    <Conditions a={current} b={value.conditions} preview />
    {!columns[0] ? <p role="alert">没有有效说明，无法新增 {value.conditions.strategy}。请核对受管数据后重新预检。</p> :
      <p>{columns[0] < columns[1] && '仅部分列有说明。'}确认后冻结本版资料，复用原题单和数据库快照。另行启动才会调用模型。</p>}
  </>;
}
