import type { AssetEditRecord } from 'dsh-semantic-core';
import { AssetDiff } from '../../semantic-plugin/src/asset-diff.tsx';
import { ProposalDocument, requestWorkbench } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { assetEditsPath, type AssetHistoryEntry } from '../../semantic-plugin/src/review-api.ts';

export function assetEditStatus(status: AssetHistoryEntry['status']) {
  return status === 'applying' ? '待结算' : '已保存';
}

export function resumeAssetEdit(id: string) {
  return requestWorkbench(new URL(assetEditsPath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
  });
}

export function AssetEditSnapshots({ edit }: { edit: AssetEditRecord }) {
  return <>
    <AssetDiff before={edit.apply.before} after={edit.apply.after} />
    <details className="sw-snapshots"><summary>完整前后像</summary>
      <ProposalDocument title="编辑前" value={edit.apply.before} />
      <ProposalDocument title="保存结果" value={edit.apply.after} />
    </details>
  </>;
}
