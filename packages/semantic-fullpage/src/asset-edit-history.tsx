import type { AssetEditRecord } from 'dsh-semantic-core';
import { ReviewComparison } from '../../semantic-plugin/src/review-comparison.tsx';
import { ProposalDocument, requestWorkbench, reviewFeedback } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { assetEditsPath, type AssetHistoryEntry } from '../../semantic-plugin/src/review-api.ts';

export function assetEditStatus(status: AssetHistoryEntry['status']) {
  return status === 'applying' ? '待结算' : '已保存';
}

export function resumeAssetEdit(id: string) {
  return requestWorkbench(new URL(assetEditsPath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
  });
}

export function AssetEditSnapshots({ edit, error }: { edit: AssetEditRecord; error?: Error }) {
  const resultLabel = edit.status === 'applying' ? '待结算快照' : '保存结果';
  return <ReviewComparison type="asset" before={edit.apply.before} after={edit.apply.after}
    resultLabel={resultLabel} feedback={reviewFeedback(error)} documents={
      <details className="sw-snapshots"><summary>{edit.operation === 'create' ? '完整保存快照' : '完整前后像'}</summary>
        {edit.operation === 'update' && <ProposalDocument title="编辑前" value={edit.apply.before} />}
        <ProposalDocument title={resultLabel} value={edit.apply.after} />
      </details>
    } />;
}
