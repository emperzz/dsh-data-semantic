import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ProposalBatchItem, ProposalBatchResult, ProposalBatchStatus } from 'dsh-semantic-core';
import { useState } from 'react';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { proposalBatchLabels, proposalBatchesPath, type ChangeSelection } from '../../semantic-plugin/src/review-api.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';

function resultSummary(counts: ProposalBatchResult['counts']) {
  return Object.entries(counts).map(([status, count]) =>
    `${proposalBatchLabels[status as ProposalBatchStatus]} ${count} 条`).join(' / ');
}

function selectionFor(item: ProposalBatchItem): ChangeSelection | undefined {
  if (!item.changeId || !item.document) return undefined;
  if (item.operation === 'delete') return `document-maintenance:${item.changeId}`;
  const kind = item.document.type === 'asset' && item.operation === 'update' ? 'asset-update' : item.document.type;
  return `${kind}:${item.changeId}`;
}

export function ProposalBatches({ revision, onRefresh, onOpenChange }: {
  revision: number; onRefresh: () => void; onOpenChange: (selection: ChangeSelection) => void;
}) {
  const batches = useWorkbenchQuery<ProposalBatchResult[]>(proposalBatchesPath, revision, undefined, true);
  const [retrying, setRetrying] = useState(false);
  const [feedback, setFeedback] = useState<{ batchId: string; key: string; error?: string }>();

  async function retry(id: string, key: string) {
    setRetrying(true);
    setFeedback(undefined);
    try {
      await requestWorkbench<ProposalBatchResult>(new URL(proposalBatchesPath, document.baseURI), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, key }),
      });
      setFeedback({ batchId: id, key });
      onRefresh();
    } catch (error) {
      setFeedback({ batchId: id, key, error: (error as Error).message });
    } finally {
      setRetrying(false);
    }
  }

  return <section aria-labelledby="sw-batch-heading">
    <h3 id="sw-batch-heading">批量提案</h3>
    {batches.error ? <WorkbenchEmpty title="无法读取批次。" description={batches.error} error action="重试读取批次" onAction={onRefresh} />
      : !batches.data ? <p role="status">正在读取批次…</p>
      : batches.data.length === 0 ? <WorkbenchEmpty title="暂无批量提案。" description="从原生会话提交批量提案后，可在这里查看逐项结果。" />
      : <div className="sw-batch-list">{batches.data.map((batch) => <article key={batch.id} className="sw-batch-card">
        <header>
          <h4>{batch.requestId}</h4>
          <span className="sw-review-subdued">{resultSummary(batch.counts)}</span>
        </header>
        <p className="sw-review-subdued"><time dateTime={batch.createdAt}>{new Date(batch.createdAt).toLocaleString()}</time></p>
        <ul>{batch.items.map((item) => {
          const selection = selectionFor(item);
          const message = feedback?.batchId === batch.id && feedback.key === item.key && feedback;
          return <li key={item.key}>
            <div className="sw-batch-row">
              <strong>{item.key}</strong>
              {item.operation === 'delete' && <span>删除提案</span>}
              {item.document && <code>{item.document.id}</code>}
              <span className="sw-status" data-status={item.status === 'automatic-applied' ? 'applied' :
                item.status === 'failed' ? 'rejected' : item.status}>{proposalBatchLabels[item.status]}</span>
              {selection && <button type="button" className="sw-change-link" aria-label={`查看变更 ${item.key}`}
                onClick={() => onOpenChange(selection)}>查看变更</button>}
              {item.retryable && <Button type="button" variant="outline" size="sm" aria-label={`重试条目 ${item.key}`}
                disabled={retrying || batches.refreshing} onClick={() => void retry(batch.id, item.key)}>重试条目</Button>}
            </div>
            {item.diagnostics.length > 0 && <ul className="sw-batch-diagnostics">
              {item.diagnostics.map(({ code, path, message }, index) => <li key={index}>
                {code && <code>{code} </code>}{path && <code>{path} </code>}{message}
              </li>)}
            </ul>}
            {message && (message.error ? <p role="alert">{message.error}</p> : <p role="status">已重试此条目。</p>)}
          </li>;
        })}</ul>
      </article>)}</div>}
  </section>;
}
