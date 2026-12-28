import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectReport } from '../packages/semantic-eval/src/report.ts';
import { comparisonPairs } from '../packages/semantic-eval/src/strategies.ts';
import { scorer } from '../packages/semantic-eval/src/run.ts';
import { analyze, batchSegment, dimensions, groupAnalysis, inPairFilter } from '../packages/semantic-fullpage/src/evaluation-groups.ts';
import { batchStrategies, roundStrategies } from '../packages/semantic-fullpage/src/evaluation-strategies.ts';
import { verifiedRound } from '../packages/semantic-fullpage/src/evaluation-sources.ts';

function batch(batchId, ids, scores) {
  return { parent: { batchId, availability: 'available', planned: ids.length }, questionIds: ids,
    entries: Object.entries(scores).map(([strategy, ex]) => {
      const items = ids.map((id, i) => ({
        question: { question_id: id, evidence: id % 2 ? '  ' : 'hint ' + id, difficulty: id % 3 ? 'simple' : 'moderate', db_id: 'db' + (id % 2) },
        state: 'graded', attempts: [],
        result: { ex: ex[i], bird_ex: !id && strategy === 'A' ? 0 : ex[i], selected_db_id: 'db0', target_db_id: 'db' + (id % 2),
          status: ex[i] ? 'correct' : 'result_mismatch', scorer_version: scorer.version },
      }));
      const report = projectReport(items, []);
      report.rows.forEach(row => {
        const id = row.questionId;
        row.cost = { input: strategy === 'A' ? 0 : 10, output: strategy === 'A' ? 5 : undefined,
          durationMs: strategy === 'B' && !id ? 0 : 25 };
      });
      if (strategy === 'B') report.rows.reverse();
      return { batch: { batchId, executionId: batchId + strategy, conditions: { strategy } }, report };
    }) };
}

test('incremental tokens use all matched outcomes, require full coverage and a positive net gain', () => {
  const matched = batch('first', [0, 1, 2, 3, 4], { A: [1, 0, 0, 1, 0], B: [1, 1, 1, 0, 0] });
  const onlyA = batch('last', [5], { A: [1] });
  const compare = (basis = 'current') => roundStrategies({ total: 7, assigned: 6, batches: [matched, onlyA] }, basis).comparison;
  const [a, b] = matched.entries.map(e => e.report.rows);
  onlyA.entries[0].report.rows[0].cost.input = 50_000;
  for (const row of b) row.cost.output = row.questionId;
  assert.deepEqual(compare().tokens, { complete: 5, difference: 35, perGain: 35 });
  assert.equal(compare('bird').tokens.perGain, 17.5);
  assert.equal(compare().left.cost.input.total, 50_000);
  assert.equal(compare().right.cost.output.average, 2);
  // Missing output on a mutually incorrect question must suppress the ratio.
  b[0].cost.output = undefined;
  assert.deepEqual(compare().tokens, { complete: 4, difference: null, perGain: null });
  assert.equal(compare().right.cost.output.average, 1.5);
  assert.equal(compare().pairedCost.output.count, 1);
  b[0].cost.output = 4;
  a[4].cost.input = 35;
  assert.equal(compare().tokens.perGain, 0);
  a[4].cost.input = 55;
  assert.equal(compare().tokens.perGain, -20);
  a[1].ex = 1;
  assert.equal(compare().tokens.perGain, null);
  a[2].ex = 1;
  assert.equal(compare().tokens.perGain, null);
  for (const row of b) { row.ex = null; row.cost.output = undefined; }
  assert.deepEqual(compare().tokens, { complete: 0, difference: null, perGain: null });
  assert.equal(compare().right.cost.output.average, null);
});

test('review uses the latest verdict per profile, keeps selection coverage and pairs only reviewed peers', () => {
  const first = batch('first', [0, 1, 2, 3, 4], { A: [1, 1, 0, 0, 1], B: [0, 1, 1, 0, 0] });
  const make = (verdict, profile = 'v1', jobId = 'new') => ({ jobId, profile, modelLabel: '同一模型', verdict });
  const [a, b] = first.entries.map(entry => entry.report.rows);
  a[0].reviews = [make('correct', 'v2'), make('incorrect'), make('correct', 'v1', 'old')];
  a[1].reviews = [make('correct')];
  a[2].reviews = [make('reference_error')];
  a[3].reviews = [make('ambiguous')];
  b[4].reviews = [make('correct')]; // #0, B rows are reversed
  b[3].reviews = [make('incorrect')];
  b[1].reviews = [make('unknown'), make('correct', 'v2')];
  b[0].reviews = [make('correct')];
  const round = { total: 5, assigned: 5, batches: [first] };
  const scope = roundStrategies(round, 'review:v1');
  const { comparison } = scope;
  assert.deepEqual(comparison.left.formal, {
    selection: { numerator: 3, denominator: 5 }, sql: { numerator: 1, denominator: 2 }, endToEnd: { numerator: 3, denominator: 4 },
  });
  assert.deepEqual(comparison.left.verdicts, { correct: 1, incorrect: 1, reference_error: 1, ambiguous: 1 });
  assert.deepEqual(comparison.right.overall, { numerator: 2, denominator: 3 });
  assert.deepEqual(comparison.counts, { both: 0, leftOnly: 1, rightOnly: 1, neither: 0, unpaired: 3 });
  assert.equal(roundStrategies(round, 'review:v2').comparison.paired, 0);
  assert.equal(groupAnalysis(scope, 'left').find(g => g.label === '问题模糊同时正确').comparison.counts.unpaired, 1);
  checkPartition(scope);
  assert.deepEqual(roundStrategies(round, 'bird').comparison.left.formal.endToEnd, { numerator: 2, denominator: 5 });
  assert.deepEqual(roundStrategies(round, 'current').comparison.left.formal.endToEnd, { numerator: 3, denominator: 5 });
});

function checkPartition(scope) {
  const total = scope.comparison;
  for (const dimension of Object.keys(dimensions(scope.pair))) {
    const groups = groupAnalysis(scope, dimension);
    const sum = f => groups.reduce((n, g) => n + f(g.comparison), 0);
    for (const key of Object.keys(total.counts)) assert.equal(sum(g => g.counts[key]), total.counts[key], dimension + ' ' + key);
    for (const side of ['left', 'right']) {
      for (const key of ['numerator', 'denominator']) assert.equal(sum(g => g[side].overall[key]), total[side].overall[key]);
      for (const metric of ['selection', 'sql', 'endToEnd']) {
        for (const key of ['numerator', 'denominator']) {
          assert.equal(sum(g => g[side].formal[metric][key]), total[side].formal[metric][key], dimension + ' ' + metric);
        }
      }
      assert.equal(sum(g => g[side].correct), total[side].correct);
    }
    for (const metric of Object.keys(total.pairedCost)) {
      for (const key of ['count', 'left', 'right']) {
        assert.equal(sum(g => g.pairedCost[metric][key] ?? 0), total.pairedCost[metric][key] ?? 0);
      }
    }
    for (const { reasons, comparison, segments } of groups) {
      assert.equal([...reasons.values()].reduce((a, b) => a + b, 0), comparison.counts.unpaired);
      for (const [reason, count] of reasons) {
        assert.equal(segments.reduce((n, s) => n + s.rows.filter(row => inPairFilter(row, reason, scope.pair)).length +
          (s.gap === reason ? s.omitted : 0), 0), count);
      }
      if (!comparison.paired) assert.equal(comparison.net, null);
    }
  }
}

test('maintenance groups retain per-strategy coverage and failed scores independently of C', () => {
  const first = batch('first', [0, 1, 2, 3], { A: [1, 0, 0, 0], B: [1, 0, 0, 0], C: [1, 0, 1, null] });
  const second = batch('second', [4], { A: [1], C: [0] });
  const last = batch('last', [5], { A: [1], B: [0] });
  const c = first.entries[2].report.rows;
  c[3].state = 'infrastructure_failure';
  for (const item of [first, second]) {
    const label = id => ({ group: [2, 3].includes(id) ? 'holdout' : 'maintenance', percent: 70 });
    item.questionGroups = item.questionIds.map(label);
    for (const { report } of item.entries) for (const row of report.rows) row.maintenance = label(row.questionId);
  }
  const round = { total: 7, assigned: 6, batches: [first, second, last] };
  for (const basis of ['current', 'bird']) for (const pair of comparisonPairs) {
    const data = roundStrategies(round, basis, pair);
    checkPartition(data);
    const [maintenance, holdout, missing] = groupAnalysis(data, 'maintenance');
    assert.deepEqual([maintenance.label, holdout.label, missing.label], ['维护集', '留出集', '归属不可用']);
    assert.deepEqual(maintenance.segments.flatMap(s => s.rows.map(r => r.questionId)).sort(), [0, 1, 4]);
    assert.deepEqual(holdout.segments[0].rows.map(r => r.questionId).sort(), [2, 3]);
    assert.equal(missing.comparison.paired + missing.comparison.counts.unpaired, 2);
    if (pair.right !== 'C') continue;
    assert.equal(holdout.comparison.net, 1);
    assert.equal(holdout.comparison.counts.unpaired, 1);
    assert.deepEqual(holdout.comparison.right.formal, {
      selection: { numerator: 1, denominator: 2 }, sql: { numerator: 1, denominator: 1 }, endToEnd: { numerator: 1, denominator: 1 },
    });
    assert.equal(maintenance.comparison.pairedCost.input.count, basis === 'bird' && pair.left === 'A' ? 0 : 1);
    assert.equal(missing.comparison.left.overall.denominator, 1);
    assert.equal(missing.comparison.net, null);
  }
  const lost = verifiedRound(round, undefined, new Map([['firstC', 2]]), 1);
  const ab = roundStrategies(lost, 'current');
  assert.equal(ab.comparison.paired, 5);
  assert.deepEqual(groupAnalysis(ab, 'maintenance').map(g => [g.key, g.comparison.paired, g.comparison.counts.unpaired]),
    [['maintenance', 2, 1], ['holdout', 2, 0], ['missing', 1, 1]]);
});

test('maintenance groups distinguish empty cutoffs from an unavailable assignment, including C alone', () => {
  const b = batch('only', [4], { C: [1] });
  const groups = pair => groupAnalysis(analyze([batchSegment(b.parent, batchStrategies(b, 'current', pair))], 'current', pair), 'maintenance');
  assert.deepEqual(groups(comparisonPairs[1]).map(g => g.label), ['归属不可用']);
  for (const percent of [0, 100]) {
    const group = percent ? 'maintenance' : 'holdout';
    b.questionGroups = [{ group, percent }];
    b.entries[0].report.rows[0].maintenance = b.questionGroups[0];
    for (const pair of comparisonPairs) {
      const rows = groups(pair);
      const empty = rows.find(g => g.key !== group);
      assert.equal(empty.comparison.net, null);
      assert.deepEqual(empty.comparison.right.overall, { numerator: 0, denominator: 0 });
      assert.equal(empty.comparison.pairedCost.input.right, null);
      const assigned = rows.find(g => g.key === group);
      assert.equal(assigned.comparison.counts.unpaired, 1);
      assert.equal(assigned.comparison.right.overall.denominator, pair.right === 'C' ? 1 : 0);
    }
  }
});

test('A/B groups use the same complete split for matched, one-sided, frozen-only and unassigned questions', () => {
  const batches = [
    batch('both', [0, 1], { A: [1, 1], B: [1, 0] }), batch('a', [2], { A: [1] }),
    batch('b', [3], { B: [0] }), batch('frozen', [4, 5], {}),
  ];
  for (const b of batches) {
    const label = id => ({ group: id % 2 ? 'holdout' : 'maintenance', percent: 50 });
    b.questionGroups = b.questionIds.map(label);
    for (const { report } of b.entries) for (const row of report.rows) row.maintenance = label(row.questionId);
  }
  const scope = roundStrategies({ total: 7, assigned: 6, batches }, 'current');
  checkPartition(scope);
  const [m, h, missing] = groupAnalysis(scope, 'maintenance');
  assert.deepEqual([m.comparison.paired, h.comparison.paired, missing.comparison.counts.unpaired], [1, 1, 1]);
  assert.equal(m.comparison.left.formal.endToEnd.denominator, 2);
  assert.equal(h.comparison.left.formal.endToEnd.denominator, 1);
  assert.equal(h.comparison.right.formal.endToEnd.denominator, 2);
  assert.equal(m.comparison.right.cost.input.total, 10);
  assert.equal(h.comparison.right.cost.input.total, 20);
  assert.deepEqual(m.segments.at(-1).unreported.map(row => row.questionId), [4]);
  assert.deepEqual(h.segments.at(-1).unreported.map(row => row.questionId), [5]);
  assert.deepEqual([...missing.reasons], [['未分配', 1]]);
});

test('selected sides govern batch, round and evidence groups even when another strategy is complete', () => {
  const first = batch('first', [0, 1, 2], { A: [1, 1, 1], B: [0, 1, 0], C: [1, 0, 1] });
  const last = batch('last', [3], { A: [1], C: [1] });
  const round = { total: 5, assigned: 4, batches: [first, last] };
  assert.deepEqual(comparisonPairs.map(({ left, right }) => [left, right]), [['A', 'B'], ['A', 'C'], ['B', 'C']]);
  const pair = comparisonPairs[2];
  assert.equal(batchStrategies(first, 'current', pair).comparison.net, 1);
  const scope = roundStrategies(round, 'current', pair);
  assert.deepEqual(scope.comparison.counts, { both: 0, leftOnly: 1, rightOnly: 2, neither: 0, unpaired: 2 });
  assert.equal(scope.reasons.get('B 未创建执行'), 1);
  assert.deepEqual(scope.segments.map(s => [s.leftBatch?.executionId, s.rightBatch?.executionId]),
    [['firstB', 'firstC'], [undefined, 'lastC'], [undefined, undefined]]);
  assert.equal(scope.A.summary.endToEnd.numerator, 4);
  const groups = groupAnalysis(scope, 'evidence');
  assert.deepEqual(groups.map(g => [g.label, g.comparison.net, g.comparison.counts.unpaired]),
    [['有题目提示', 2, 0], ['无题目提示', -1, 1], ['无可读摘要', null, 1]]);
  assert.deepEqual(groups[0].segments[0].rows.map(r => r.questionId).sort(), [0, 2]);
  assert.equal(roundStrategies(round, 'current', comparisonPairs[1]).comparison.net, -1);
  assert.equal(roundStrategies(round, 'current').comparison.net, -2);
  checkPartition(scope);
});

test('a later source failure masks an in-flight round and a stale retained value until rechecked', () => {
  const round = { total: 3, assigned: 3, batches: [
    batch('early', [0, 1], { A: [1, 0], B: [1, 1] }), batch('last', [2], { A: [1], B: [1] }),
  ] };
  const losses = new Map([['earlyB', 2]]);
  const stats = (n, batches = []) => roundStrategies(verifiedRound(round, { batches }, losses, n), 'current');
  const rejected = stats(1);
  assert.equal(rejected.A.summary.graded, 3);
  assert.equal(rejected.B.summary.graded, 1);
  assert.equal(rejected.comparison.net, 0);
  losses.set('early', 3);
  for (const blocked of [stats(2), stats(3, [{ batchId: 'early', availability: 'unavailable' }])]) {
    assert.deepEqual(blocked.batches[0].questionIds, []);
    assert.deepEqual(blocked.batches[0].entries, []);
    assert.equal(blocked.frozen, 1);
    assert.equal(blocked.A.unavailable, 2);
    assert.equal(blocked.B.unavailable, 2);
    assert.equal(blocked.comparison.paired, 1);
  }
  assert.equal(stats(4).comparison.paired, 3);
  assert.equal(stats(4).comparison.net, 1);
});

test('all grouping dimensions reconcile 3+4+1 and preserve selected EX, evidence identity and zero usage', () => {
  const batches = [
    batch('first', [0, 1, 2], { B: [1, 1, 0], A: [1, 0, 0] }),
    batch('middle', [3, 4, 5, 6], { A: [1, 1, 1, 1] }),
    batch('last', [7], { A: [0], B: [0] }),
  ];
  const round = { total: 8, assigned: 8, resultId: 'one', batches };
  for (const basis of ['current', 'bird']) {
    const data = roundStrategies(round, basis);
    const { comparison: c } = data;
    assert.deepEqual(data.A.summary.endToEnd, { numerator: 5, denominator: 8 });
    assert.deepEqual(data.B.summary.endToEnd, { numerator: 2, denominator: 4 });
    assert.equal(c.paired, 4);
    assert.equal(100 * c.net / c.paired, basis === 'bird' ? 50 : 25);
    checkPartition(data);
    const byDb = groupAnalysis(data, 'target');
    const odd = byDb.find(g => g.label === 'db1');
    assert.deepEqual(odd.segments.map(s => [s.batchId, s.rows.map(r => r.questionId)]),
      [['first', [1]], ['middle', [3, 5]], ['last', [7]]]);
    assert.deepEqual(odd.segments.map(s => s.rightBatch?.executionId), ['firstB', undefined, 'lastB']);
    assert.deepEqual(odd.comparison.counts, { both: 0, leftOnly: 0, rightOnly: 1, neither: 1, unpaired: 2 });
    assert.equal(odd.reasons.get('B 未创建执行'), 2);
    const even = byDb.find(g => g.label === 'db0').comparison;
    const absent = { count: 0, left: null, right: null };
    assert.deepEqual(even.pairedCost.input, basis === 'bird' ? absent : { count: 1, left: 0, right: 10 });
    assert.deepEqual(even.pairedCost.output, absent);
    assert.deepEqual(even.pairedCost.durationMs, basis === 'bird' ? absent : { count: 1, left: 25, right: 0 });
    const currentSuccess = groupAnalysis(data, 'left').find(g => g.label === '正确');
    assert.equal(currentSuccess.comparison.counts.rightOnly, 0);
    assert.equal(groupAnalysis(data, 'right').find(g => g.label === '无覆盖').comparison.counts.unpaired, 4);
    for (const b of batches) checkPartition(analyze([batchSegment(b.parent, batchStrategies(b, basis))], basis));
  }
});

test('report gaps and unreadable sources stay separate from zero coverage, without joining across batches', () => {
  const snapshot = batch('old', [0], { A: [1], B: [1] });
  const lost = batchSegment({ ...snapshot.parent, availability: 'unavailable' }, batchStrategies(snapshot, 'current'));
  assert.deepEqual(lost.rows, []);
  assert.equal(lost.leftBatch, undefined);
  assert.equal(lost.rightBatch, undefined);
  assert.equal(lost.omitted, 1);
  const broken = batch('broken', [9], { A: [1], B: [1] });
  const bad = broken.entries[1];
  delete bad.report;
  bad.batch.availability = 'unavailable';
  const batches = [
    batch('only-A', [1], { A: [0] }), batch('only-B', [3], { B: [1] }), broken,
    { parent: { batchId: 'missing', availability: 'unavailable', planned: 2 }, questionIds: [], entries: [] },
    { parent: { batchId: 'preparing', planned: 1 }, questionIds: [], entries: [] },
    batch('empty', [0], {}),
  ];
  const data = roundStrategies({ total: 10, assigned: 7, batches }, 'current');
  checkPartition(data);
  assert.equal(data.comparison.net, null);
  assert.equal(data.comparison.counts.unpaired, 10);
  const byDb = groupAnalysis(data, 'target');
  const missing = byDb.find(g => g.label === '无可读摘要');
  assert.equal(missing.comparison.counts.unpaired, 7);
  assert.ok(missing.segments.every(segment => !segment.rows.length));
  assert.deepEqual(Object.fromEntries(missing.reasons), {
    '冻结题单不可用': 2, '尚未冻结': 1, 'A 未创建执行、B 未创建执行': 1, '未分配': 3,
  });
  const access = groupAnalysis(data, 'right');
  assert.equal(access.find(g => g.label === '来源不可核实').comparison.counts.unpaired, 3);
  assert.equal(access.find(g => g.label === '无覆盖').comparison.counts.unpaired, 6);
  assert.equal(access.find(g => g.label === '正确').comparison.counts.unpaired, 1);
  const alone = byDb.find(g => g.label === 'db1');
  assert.equal(alone.comparison.left.overall.denominator, 2);
  assert.equal(alone.comparison.right.overall.denominator, 1);
  assert.equal(alone.comparison.paired, 0);
  assert.equal(alone.segments[1].leftBatch, undefined);
  assert.equal(alone.segments[2].rightBatch, undefined);
});

test('a batch can regress while the round improves, and only comparable records change direction', () => {
  const first = batch('first', [0, 1, 2], { A: [1, 1, 0], B: [0, 1, 1] });
  const tail = batch('tail', [3, 4, 5, 6], { A: [0, 0, 1, 1], B: [1, 1, 0, 0] });
  first.entries[0].report.rows[2].unknownScorer = true;
  first.entries[0].report.rows[2].scorerVersion = undefined;
  tail.entries[0].report.rows[2].scorerVersion = 'other';
  tail.entries[0].report.rows[3].scorerVersion = 'other';
  const data = roundStrategies({ total: 7, assigned: 7, batches: [first, tail] }, 'current');
  checkPartition(data);
  assert.equal(data.batches[0].comparison.net, -1);
  assert.equal(data.comparison.net, 1);
  assert.equal(data.reasons.get('评分版本未知'), 1);
  assert.equal(data.reasons.get('评分版本不一致'), 2);
  const regressed = groupAnalysis(data, 'difficulty').find(g => g.label === 'moderate');
  assert.equal(regressed.comparison.counts.leftOnly, 1);
  assert.equal(regressed.segments[0].rows[0].questionId, 0);
  assert.equal(regressed.comparison.net, 0);
});
