import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AutoReviewPolicy } from 'dsh-semantic-core';
import { useState, type FormEvent } from 'react';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { autoReviewPolicyPath } from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';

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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const result = await requestWorkbench<AutoReviewPolicy>(new URL(autoReviewPolicyPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: policy.version, scope: { enabled } }),
      });
      setPolicy(result);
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
      <dt>策略版本</dt><dd><code>{policy.version}</code></dd>
    </dl>}
    <fieldset className="sw-auto-review-fields" disabled={saving}>
      <label className="sw-batch-row"><input type="checkbox" checked={enabled}
        onChange={(event) => { setEnabled(event.target.checked); setSaved(false); }} />启用自动审批</label>
      <p className="sw-review-subdued">启用后，助手新提交的创建、更新、删除及联合建档提案通过审批检查即自动应用。</p>
      <p><strong>此设置包括删除资产、字段、指标和领域卡。</strong> 已启用时，删除通过检查后立即生效，无需再次确认。</p>
      <p className="sw-review-subdued">系统检查读取版本、引用和开放变更。助手可能误判知识是否失效。需要逐条核对删除依据时，请关闭自动审批。</p>
    </fieldset>
    <div className="sw-batch-row">
      <Button type="submit" variant="primary" disabled={saving}>
        {saving ? '正在保存…' : '保存自动审批设置'}
      </Button>
      {error && <Button type="button" variant="outline" onClick={onRefresh}>重新读取设置</Button>}
      {saved && <span role="status">设置已生效。</span>}
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}
