import type { KnowledgeObjectUsage } from '../../semantic-plugin/src/review-api.ts';

export function ObjectUsage({ title, usage, onOpenAsset }: {
  title: string; usage: KnowledgeObjectUsage[]; onOpenAsset: (id: string) => void;
}) {
  return <section className="sw-knowledge-usage" aria-label={title}>
    <h4>{title}</h4>
    {usage.length === 0 ? <p>暂无物理列绑定。</p> : <>
      <p>当前被 {new Set(usage.map(({ assetId }) => assetId)).size} 项资产、{usage.length} 个物理列引用。</p>
      <div className="sw-changes-table-wrap" tabIndex={0}>
        <table aria-label="资产物理列">
          <thead><tr><th scope="col">资产</th><th scope="col">表内列名</th></tr></thead>
          <tbody>{usage.map(({ assetId, assetName, column }) =>
            <tr key={JSON.stringify([assetId, column])}>
              <td><button type="button" className="sw-change-link" onClick={() => onOpenAsset(assetId)}
                aria-label={`${assetId} · ${column}`}>{assetName}</button></td>
              <td><code>{column}</code></td>
            </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
