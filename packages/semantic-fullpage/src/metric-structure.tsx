import { useState } from 'react';
import type { MetricStructure } from '../../semantic-plugin/src/review-api.ts';

type Edge = MetricStructure['edges'][number];
type Branch = { edge: Edge; path: string };
type Tree = { nodes: Map<string, MetricStructure['nodes'][number]>; branches: Map<string, Branch[]> };

function MetricBranches({ tree, ancestors, onPick }: {
  tree: Tree; ancestors: string[]; onPick: (id: string) => void;
}) {
  const branches = tree.branches.get(ancestors.at(-1)!) ?? [];
  return <ul className="sw-metric-branches">{branches.map(({ edge, path }) =>
    <MetricBranch key={path} tree={tree} edge={edge} path={path} ancestors={ancestors} onPick={onPick} />)}</ul>;
}

function MetricBranch({ tree, edge, path, ancestors, onPick }: {
  tree: Tree; edge: Edge; path: string; ancestors: string[]; onPick: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = edge.to_metric_id;
  const node = tree.nodes.get(id);
  const cycle = ancestors.includes(id);
  const issue = cycle ? `依赖循环 · ${[...ancestors, id].join(' → ')}` : edge.issue?.message;
  const terminal = cycle || !node || edge.terminal;
  const expandable = !terminal && tree.branches.has(id);
  return <li>
    <div className="sw-metric-branch-row">
      <span className="sw-review-subdued">{edge.kind === 'parent' ? '来源' : '公式输入'}</span>
      {node ? <button className="sw-change-link" type="button" onClick={() => onPick(id)}>{node.name}</button> : <code>{id}</code>}
      <code>{path}</code>
      {expandable && <button className="sw-change-link" type="button" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开'} {node.name} 的依赖</button>}
    </div>
    {issue && <p className="sw-metric-edge-issue">{issue}</p>}
    {expandable && expanded && <MetricBranches tree={tree} ancestors={[...ancestors, id]} onPick={onPick} />}
  </li>;
}

export function MetricStructureView({ id, structure, onPick }: {
  id: string; structure: MetricStructure; onPick: (id: string) => void;
}) {
  const nodes = new Map(structure.nodes.map((node) => [node.id, node]));
  const branches = new Map<string, Branch[]>();
  for (const edge of structure.edges) {
    const links = branches.get(edge.from_metric_id) ?? [];
    links.push(...edge.paths.map((path) => ({ edge, path })));
    branches.set(edge.from_metric_id, links);
  }
  for (const links of branches.values()) {
    if (links[0]?.edge.kind === 'formula_input') links.sort((a, b) => a.path.localeCompare(b.path));
  }
  return <>
    <section aria-label="依赖结构">
      <h4>依赖结构</h4>
      {structure.issues.map(({ code, path, message }) => <p className="sw-metric-edge-issue" key={code}><code>{path}</code> {message}</p>)}
      {branches.has(id) ? <MetricBranches key={id} tree={{ nodes, branches }} ancestors={[id]} onPick={onPick} />
        : <p>没有上游指标。</p>}
    </section>
    <section aria-label="被其他指标引用">
      <h4>被其他指标引用</h4>
      {structure.used_by.length ? <ul className="sw-metric-relations">{structure.used_by.map((use) => <li key={use.from_metric_id}>
        <button className="sw-change-link" type="button" onClick={() => onPick(use.from_metric_id)}>{use.name}</button>
        <span className="sw-review-subdued">{use.kind === 'parent' ? '来源' : '公式输入'}</span>
        {use.paths.map((path) => <code key={path}>{path}</code>)}
      </li>)}</ul> : <p>暂无。</p>}
    </section>
    {!!(structure.inferred_parents.length || structure.inferred_children.length) && <section aria-label="口径推断">
      <h4>口径推断</h4>
      <ul className="sw-metric-relations">
        {structure.inferred_parents.map(({ id, name }) => <li key={id}><span className="sw-metric-inferred">推断上级</span>
          <button type="button" className="sw-change-link" onClick={() => onPick(id)}>{name}</button></li>)}
        {structure.inferred_children.map(({ id, name }) => <li key={id}><span className="sw-metric-inferred">推断下级</span>
          <button type="button" className="sw-change-link" onClick={() => onPick(id)}>{name}</button></li>)}
      </ul>
    </section>}
  </>;
}
