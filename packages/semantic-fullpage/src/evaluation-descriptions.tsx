import type { SemanticPreview } from '../../semantic-eval/src/semantic.ts';
import type { EvaluationMaterialPreview, EvaluationEvidence, EvaluationReport, EvaluationRow, ExecutionConditions } from '../../semantic-plugin/src/evaluation-api.ts';
import { usesQuestionEvidence, type Strategy } from '../../semantic-eval/src/strategies.ts';
import { accessLabel } from './evaluation-groups.ts';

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

const issues = { missing_file: '缺少说明文件', unknown_table: '未知表', ambiguous_table: '表名歧义',
  duplicate_table: '重复表文件', invalid_csv: 'CSV 格式异常，已排除', encoding: '按 Windows-1252 解码',
  unknown_column: '未知列', ambiguous_column: '列名歧义', duplicate_column: '重复列', missing_column: '缺少列记录',
  empty: '空说明', replacement_character: '源文件含替换字符' };

export function SemanticCoverage({ counts, version }: SemanticPreview) {
  return <>
    <p>已发布知识 · 资产 {counts.asset} · 字段 {counts.field} · 指标 {counts.metric} · 领域卡 {counts.domain}</p>
    <small>知识版本 <code>{version}</code></small>
    <p>每题只发送原题。模型可按需读取本实例全部已发布定义，不提供原生说明、题目提示或变更记录。请确认这些知识可向所选模型提供。</p>
    <small>若运行目录使用 A/B/C 控制库，首次确认创建 D 将扩展策略范围并保留已有成绩。旧版宿主无法打开扩展后的控制库。</small>
  </>;
}

export function MaterialPreview({ value, current }: { value: EvaluationMaterialPreview; current?: ExecutionConditions }) {
  if ('counts' in value) return <>
    <h4>执行 D · 本地 Semantic 知识</h4>
    <SemanticCoverage {...value} />
    <Conditions a={current} b={value.conditions} preview />
    {value.usable ? <p>确认后冻结本版知识，另行启动才会调用模型。</p> :
      <p role="alert">当前实例没有可用的已发布知识，无法新增 D。</p>}
  </>;
  const { version, diagnostics, coverage: { databases, tables, columns } } = value;
  return <>
    <h4>执行 {value.conditions.strategy} · 可选读原生说明</h4>
    {value.conditions.strategy && usesQuestionEvidence(value.conditions.strategy) &&
      <p>每题随原题提供该题的 evidence。提示为空时只发送原题。</p>}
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

export function DescriptionSummary({ stats, roundTotal, strategy }: {
  stats: NonNullable<EvaluationReport['descriptions']>; roundTotal?: number; strategy?: Strategy;
}) {
  return <div className="sw-eval-access">
    <b>实际查阅 {stats.read} / {stats.assigned}（{!stats.attempted ? '尚未尝试' : !stats.read && stats.unknown ?
      '轨迹不完整' : (100 * stats.read / stats.assigned).toFixed(1) + '%'}）</b>
    <p>已尝试 {stats.attempted} 题 · 调用过 {stats.called} 题 · 未完成 {stats.incomplete} 题 · 轨迹缺失 {stats.unknown} 题</p>
    <small>{roundTotal === undefined ? '分母为全部分配题。' :
      '分母为可读 ' + strategy + ' 报告中的全部分配题。整轮未纳入查阅统计 ' + (roundTotal - stats.assigned) + ' 题。'}
      模型收到有效说明才计入查阅，同题只计一次。</small>
  </div>;
}

export function SemanticSummary({ stats, roundTotal }: {
  stats: NonNullable<EvaluationReport['semantic']>; roundTotal?: number;
}) {
  return <div className="sw-eval-access">
    <b>命中知识 {stats.read} / {stats.assigned} 题 · 读取完整定义 {stats.full} 题</b>
    <p>已尝试 {stats.attempted} 题 · 调用过 {stats.called} 题 · 轨迹缺失 {stats.unknown} 题</p>
    <small>仅计模型确认收到有效结果的题，每题计一次。检索命中不代表已读取完整定义或采纳口径。
      {roundTotal !== undefined && roundTotal > stats.assigned && '整轮未纳入统计 ' + (roundTotal - stats.assigned) + ' 题。'}</small>
  </div>;
}

export function SemanticReads({ trace }: { trace: NonNullable<EvaluationEvidence['semantic']> }) {
  return <div className="sw-eval-access">
    <h5>Semantic 知识 · {trace.reads.length} 次调用</h5>
    <small>知识版本 <code>{trace.version}</code></small>
    {trace.unknown && <p>轨迹不完整，无法核实全部查阅情况。</p>}
    {trace.reads.map(read => <details key={read.id}>
      <summary>{read.tool} · {read.status === 'error' ? '工具失败' : read.status === 'unknown' ? '结果未知' :
        read.status === 'empty' ? '未命中' : read.tool === 'get_knowledge' ? '完整定义' : '命中候选'}
        {read.status === 'hit' && (read.delivered ? ' · 已送达' : ' · 未确认送达')}</summary>
      <small>调用 {read.id} · {read.scope}</small>
      {!!read.ids?.length && <p>命中对象 {read.ids.join('、')}</p>}
    </details>)}
  </div>;
}

export function AccessLabel({ row }: { row: EvaluationRow }) {
  return row.descriptionAccess || row.semanticAccess ? <small>{accessLabel(row)}</small> : null;
}

const statuses: Record<string, string> = { ok: '有效说明', empty: '空说明', unavailable: '无说明', invalid: '参数无效',
  not_found: '未匹配表或列', read_error: '读取失败', error: '工具失败', unknown: '结果未知' };

export function DescriptionReads({ trace }: { trace: NonNullable<EvaluationEvidence['descriptions']> }) {
  return <div className="sw-eval-access">
    <h5>原生说明 · {trace.reads.length} 次调用</h5>
    <small>版本 <code>{trace.version}</code></small>
    {trace.unknown && <p>轨迹不完整，无法核实全部查阅情况。</p>}
    {trace.reads.map((read, i) => <details key={read.id} open={i === trace.reads.length - 1}>
      <summary>{i + 1} · {read.table}{read.column && '.' + read.column} · {statuses[read.status]}{read.truncated && ' · 有后续页'}
        {!read.delivered && ' · 未确认模型收到'}</summary>
      <small>调用 {read.id} · {read.scope}</small>
      {read.records?.map((row, n) => <div key={n} className="sw-eval-description">
        <b>{row.column}{row.name && ' · ' + row.name}</b>{row.format && <code>{row.format}</code>}
        {row.description && <p>{row.description}</p>}
        {row.values && <p>{row.values}</p>}
        <small>{row.source} · 记录 {row.record}{row.parts && ' · 片段 ' + row.part + ' / ' + row.parts}</small>
      </div>)}
      {read.text && <details><summary>完整返回文本</summary><pre>{read.text}</pre></details>}
    </details>)}
  </div>;
}
