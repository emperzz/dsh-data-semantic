import { Button, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { useId, type ReactNode } from 'react';
import { isPlainObject } from '../../semantic-core/src/document.ts';
import {
  CALCULATION_TYPES, conditionNeedsValue, METRIC_FILTER_OPERATORS, METRIC_FORMULA_OPERATORS, METRIC_FUNCTIONS,
  METRIC_TYPES, metricFunction, type CalculationType, type MetricFilterOperator,
} from '../../semantic-core/src/metrics/metric.ts';
import { fieldModel, resolveFieldPath } from '../../semantic-plugin/src/field-metadata.ts';
import type { KnowledgeObjectKind } from '../../semantic-plugin/src/review-api.ts';
import { Entries, put, SelectField, Strings, TextField } from './asset-form.tsx';

export type Values = Record<string, unknown>;
export type Reference = { id: string; name: string; document?: Values };
type Fields = { values: Values; update: (value: Values) => void };
type Node = Fields & { path: string };
type Catalog = { fields?: Reference[]; metrics?: Reference[]; domains?: Reference[]; incoming?: Reference[] };

export const objectLabels = { field: '字段', domain: '领域卡', metric: '指标' };
export const objectTitles = { field: '逻辑字段', domain: '领域知识', metric: '指标目录' };
export const cardStatuses = { active: '有效', deprecated: '已废弃' };
export const objectName = (kind: KnowledgeObjectKind, values: Values) => String(values[kind === 'domain' ? 'title' : 'name'] ?? values.id);
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const object = (value: unknown): Values => isPlainObject(value) ? value : {};
const calculation = (type: CalculationType = 'aggregate') => ({
  type, expression: { function_id: type === 'aggregate' ? 'count_rows' : METRIC_FUNCTIONS[type][0].id, operands: [] },
});
const expression = () => ({ function_id: 'abs', operands: [] });
const numberLiteral = () => ({ kind: 'number', value: '' });
// null keeps an unfinished draft invalid. An explicit empty string is a real text value.
const condition = () => ({ field_id: '', operator: '=', value: { type: 'text', literal: null } });
const filterGroup = () => ({ conjunction: 'AND', conditions: [condition()] });
const metricRef = () => ({ kind: 'metric', metric_id: '' });
const binaryFormula = () => ({ kind: 'binary', operator: '+', left: metricRef(), right: metricRef() });
const valueTypes = { text: '文本', number: '数值' };
const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };

export function KnowledgeMarkdown({ value }: { value: unknown }) {
  return <div className="sw-knowledge-body">
    {typeof value === 'string' && value ? <MarkdownText text={value} variant="compact" labels={markdownLabels} /> : <p>暂无正文。</p>}
  </div>;
}

export function newKnowledgeObject(kind: KnowledgeObjectKind, id: string): Values {
  if (kind === 'domain') return { id, title: '', summary: '', status: 'active', body: '' };
  if (kind === 'metric') return { id, name: '', type: 'atomic', calculation: calculation() };
  return { id, name: '', semantic_type: 'identifier' };
}

export const objectGroups = {
  field: fieldModel.groups,
  domain: [{ id: 'identity', label: '基本信息' }, { id: 'body', label: '正文' }, { id: 'relations', label: '关联' }],
  metric: [{ id: 'identity', label: '基本信息' }, { id: 'calculation', label: '计算口径' }, { id: 'references', label: '指标结构' }],
};

function Section({ id, label, children, description }: {
  id: string; label: string; children: ReactNode; description?: string;
}) {
  return <section className="sw-knowledge-edit-section" tabIndex={-1} data-model-group={id} aria-label={label}>
    <h3>{label}</h3>
    {description && <p className="sw-field-description">{description}</p>}
    <div className="sw-form-section">{children}</div>
  </section>;
}

function properties({ values, update }: Fields, path = '') {
  function text(key: string, label: string, options?: { description?: string; rows?: number; required?: boolean; suggestions?: Reference[] }) {
    return <TextField label={label} path={`${path}/${key}`} value={values[key]} description={options?.description}
      multiline={Boolean(options?.rows)} rows={options?.rows} suggestions={options?.suggestions}
      onChange={(value) => update(put(values, key, options?.required ? value : value || undefined))} />;
  }
  function select(key: string, label: string, choices: Record<string, string>, onPick?: (value: string) => void, description?: string) {
    const current = values[key];
    const options = typeof current === 'string' && current && !Object.hasOwn(choices, current) ? { ...choices, [current]: current } : choices;
    return <SelectField label={label} path={`${path}/${key}`} value={current} options={options} empty={!current}
      description={description} onChange={onPick ?? ((value) => update(put(values, key, value)))} />;
  }
  function strings(key: string, label: string, itemLabel = label, suggestions?: Reference[], description?: string) {
    return <Strings label={label} itemLabel={itemLabel} path={`${path}/${key}`} values={values[key]} description={description}
      suggestions={suggestions} onChange={(value) => update(put(values, key, value.length ? value : undefined))} />;
  }
  return { text, select, strings };
}

function Identity({ values, kind }: { values: Values; kind: KnowledgeObjectKind }) {
  return <div className="sw-knowledge-identity">
    <TextField label={kind === 'field' ? '字段 ID' : 'ID'} path="/id" value={values.id} />
  </div>;
}

function FieldFields(props: Fields) {
  const { values, update } = props;
  const { text, strings } = properties(props);
  const identity = fieldModel.groups.find(({ id }) => id === 'identity')!;
  const semantic = fieldModel.groups.find(({ id }) => id === 'semantic')!;
  const meta = (path: string) => resolveFieldPath(path)!.field;
  const enumeration = meta('enum_values');
  const radioName = useId();
  function pickType(type: string) {
    const next = put(values, 'semantic_type', type);
    update(type === 'enum' ? { ...next, enum_values: next.enum_values ?? [] } : put(next, 'enum_values', undefined));
  }
  function moveEnum(index: number, next: number) {
    const items = array(values.enum_values).slice();
    [items[index], items[next]] = [items[next], items[index]];
    update(put(values, 'enum_values', items));
  }
  return <>
    <Section {...identity}>
      <Identity kind="field" values={values} />
      {text('name', meta('name').label, { required: true, description: meta('name').description })}
      {strings('aliases', meta('aliases').label, '别名', undefined, meta('aliases').description)}
    </Section>
    <Section {...semantic}>
      <fieldset className="sw-knowledge-types" data-field-path="/semantic_type" tabIndex={-1}>
        <legend>{meta('semantic_type').label}</legend>
        <div>{fieldModel.semantic_types.map(({ id, label, description, examples, data_type_hints }) =>
          <label key={id} className="sw-knowledge-type">
            <span><input type="radio" name={radioName} value={id} checked={values.semantic_type === id}
              aria-label={label} onChange={() => pickType(id)} /> <strong>{label}</strong><code>{id}</code></span>
            <small>{description}</small>
            {!!examples.length && <small>示例 {examples.join('、')}</small>}
            {!!data_type_hints.length && <small>物理类型 {data_type_hints.join('、')}</small>}
          </label>)}</div>
      </fieldset>
      {values.semantic_type === 'enum' && <Entries {...enumeration} path="/enum_values" itemLabel="枚举值"
        items={array(values.enum_values)} create={() => ({ value: '' })} onChange={(items) => update(put(values, 'enum_values', items))}
        render={(item, path, change) => {
          const index = Number(path.substring(path.lastIndexOf('/') + 1));
          const { text } = properties({ values: object(item), update: change }, path);
          return <div className="sw-knowledge-enum-value">
            {text('value', meta('enum_values[].value').label, { required: true })}
            {text('label', meta('enum_values[].label').label)}
            <div className="sw-actions">
              <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => moveEnum(index, index - 1)}>上移</Button>
              <Button type="button" variant="ghost" size="sm" disabled={index === array(values.enum_values).length - 1}
                onClick={() => moveEnum(index, index + 1)}>下移</Button>
            </div>
          </div>;
        }} />}
      {text('description', meta('description').label, { rows: 4, description: meta('description').description })}
    </Section>
  </>;
}

function DomainFields(props: Fields & Catalog) {
  const { text, select, strings } = properties(props);
  return <>
    <Section {...objectGroups.domain[0]}>
      <Identity kind="domain" values={props.values} />
      {text('title', '标题', { required: true })}
      {select('status', '状态', cardStatuses)}
      {text('domain', '业务域')}
      {text('summary', '摘要', { rows: 2, required: true, description: '最多 120 个字符。' })}
      {strings('aliases', '别名')}
      {strings('tags', '标签')}
    </Section>
    <Section {...objectGroups.domain[1]}>
      <div className="sw-knowledge-markdown">
        {text('body', '正文（Markdown）', { rows: 13, required: true })}
        <section aria-label="正文预览">
          <h4>预览</h4>
          <KnowledgeMarkdown value={props.values.body} />
        </section>
      </div>
    </Section>
    <Section {...objectGroups.domain[2]}>
      <RelationSummary title="本卡声明" ids={array(props.values.related_cards)} catalog={props.domains} />
      <RelationSummary title="被其他卡片引用" ids={props.incoming?.map(({ id }) => id) ?? []} catalog={props.incoming} />
      {strings('related_cards', '关联卡片', '关联卡片', props.domains, '按标题或 ID 查找其他领域卡。')}
    </Section>
  </>;
}

function referenceName(value: unknown, references?: Reference[]): string {
  return references?.find(({ id }) => id === value)?.name || (typeof value === 'string' ? value : '');
}

function RelationSummary({ title, ids, catalog }: { title: string; ids: unknown[]; catalog?: Reference[] }) {
  return <section className="sw-knowledge-preview sw-sheet" aria-label={title}>
    <strong>{title}</strong>
    <span>{ids.map((id) => referenceName(id, catalog)).filter(Boolean).join('、') || '暂无。'}</span>
  </section>;
}

function ExpressionFields(props: Node & { fields?: Reference[]; type: CalculationType }) {
  const { values, update, path, fields, type } = props;
  const { select } = properties(props, path);
  const functions = Object.fromEntries(METRIC_FUNCTIONS[type].map(({ id, label }) => [id, label]));
  return <div className="sw-knowledge-node" data-field-path={path} tabIndex={-1}>
    {select('function_id', '计算函数', functions)}
    <Entries label="计算参数" itemLabel="参数" path={`${path}/operands`}
      items={array(values.operands)} create={() => ({ field_id: '' })} onChange={(items) => update(put(values, 'operands', items))}
      render={(item, itemPath, change) => {
        const operand = object(item);
        const kind = type !== 'row' || Object.hasOwn(operand, 'field_id') ? 'field'
          : operand.kind === 'number' ? 'number' : 'expression';
        return <>
          {type === 'row' && <SelectField label="参数类型" path={itemPath} value={kind}
            options={{ field: '逻辑字段', number: '数值常量', expression: '行级表达式' }} empty={false}
            onChange={(value) => change(value === 'field' ? { field_id: '' } : value === 'number' ? numberLiteral() : expression())} />}
          {kind === 'field' && <TextField label="逻辑字段" path={itemPath + '/field_id'} value={operand.field_id}
            suggestions={fields} onChange={(field_id) => change({ field_id })} />}
          {kind === 'number' && <TextField label="数值常量" path={itemPath + '/value'} value={operand.value}
            onChange={(value) => change({ kind, value })} />}
          {kind === 'expression' && <ExpressionFields values={operand} update={change} path={itemPath} fields={fields} type="row" />}
        </>;
      }} />
  </div>;
}

function CalculationFields(props: Fields & { fields?: Reference[] }) {
  const { values, update, fields } = props;
  const { select } = properties(props, '/calculation');
  const type = typeof values.type === 'string' && Object.hasOwn(CALCULATION_TYPES, values.type) ? values.type as CalculationType : 'aggregate';
  return <div className="sw-knowledge-node" data-field-path="/calculation" tabIndex={-1}>
    <div className="sw-sheet sw-knowledge-preview">
      <strong>表达式预览</strong>
      <code aria-label="表达式预览">{calculationPreview(values, type, fields)}</code>
    </div>
    {select('type', '计算类型', CALCULATION_TYPES, (type) => {
      const next = { ...values, ...calculation(type as CalculationType) };
      update(type === 'window' ? next : put(next, 'window', undefined));
    })}
    <ExpressionFields path="/calculation/expression" type={type} fields={fields}
      values={object(values.expression)} update={(value) => update(put(values, 'expression', value))} />
    {type === 'window' && <WindowFields values={object(values.window)} fields={fields}
      update={(value) => update(put(values, 'window', Object.keys(value).length ? value : undefined))} />}
  </div>;
}

export function calculationPreview(calculation: Values, type: CalculationType, fields?: Reference[]): string {
  const expression = expressionPreview(object(calculation.expression), type, fields);
  if (type !== 'window' || expression === '—') return expression;
  const window = object(calculation.window);
  const partitions = array(window.partition_by).map((id) => referenceName(id, fields)).filter(Boolean);
  const order = object(window.order_by);
  const orderBy = referenceName(order.field_id, fields);
  const clauses = [
    partitions.length ? `PARTITION BY ${partitions.join(', ')}` : '',
    orderBy ? `ORDER BY ${orderBy} ${order.direction === 'DESC' ? 'DESC' : 'ASC'}` : '',
  ].filter(Boolean);
  return `${expression} OVER (${clauses.join(' ')})`;
}

function expressionPreview(expression: Values, type: CalculationType, fields?: Reference[]): string {
  const fn = metricFunction(type, String(expression.function_id));
  if (!fn) return '—';
  if (fn.id === 'count_rows') return 'COUNT(*)';
  const args = array(expression.operands).map((value) => {
    const operand = object(value);
    if (Object.hasOwn(operand, 'field_id')) return referenceName(operand.field_id, fields) || '字段';
    if (operand.kind === 'number') return String(operand.value || '数值');
    return expressionPreview(operand, 'row', fields);
  });
  if (fn.operator) return `(${(args.length ? args : fn.parameters).join(` ${fn.operator} `)})`;
  return `${fn.sql}(${fn.distinct ? 'DISTINCT ' : ''}${args.join(', ')})`;
}

function filterLiteral(type: unknown, literal: unknown): string {
  const text = String(literal ?? '');
  return type === 'number' ? text : `'${text.replaceAll("'", "''")}'`;
}

export function filterPreview(filter: Values, fields?: Reference[]): string {
  return array(filter.conditions).map((value) => {
    const node = object(value);
    if (Array.isArray(node.conditions)) return `(${filterPreview(node, fields)})`;
    const field = referenceName(node.field_id, fields) || '字段';
    const operator = String(node.operator ?? '=');
    if (!conditionNeedsValue(operator as MetricFilterOperator)) return `${field} ${operator}`;
    const { type, literal, literals } = object(node.value);
    if (operator === 'IN') {
      const members = array(literals).map((member) => filterLiteral(type, member)).join(', ');
      return `${field} IN (${members})`;
    }
    return `${field} ${operator} ${filterLiteral(type, literal)}`;
  }).join(filter.conjunction === 'OR' ? ' OR ' : ' AND ');
}

function formulaPreview(formula: Values, metrics?: Reference[]): string {
  if (formula.kind === 'metric') return referenceName(formula.metric_id, metrics) || '指标';
  if (formula.kind === 'number') return String(formula.value || '数值');
  if (formula.kind !== 'binary') return '';
  return `(${formulaPreview(object(formula.left), metrics)} ${String(formula.operator)} ${formulaPreview(object(formula.right), metrics)})`;
}

function WindowFields(props: Fields & { fields?: Reference[] }) {
  const path = '/calculation/window';
  const { values, update, fields } = props;
  const { strings } = properties(props, path);
  const order = object(values.order_by);
  const { text, select } = properties({ values: order, update: (value) => update(put(values, 'order_by', value)) }, `${path}/order_by`);
  return <fieldset className="sw-entry" data-field-path={path} tabIndex={-1}>
    <legend>窗口</legend>
    {strings('partition_by', '分区字段', '分区字段', fields)}
    {values.order_by === undefined
      ? <Button type="button" variant="outline" size="sm" onClick={() => update(put(values, 'order_by', { field_id: '', direction: 'ASC' }))}>设置排序</Button>
      : <>
          {text('field_id', '排序字段', { suggestions: fields, required: true })}
          {select('direction', '排序方向', { ASC: '升序', DESC: '降序' })}
          <Button type="button" variant="ghost" size="sm" onClick={() => update(put(values, 'order_by', undefined))}>移除排序</Button>
        </>}
  </fieldset>;
}

function ConditionFields(props: Node & { fields?: Reference[] }) {
  const { values, update, path, fields } = props;
  const { text, select } = properties(props, path);
  const value = object(values.value);
  const setValue = (next: Values) => update(put(values, 'value', next));
  const valueInput = properties({ values: value, update: setValue }, `${path}/value`);
  function literalInput(literal: unknown, key: string, change: (next: string | null) => void) {
    return <>
      <TextField label="筛选值" path={key} value={literal} description={literal == null ? '未填写' : undefined}
        onChange={(input) => change(input || null)} />
      {value.type === 'text' && <label className="sw-batch-row">
        <input type="checkbox" checked={literal === ''} onChange={(event) => change(event.target.checked ? '' : null)} />
        空字符串
      </label>}
    </>;
  }
  function pickOperator(operator: string) {
    let nextValue: Values | undefined;
    if (operator === 'IN') {
      nextValue = { type: value.type ?? 'text', literals: [value.literal ?? null] };
    } else if (conditionNeedsValue(operator as MetricFilterOperator)) {
      const literals = array(value.literals);
      nextValue = { type: value.type ?? 'text', literal: value.literal ?? (literals.length === 1 ? literals[0] : null) };
    }
    update({ ...put(values, 'value', nextValue), operator });
  }
  return <>
    {text('field_id', '筛选字段', { suggestions: fields, required: true })}
    {select('operator', '运算符', METRIC_FILTER_OPERATORS, pickOperator)}
    {conditionNeedsValue(values.operator as MetricFilterOperator) && <>
      {valueInput.select('type', '字面量类型', valueTypes)}
      {values.operator === 'IN'
        ? <Entries label="筛选值列表" itemLabel="筛选值" path={`${path}/value/literals`} items={array(value.literals)}
            create={() => null} render={literalInput} onChange={(literals) => setValue({ ...value, literals })} />
        : literalInput(value.literal, `${path}/value/literal`, (literal) => setValue({ ...value, literal }))}
    </>}
  </>;
}

function FilterFields(props: Node & { fields?: Reference[] }) {
  const { values, update, path, fields } = props;
  const { select } = properties(props, path);
  return <div className="sw-knowledge-node" data-field-path={path} tabIndex={-1}>
    {select('conjunction', '组合条件', { AND: '全部满足 · AND', OR: '任一满足 · OR' })}
    <Entries label="筛选条件" itemLabel="条件" path={`${path}/conditions`}
      items={array(values.conditions)} create={condition} onChange={(items) => update(put(values, 'conditions', items))}
      render={(value, itemPath, change) => {
        const node = object(value);
        const group = Object.hasOwn(node, 'conditions');
        return <>
          <SelectField label="条件类型" path={itemPath} value={group ? 'group' : 'condition'}
            options={{ condition: '字段条件', group: '条件组' }} empty={false}
            onChange={(value) => change(value === 'group' ? filterGroup() : condition())} />
          {group ? <FilterFields values={node} update={change} path={itemPath} fields={fields} />
            : <ConditionFields values={node} update={change} path={itemPath} fields={fields} />}
        </>;
      }} />
  </div>;
}

function FormulaFields(props: Node & { metrics?: Reference[]; label: string }) {
  const { values, update, path, metrics, label } = props;
  const { text, select } = properties(props, path);
  return <fieldset className="sw-entry sw-knowledge-node" data-field-path={path} tabIndex={-1}>
    <legend>{label}</legend>
    {select('kind', '节点类型', { metric: '引用指标', number: '数值常量', binary: '四则运算' }, (kind) => {
      update(kind === 'binary' ? binaryFormula() : kind === 'metric' ? metricRef() : numberLiteral());
    })}
    {values.kind === 'metric' && text('metric_id', '引用指标', { suggestions: metrics, required: true })}
    {values.kind === 'number' && text('value', '数值常量', { required: true })}
    {values.kind === 'binary' && <>
      {select('operator', '运算符', Object.fromEntries(METRIC_FORMULA_OPERATORS.map((value) => [value, value])))}
      {(['left', 'right'] as const).map((side) =>
        <FormulaFields key={side} values={object(values[side])} metrics={metrics} update={(value) => update(put(values, side, value))}
          path={`${path}/${side}`} label={side === 'left' ? '左操作数' : '右操作数'} />)}
    </>}
  </fieldset>;
}

type MetricDiscoveryContent = { scopePreview?: ReactNode; discovery?: ReactNode; fixedMetricType?: boolean };

function MetricFields(props: Fields & Catalog & MetricDiscoveryContent) {
  const { values, update, fields, metrics, scopePreview, discovery } = props;
  const { text, select, strings } = properties(props);
  const parents = array(values.parent_metric_ids);
  const formula = formulaPreview(object(values.formula), metrics);
  function changeType(type: string) {
    const { calculation: _calculation, where: _where, parent_metric_ids: _parents, formula: _formula, ...identity } = values;
    update({ ...identity, type, ...(type === 'atomic' ? { calculation: calculation() }
      : type === 'derived' ? { parent_metric_ids: [] } : { formula: binaryFormula() }) });
  }
  return <>
    <Section {...objectGroups.metric[0]}>
      <Identity kind="metric" values={values} />
      {text('name', '指标名', { required: true })}
      {props.fixedMetricType
        ? <TextField label="指标类型" path="/type" value={METRIC_TYPES[values.type as keyof typeof METRIC_TYPES]} />
        : select('type', '指标类型', METRIC_TYPES, changeType)}
      {text('description', '描述', { rows: 3 })}
      {strings('aliases', '别名')}
    </Section>
    <Section {...objectGroups.metric[1]}>
      {values.type === 'atomic' && <CalculationFields values={object(values.calculation)} fields={fields}
        update={(value) => update(put(values, 'calculation', value))} />}
      {values.type === 'derived' && <>
        {strings('parent_metric_ids', '父指标', '父指标', metrics, '单一父指标需要筛选条件。')}
        {scopePreview}
        <section className="sw-metric-local-conditions" aria-label="本层条件">
          <h4>本层条件</h4>
          {values.where === undefined ? <Button type="button" variant="outline" size="sm" data-field-path="/where"
            onClick={() => update(put(values, 'where', filterGroup()))}>设置筛选条件</Button>
            : <>
              <FilterFields values={object(values.where)} path="/where" fields={fields}
                update={(value) => update(put(values, 'where', value))} />
              <Button type="button" variant="ghost" size="sm"
                onClick={() => update(put(values, 'where', undefined))}>移除筛选条件</Button>
            </>}
        </section>
        {discovery}
      </>}
      {values.type === 'composite' && <>
        {formula && <div className="sw-sheet sw-knowledge-preview"><strong>表达式预览</strong><code>{formula}</code></div>}
        <FormulaFields label="计算公式" values={object(values.formula)} path="/formula"
          metrics={metrics} update={(value) => update(put(values, 'formula', value))} />
      </>}
    </Section>
    <Section {...objectGroups.metric[2]}>
      {values.type === 'derived' && <RelationSummary title="直接依赖" ids={parents} catalog={metrics} />}
      <RelationSummary title="被其他指标引用" ids={props.incoming?.map(({ id }) => id) ?? []} catalog={props.incoming} />
    </Section>
  </>;
}

export function KnowledgeObjectFields({ kind, ...props }: Fields & Catalog & MetricDiscoveryContent & { kind: KnowledgeObjectKind }) {
  if (kind === 'field') return <FieldFields {...props} />;
  if (kind === 'domain') return <DomainFields {...props} />;
  return <MetricFields {...props} />;
}
