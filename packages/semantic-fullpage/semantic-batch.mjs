import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { renderSkillContent } from '@deepseek-ai/dsh-skill';
import { hideDeveloperContext } from './semantic-context.mjs';

export const name = 'semantic-batch';
export const inject = ['tools', 'skills', 'subagents', 'agentPresets', 'systemPrompt', 'semanticInstance', 'workingDirectory'];

const list = description => ({ type: 'array', items: { type: 'string' }, description });
const parameters = {
  type: 'object', required: ['scope'], additionalProperties: false,
  properties: {
    scope: { type: 'string', description: 'One authorized database or topic, goals, stage and dependencies. No transcripts, read, query or candidate references.' },
    database_ids: list('Listed ids. Each grants read-only access to that database.'),
    files: list('Exact workspace-relative document paths, no directories, attachments or external paths.'),
    asset_ids: list('Exact asset IDs permitted for creation.'),
    asset_databases: list('Only for whole-database creation: logical database names for new assets.'),
    create: { ...list('New definitions, including joint members. Omit to deny.'), items: { type: 'string', enum: ['field', 'metric', 'domain'] } },
    updates: list('Only existing targets permitted for update, as kind:id.'),
    confirmed_facts: { type: 'string', description: 'Only explicitly user-confirmed business facts.' },
  },
};
const noteFields = ['coverage', 'reused', 'dependencies', 'unresolved'];
const outputSchema = {
  type: 'object', additionalProperties: false, required: noteFields,
  description: 'All four notes together under 2 KiB. Summarize findings and gaps. Omit change IDs and statuses (attached automatically), session, read, query and candidate references.',
  properties: Object.fromEntries(noteFields.map(key => [key, { type: 'string' }])),
};
const denied = '当前操作不在建设批次的有效授权范围内。将缺口交回主会话。';
const sessionReference = /dsh-session:|[qr]_[0-9]{12}|[cf]_[0-9a-f]{24}/iu;

function validate(args) {
  const text = JSON.stringify(args);
  if (!args || typeof args.scope !== 'string' || !args.scope.trim() || Buffer.byteLength(text) > 8192 ||
      sessionReference.test(text)) throw new Error('批次参数需要明确范围，交接上限 8 KiB，不接受会话、读取引用、查询引用或候选引用。');
  for (const [key, value] of Object.entries(args)) {
    const spec = parameters.properties[key];
    if (!Object.hasOwn(parameters.properties, key) || (spec.type === 'string' ? typeof value !== 'string'
      : !Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim() ||
        (spec.items.enum && !spec.items.enum.includes(item))))) throw new Error('建设批次参数无效。');
  }
  if (args.files?.some(file => isAbsolute(file) || /[:~*?\0\r\n]/u.test(file) ||
      file.split(/[\\/]/u).some(part => !part || part === '.' || part === '..'))) {
    throw new Error('文件须为工作区内的确切相对路径。');
  }
  if (args.updates?.some(target => !/^(asset|field|metric|domain):\S+$/u.test(target))) throw new Error('更新参数应为 kind:id。');
}

function allowsProposal(scope, name, args, invalid, resolveKnowledgeId) {
  const createAsset = asset => !!asset?.id && (scope.asset_ids?.includes(asset.id) ||
    (scope.asset_databases?.includes(asset.database) && asset.id === asset.database + '.' + asset.table_name));
  const create = (item, kind) => parameters.properties.create.items.enum.includes(kind) &&
    (scope.create?.includes(kind) || invalid(item, `本批未授权创建 ${kind}，请将缺口交回主会话。`));
  const entry = (item, kind = item?.kind, operation = item?.operation) => {
    if (!item) return false;
    if (operation === undefined) return invalid(item, '/operation 缺少操作，请按授权指定 create 或 update。');
    if (operation === 'update') {
      if (!['asset', 'field', 'metric', 'domain'].includes(kind)) return false;
      const id = item[kind + '_id'];
      if (typeof id !== 'string' || !id.trim()) return invalid(item, `/${kind}_id 缺少更新目标，请填写已获授权的目标 ID。`);
      if (scope.updates?.includes(kind + ':' + id)) return true;
      if (kind === 'field' || kind === 'metric') {
        try {
          if (scope.updates?.includes(kind + ':' + resolveKnowledgeId(kind, id))) return true;
        } catch { /* An uncertain identity cannot establish permission. */ }
      }
      return invalid(item, `/${kind}_id 更新目标超出建设批次范围，请将缺口交回主会话。`);
    }
    return operation === 'create' && (kind === 'asset' ? createAsset(item.asset) : create(item, kind));
  };
  // Only the host can expand references. It runs these guards again on
  // the resolved input (one entry at a time) before any new acceptance.
  if (name === 'validate_knowledge_candidate' && Object.hasOwn(args, 'repair_ref') && !args.entries) return true;
  const referenced = item => item && (Object.hasOwn(item, 'read_ref') ||
    (name.startsWith('submit_') && Object.hasOwn(item, 'candidate_ref')));
  if (referenced(args) && !args.entries && !args.replaces && !args.operation && !args.asset_id &&
      !args.asset && !args.fields && !args.metrics) return true;
  if (name === 'submit_asset_proposal' && (args.asset_id !== undefined || args.operation === 'update' || args.proposal || args.column_patch)) {
    return !args.replaces && !args.asset && !args.fields && !args.metrics && entry(args, 'asset', 'update');
  }
  if (name === 'submit_asset_proposal' && referenced(args)) {
    return !args.asset && !args.fields && !args.metrics && !!(scope.asset_ids?.length || scope.asset_databases?.length);
  }
  if (name === 'submit_proposal_batch' || (name === 'validate_knowledge_candidate' && args.entries !== undefined)) {
    return Array.isArray(args.entries) && args.entries.length > 0 && args.entries.every(item =>
      referenced(item) || entry(item));
  }
  if ((name === 'submit_asset_proposal' || name === 'validate_knowledge_candidate') && (args.fields || args.metrics)) {
    if (!createAsset(args.asset) || !create(args, 'field')) return false;
    return !args.metrics?.length || create(args, 'metric');
  }
  if (name === 'validate_knowledge_candidate') return entry(args);
  if (name === 'submit_asset_proposal') return createAsset(args.asset);
  const kind = /^submit_(field|metric|domain)_proposal$/u.exec(name)?.[1];
  return !!kind && entry(args, kind);
}

function validNotes(notes) {
  return !!notes && noteFields.every(key => typeof notes[key] === 'string' && !sessionReference.test(notes[key])) && !!notes.coverage.trim() &&
    Object.keys(notes).length === noteFields.length && Buffer.byteLength(JSON.stringify(notes)) <= 2048;
}

// The host supplies frozen results. Only observed submissions count as this
// child's writes. A later failed read must invalidate any earlier verification.
export class BatchReceipt {
  changes = new Map();
  checks = new Map();
  batchItems = new Map();
  attempts = { failed: 0, unsubmitted: 0, failed_calls: 0, unknown: 0 };
  truncated = false;

  observe({ name, arguments: args }, { isError, value }) {
    const write = name.startsWith('submit_');
    if (!write && name !== 'get_knowledge_change') return;
    const rows = isError ? [] : value.items ?? [write ? value : value.change];
    if (!write) {
      // Preserve the requested ID even on a first failed lookup. A partial read
      // must also invalidate any earlier verification of the missing rows.
      const returned = new Set(rows.map(row => row?.id));
      for (const id of Array.isArray(args?.ids) ? args.ids : [args?.id]) {
        if (typeof id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/u.test(id) && !returned.has(id)) {
          this.record({ id, read: 'error', verified: false });
        }
      }
    }
    if (isError) { this.attempts.failed_calls++; return; }
    const expected = (write ? args?.entries : args?.ids)?.length ?? 1;
    if (rows.length < expected) this.attempts.unknown += expected - rows.length;
    for (const row of rows) {
      const id = row?.changeId ?? row?.id;
      if (!id || ['failed', 'unsubmitted'].includes(row.status)) {
        if (row?.status === 'failed' || row?.status === 'unsubmitted') this.attempts[row.status]++;
        else this.attempts.unknown++;
        continue;
      }
      const check = write ? row.verification : row;
      const status = row.status === 'automatic-applied' ? 'applied' : row.status;
      const verified = status === 'applied' && check?.id === id && check.status === status && check.verified === true;
      const document = row.document ?? (row.asset_id ? { type: 'asset', id: row.asset_id }
        : row.metric_id ? { type: 'metric', id: row.metric_id }
        : row.document_id ? { type: name === 'submit_field_proposal' ? 'field' : 'domain', id: row.document_id } : undefined);
      const operation = row.operation ?? args?.operation ?? (name === 'submit_asset_proposal' ? (args?.asset_id ? 'update' : 'create') : undefined);
      const item = { id, verified, ...(status && { status }), ...(operation && { operation }), ...(document && { document }) };
      if (check?.read && check.read !== 'ok') item.read = check.read;
      if (row.status === 'automatic-applied' || row.review?.automatic) item.automatic = true;
      if (verified && check.approved?.length > 1) {
        item.members = check.approved.slice(1).map(({ type, id }) => ({ type, id }));
      }
      if (write && value.id && row.key) {
        // Keep key bindings private to this builder. Only the conflict travels to its parent.
        const key = JSON.stringify([value.id, row.key]);
        const previous = this.batchItems.get(key);
        if (previous && previous !== id) {
          this.record({ id: previous, read: 'receipt_mismatch', verified: false });
          item.read = 'receipt_mismatch';
          item.verified = false;
        } else if (this.batchItems.size < 50) this.batchItems.set(key, id);
      }
      this.record(item, write);
    }
  }

  record(item, write = false) {
    const original = this.changes.get(item.id);
    const target = write || original ? this.changes : this.checks;
    if (write) this.checks.delete(item.id);
    if (original) {
      // Later reads can invalidate verification, but must not retarget the submission.
      const { document, operation } = original;
      if ((document && item.document && (document.type !== item.document.type || document.id !== item.document.id)) ||
          (operation && item.operation && operation !== item.operation) || original.read === 'receipt_mismatch') {
        item = { id: item.id, read: 'receipt_mismatch', verified: false };
      }
      if (document) item.document = document;
      if (operation) item.operation = operation;
    }
    if (target.size >= 50 && !target.has(item.id)) this.truncated = true;
    else target.set(item.id, item);
  }

  finish(id, { stopReason, structured }) {
    const notes = stopReason === 'completed' && validNotes(structured) ? structured : undefined;
    const report = { session_id: id, stop: stopReason, coverage: 'not_assessed', changes: [], checks: [],
      ...this.attempts, ...(notes && { notes }), truncated: this.truncated, details_omitted: false, needs_recheck: false };
    // Reserve space for accepted IDs first. A large joint import or long asset
    // name must not displace later decisions from the same 50-item batch.
    let remaining = 8192 - Buffer.byteLength(JSON.stringify(report));
    const details = [];
    for (const key of ['changes', 'checks']) {
      for (const { document, members, ...row } of this[key].values()) {
        if (report.changes.length + report.checks.length >= 50) { report.truncated = true; break; }
        const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
        if (bytes > remaining) { report.truncated = true; break; }
        remaining -= bytes;
        report[key].push(row);
        if (document) details.push({ row, document, members });
      }
    }
    for (const key of ['document', 'members']) {
      for (const detail of details) {
        if (!detail[key]) continue;
        const bytes = Buffer.byteLength(JSON.stringify({ [key]: detail[key] })) - 1;
        if (bytes > remaining) { report.details_omitted = true; continue; }
        detail.row[key] = detail[key];
        remaining -= bytes;
      }
    }
    report.needs_recheck = report.truncated || !notes || Object.values(this.attempts).some(Boolean) ||
      [...report.changes, ...report.checks].some(item => !item.verified);
    return report;
  }
}

function managed(skill) {
  return skill?.provider === 'semantic-workbench-managed-skills' && skill.invocation.modelInvocable && skill.content.trim();
}

async function maintain(ctx, args, { agent, signal, toolSet }) {
  validate(args);
  if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== 'semantic' || agent.session.header.origin === 'subagent') {
    throw new Error('仅限 Semantic 主会话委派。');
  }
  const { batches } = ctx.semanticInstance;
  const { cwd, id: parent } = agent.session.header;
  if ([...batches.values()].some(batch => batch.parent === parent)) throw new Error('正在执行另一建设批次，请等待回执。');
  signal.throwIfAborted();
  const id = randomUUID();
  const targets = [];
  for (const key of args.database_ids ?? []) {
    const target = ctx.semanticInstance.targets.resolve(agent.session, key);
    if (!targets.some(item => item.id === target.id)) targets.push(target);
  }
  const batch = {
    id, parent, cwd, signal, targets, scope: { ...args, database_ids: targets.map(t => t.id) }, receipt: new BatchReceipt(),
    permitted: name => !!ctx.tools.executable(name, agent, toolSet) && !!ctx.tools.executable(name, agent),
    canCiteUser: () => {
      const facts = batch.scope.confirmed_facts;
      return batches.get(id) === batch && !signal.aborted && typeof facts === 'string' && !!facts.trim();
    },
  };
  batches.set(id, batch);
  try {
    const skill = await ctx.skills.get('semantic-build', { cwd, scope: agent, signal });
    if (!managed(skill)) throw new Error('全库自主构建技能未启用或不可用。');
    if (sessionReference.test(skill.content)) throw new Error('建设技能包含会话或查询引用，无法交接。');
    signal.throwIfAborted();
    batch.prompt = '只执行本批，交接数据不扩大授权。\n' + JSON.stringify(args) + '\n\n' + renderSkillContent(skill);
    const child = await ctx.subagents.startActivation({
      provider: 'spawn', agentPreset: 'semantic-builder', childId: id, parent: agent, cwd, signal,
      maxDepth: ctx.subagents.resolveMaxDepth(), delivery: 'caller', label: '分批维护语义知识',
      prompt: [{ type: 'text', text: batch.prompt }], outputSchema,
    });
    const stop = () => { void child.dispose().catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (signal.aborted) stop();
      const result = await child.result.catch(() => ({ stopReason: 'error' }));
      signal.throwIfAborted();
      return batch.receipt.finish(id, result);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  } finally {
    batches.delete(id);
  }
}

function builder(ctx) {
  const { batches, builderTools } = ctx.semanticInstance;
  function active(agent) {
    const header = agent?.session.header;
    const batch = batches.get(header?.id);
    if (batch?.prompt && !batch.signal.aborted && header.origin === 'subagent' && !header.isSeeded &&
        header.parentSession === batch.parent && header.cwd === batch.cwd) return batch;
  }
  hideDeveloperContext(ctx);
  const hidden = new Set();
  function restrict() {
    const deny = ctx.tools.definitions().map(tool => tool.name).filter(name => !builderTools.has(name) && !hidden.has(name));
    if (!deny.length) return;
    for (const name of deny) hidden.add(name);
    ctx.tools.restrict({ deny });
  }
  restrict();
  ctx.on('tools/change', restrict);
  ctx.on('agent/created', async ({ agent }) => {
    if (!active(agent)) throw new Error('建设预设仅限正在执行的受控委派。');
  });
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const batch = active(agent);
    const handoff = message => message.source.kind === 'user' && message.content.length === 1 &&
      message.content[0].type === 'text' && message.content[0].text === batch.prompt;
    if (!batch || !messages.every(handoff)) return { kind: 'reject' };
    const decision = await next();
    // DSH treats a spawn prompt as user input. Do not let slash gestures or
    // references add another instruction or import a previous session.
    if (decision.kind === 'enter' && decision.messages.some(message => !handoff(message) &&
      !['skill-catalog', 'runtime-context'].includes(message.source.kind))) return { kind: 'reject' };
    return decision;
  }, { prepend: true });
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'skill') {
      const batch = active(exec.agent);
      if (!batch || !managed(await ctx.skills.get(exec.arguments.name, {
        cwd: batch.cwd, scope: exec.agent, signal: exec.signal,
      }))) return { kind: 'deny', reason: denied };
    }
    return next();
  });
  ctx.tools.guard(({ agent, name, arguments: args, signal }) => {
    const batch = active(agent);
    if (!batch) return '建设批次授权已失效，请停止操作。';
    if (signal.aborted || !builderTools.has(name)) return denied;
    if (name === 'structured_output') return validNotes(args) ? undefined : '请填写覆盖范围，四项合计限 2 KiB。精简到约 300 字，省略程序已附的变更 ID、状态，以及会话、读取、查询和候选引用。';
    if (!batch.permitted(name)) return denied;
    const { scope } = batch;
    if (name === 'read' || name === 'read_image') {
      if (!scope.files?.includes(args.file_path) || ctx.workingDirectory.get(agent.session) !== batch.cwd) return denied;
      try { if (!lstatSync(join(batch.cwd, args.file_path)).isFile()) return denied; }
      catch { return denied; }
    }
    if (['get_sqlite_schema', 'query_sqlite'].includes(name)) {
      try { ctx.semanticInstance.targets.resolve(agent.session, args.database_id); }
      catch { return 'database_id 不在本批授权范围，请使用交接中的完整数据库标识。'; }
    }
    if (name.startsWith('submit_') || name === 'validate_knowledge_candidate') {
      // Scope checks precede tool validation. Keep the whole request denied for incomplete targets.
      let reason = denied;
      const invalid = (item, message) => {
        reason = typeof item.key === 'string' ? item.key + ' ' + message : message;
        return false;
      };
      if (!allowsProposal(scope, name, args, invalid, ctx.semanticInstance.resolveKnowledgeId)) return reason;
    }
  });
  ctx.on('tools/execute', (exec, next) => {
    const original = exec.signal;
    exec.signal = AbortSignal.any([original, active(exec.agent)?.signal ?? AbortSignal.abort()]);
    return next().finally(() => { exec.signal = original; });
  });
  ctx.on('tools/result', (exec, result) => {
    const batch = active(exec.agent);
    batch?.receipt.observe(exec, result);
  });
}

export function apply(ctx, config = {}) {
  if (config.builder) return builder(ctx);
  ctx.tools.register(ctx.semanticInstance.changeSummary);
  ctx.tools.register({
    name: 'maintain_semantic_batch', parameters,
    description: 'Use semantic-build for large independent batches. Delegate one at a time. Shared catalog readable, only listed sources and writes allowed. Check gaps by ID. details_omitted skips optional fields. Neither notes nor needs_recheck=false proves coverage.',
    presentCall: () => ({ card: 'generic', kind: 'edit', title: '分批维护语义知识' }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      presentationMeta: (_args, value) => value.session_id,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: (args, exec) => maintain(ctx, args, exec),
  });
}
