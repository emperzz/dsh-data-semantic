import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AutoReviewPolicy } from 'dsh-semantic-core';
import { useState, type FormEvent } from 'react';
import { PROPOSAL_KEYS } from '../../semantic-core/src/changes/keys.ts';
import { resolveAssetPath } from '../../semantic-plugin/src/asset-metadata.ts';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { autoReviewPolicyPath } from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';

const dimensionLabel = (key: string) => resolveAssetPath('/' + key)?.field.label ?? key;

export function AutoReviewSettings({ revision, onRefresh }: { revision: number; onRefresh: () => void }) {
  const policy = useWorkbenchQuery<AutoReviewPolicy>(autoReviewPolicyPath, revision, undefined, true);
  return <section aria-labelledby="sw-auto-review-heading" className="sw-auto-review-settings">
    <h3 id="sw-auto-review-heading">自动审批设置</h3>
    {policy.error ? <WorkbenchEmpty title="无法读取自动审批设置。" description={policy.error} error
      action="重新读取设置" onAction={onRefresh} />
      : policy.data ? <PolicyForm key={policy.data.version ?? 'default'} initial={policy.data} onRefresh={onRefresh} />
      : <p role="status">正在读取自动审批设置…</p>}
  </section>;
}

function PolicyForm({ initial, onRefresh }: { initial: AutoReviewPolicy; onRefresh: () => void }) {
  const [policy, setPolicy] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [assetText, setAssetText] = useState(initial.assetIds.join('\n'));
  const [dimensions, setDimensions] = useState(initial.dimensions);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const assetIds = [...new Set(assetText.split(/\r?\n/u).map((id) => id.trim()).filter(Boolean))];

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const result = await requestWorkbench<AutoReviewPolicy>(new URL(autoReviewPolicyPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: policy.version, scope: { enabled, operation: 'update', assetIds, dimensions } }),
      });
      setPolicy(result);
      setAssetText(result.assetIds.join('\n'));
      setDimensions(result.dimensions);
      setSaved(true);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={(event) => void save(event)}>
    <p><strong>当前策略</strong> <span className="sw-status" data-status={policy.enabled ? 'applied' : 'withdrawn'}>
      {policy.enabled ? '已启用' : '已关闭'}
    </span></p>
    {policy.enabled && <dl className="sw-auto-review-scope">
      <dt>生效操作</dt><dd>普通资产更新</dd>
      <dt>生效资产</dt><dd>{policy.assetIds.join('、')}</dd>
      <dt>生效维度</dt><dd>{policy.dimensions.map(dimensionLabel).join('、')}</dd>
      <dt>策略版本</dt><dd><code>{policy.version}</code></dd>
    </dl>}
    <fieldset className="sw-auto-review-fields" disabled={saving}>
      <label className="sw-batch-row"><input type="checkbox" checked={enabled}
        onChange={(event) => { setEnabled(event.target.checked); setSaved(false); }} />启用自动审批</label>
      <p className="sw-review-subdued">适用于通过预检的普通资产更新。资产和全部修改维度须在下方范围内。</p>
      <label className="sw-field">资产 ID（每行一个）
        <textarea rows={3} spellCheck={false} value={assetText}
          onChange={(event) => { setAssetText(event.target.value); setSaved(false); }} />
      </label>
      <fieldset className="sw-auto-review-dimensions">
        <legend>允许的修改维度</legend>
        {PROPOSAL_KEYS.asset.map((key) => <label key={key}>
          <input type="checkbox" checked={dimensions.includes(key)} onChange={(event) => {
            setDimensions(event.target.checked ? [...dimensions, key] : dimensions.filter((dimension) => dimension !== key));
            setSaved(false);
          }} /> {dimensionLabel(key)}
        </label>)}
      </fieldset>
    </fieldset>
    <div className="sw-batch-row">
      <Button type="submit" variant="primary" disabled={saving || (enabled && (assetIds.length === 0 || dimensions.length === 0))}>
        {saving ? '正在保存…' : '保存自动审批设置'}
      </Button>
      {error && <Button type="button" variant="outline" onClick={onRefresh}>重新读取设置</Button>}
      {saved && <span role="status">设置已生效。</span>}
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}
