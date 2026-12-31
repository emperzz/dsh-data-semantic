import type { KnowledgeStore } from 'dsh-semantic-core';

type Check = ReturnType<KnowledgeStore['verifyKnowledgeChanges']>['items'][number];

// The store compares every approved member. Show the exceptions, never infer
// a revision from a newer timestamp or a matching document ID alone.
export function publicationComparison(item: Check) {
  const { read, verified } = item;
  const status = 'status' in item ? item.status : undefined;
  const approved = 'approved' in item ? item.approved : undefined;
  const exceptions = approved?.filter(member => !['match', 'deleted'].includes(member.comparison) || member.applying) ?? [];
  let comparison = 'unverified';
  if (verified) comparison = approved?.[0]?.comparison === 'deleted' ? 'deleted' : 'match';
  else if (status === 'applying' || exceptions.some(member => member.applying)) comparison = 'unsettled';
  else if (status && status !== 'applied') comparison = 'not_applied';
  else if (read === 'ok' && status === 'applied' && exceptions.length &&
    exceptions.every(member => member.comparison === 'different' && 'later' in member && member.later?.length)) {
    comparison = 'revised';
  }
  return { comparison, exceptions, approved, status };
}

function project(item: Check) {
  const { id, read, verified } = item;
  const { comparison, exceptions, approved, status } = publicationComparison(item);
  const base = { id, read, ...(status && { status }), verified, comparison,
    ...(approved && { compared: approved.length }),
    ...((comparison === 'unverified' || comparison === 'unsettled') && { detail_required: true }) };
  const metadata = 'document' in item && item.document ? {
    document: item.document, operation: item.operation,
    ...(item.dsh_session_id && { dsh_session_id: item.dsh_session_id }),
    ...(item.superseded_by && { superseded_by: item.superseded_by }),
    ...(item.review && { review: { outcome: item.review.outcome, automatic: !!item.review.automatic } }),
  } : {};
  const details = {
    ...(exceptions.length && { exceptions }),
    ...('diagnostics' in item && item.diagnostics && { diagnostics: item.diagnostics }),
    ...('detail_required' in item && item.detail_required === true && { detail_required: true, reason: 'check_snapshot' }),
  };
  return [
    { ...base, detail_required: true, omitted: 'details_and_metadata' },
    { ...base, ...details, detail_required: true, omitted: 'metadata' },
    { ...base, ...details, ...metadata },
  ];
}

// Reserve all IDs and decisions first, then add each view's details in priority order.
export function inlineChangeItems<Row extends object[]>(rows: Row[]) {
  // rc.5 spills a text block above 12,500 estimated tokens (four chars/token).
  // Bound UTF-8 bytes more conservatively, including room for the summary.
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const result: Row[number][] = rows.map(row => row[0]);
  let remaining = 48 * 1024 - size({ items: result });
  for (let level = 1; rows.some(row => row.length > level); level++) {
    rows.forEach((row, index) => {
      if (!row[level]) return;
      const extra = size(row[level]) - size(result[index]);
      if (extra > remaining) return;
      remaining -= extra;
      result[index] = row[level];
    });
  }
  return result;
}

export function verificationReceipt({ items }: ReturnType<KnowledgeStore['verifyKnowledgeChanges']>) {
  return { items: inlineChangeItems(items.map(project)) };
}

export function verificationSummary({ items }: ReturnType<typeof verificationReceipt>) {
  const count = (result: string) => items.filter(item => item.comparison === result).length;
  const applied = items.filter(item => item.status === 'applied').length;
  const omitted = items.filter(item => 'omitted' in item).length;
  return `共 ${items.length} 条，状态已应用 ${applied} 条。现状匹配 ${count('match')}，已核实删除 ${count('deleted')}，后续修订 ${count('revised')}，` +
    `无法核实 ${count('unverified')}，涉及待结算 ${count('unsettled')}，未应用 ${count('not_applied')}。` +
    (omitted ? `${omitted} 条省略明细，缩小批次或按对象查历史。` : '') +
    '仅 verified=true 确认批准内容与现状匹配。详情和证据用 id 单查，勿重提。';
}
