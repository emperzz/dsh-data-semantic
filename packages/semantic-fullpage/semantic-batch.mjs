import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { renderSkillContent } from '@deepseek-ai/dsh-skill';
import { hideDeveloperContext } from './semantic-context.mjs';

export const name = 'semantic-batch';
export const inject = ['tools', 'skills', 'agents', 'subagents', 'agentPresets', 'systemPrompt', 'semanticInstance', 'workingDirectory'];

const list = description => ({ type: 'array', items: { type: 'string' }, description });
const parameters = {
  type: 'object', required: ['prompt'], additionalProperties: false,
  properties: {
    prompt: { type: 'string', description: '简述目标、依赖和交付阶段。用户确认只填 confirmed_facts。不传历史、步骤或预判。' },
    name: { type: 'string', description: 'Optional short agent name.' },
    agent_preset: { type: 'string', enum: ['semantic-builder', 'semantic-reviewer'] },
    sources: { type: 'string', description: 'Reviewer only. Authorized sources.' },
    database_ids: list('Listed ids. Each grants read-only access to that database.'),
    files: list('Exact workspace-relative document paths, no directories, attachments or external paths.'),
    asset_ids: list('Exact asset IDs permitted for creation.'),
    asset_databases: list('Only for whole-database creation: logical database names for new assets.'),
    create: { ...list('New definitions, including joint members. Omit to deny.'), items: { type: 'string', enum: ['field', 'metric', 'domain'] } },
    updates: list('Only existing targets permitted for update, as kind:id.'),
    confirmed_facts: { type: 'string', description: '用户已确认的业务事实和适用范围原文。涉及用户依据必须填，未确认则省略。' },
  },
};
const denied = '当前操作不在建设批次的有效授权范围内。将缺口交回主会话。';
const sessionReference = /dsh-session:|[qr]_[0-9]{12}|[cf]_[0-9a-f]{24}/iu;

function validate(args) {
  const text = JSON.stringify(args);
  if (!args || typeof args.prompt !== 'string' || !args.prompt.trim() || Buffer.byteLength(text) > 8192 ||
      sessionReference.test(text)) throw new Error('批次参数需要明确范围，交接上限 8 KiB，不接受会话、读取引用、查询引用或候选引用。');
  for (const [key, value] of Object.entries(args)) {
    const spec = parameters.properties[key];
    if (!Object.hasOwn(parameters.properties, key) || (spec.type === 'string' ? typeof value !== 'string' || (spec.enum && !spec.enum.includes(value))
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

function managed(skill) {
  return skill?.provider === 'semantic-workbench-managed-skills' && skill.invocation.modelInvocable && skill.content.trim();
}

const builderRole = 'semantic-builder';
const reviewerRole = 'semantic-reviewer';

function parent(ctx, agent) {
  if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== 'semantic' || agent.session.header.origin === 'subagent') {
    throw new Error('仅限 Semantic 主会话委派。');
  }
  return agent.session.header;
}

async function instructions(ctx, role, { agent, signal }) {
  const name = role === builderRole ? 'semantic-build' : 'semantic-review';
  const skill = await ctx.skills.get(name, { cwd: agent.session.header.cwd, scope: agent, signal });
  if (!managed(skill) || sessionReference.test(skill.content)) throw new Error(name + ' 未启用或不可用。');
  // Custom instructions belong to the instance. Only the bundled build guide
  // separates the parent's scheduling rules from the execution method.
  const content = role === builderRole ? ctx.semanticInstance.executionGuide(skill.content) : skill.content;
  return renderSkillContent({ ...skill, content });
}

function activate(ctx, exec, grant) {
  const { agent, toolSet, signal } = exec;
  const { id: owner, cwd } = parent(ctx, agent);
  const { batches } = ctx.semanticInstance;
  const { id, role, scope } = grant;
  signal.throwIfAborted();
  if (role === builderRole && [...batches.values()].some(b => b.parent === owner && b.role === builderRole)) {
    throw new Error('正在执行另一建设任务，请等待完成或向原助手补充指令。');
  }
  // The calling step releases its toolSet as soon as spawn returns.
  const allowed = new Set([...ctx.semanticInstance.builderTools].filter(name => ctx.tools.executable(name, agent, toolSet)));
  const batch = {
    ...grant, parent: owner, cwd,
    permitted: name => allowed.has(name) && !!ctx.tools.executable(name, agent),
    canCiteUser: () => batches.get(id) === batch && !batch.cancelled && !!scope.confirmed_facts?.trim(),
  };
  batches.set(id, batch);
  return batch;
}

async function spawn(ctx, args, exec) {
  const { agent, signal } = exec;
  const { cwd } = parent(ctx, agent);
  validate(args);
  const { name, agent_preset: role = builderRole, ...scope } = args;
  if (role === builderRole && scope.sources !== undefined) throw new Error('建设仅支持 database_ids 和 files 指定来源。');
  if (role === reviewerRole && Object.keys(scope).some(k => !['prompt', 'sources', 'confirmed_facts'].includes(k))) {
    throw new Error('独立复核仅接受 prompt、sources 和 confirmed_facts。');
  }
  const instance = ctx.semanticInstance;
  const targets = [];
  for (const key of scope.database_ids ?? []) {
    const target = instance.targets.resolve(agent.session, key);
    if (!targets.some(item => item.id === target.id)) targets.push(target);
  }
  if (targets.length) scope.database_ids = targets.map(t => t.id);
  const guide = await instructions(ctx, role, exec);
  const revision = instance.sourceRevision();
  if (!revision) throw new Error('维护资料授权失效。');
  const id = randomUUID();
  const { prompt, sources, ...permissions } = scope;
  const grant = { id, role, scope: permissions, targets, revision, guideHash: digest(guide) };
  const batch = activate(ctx, exec, grant);
  batch.prompt = JSON.stringify({ prompt, sources, ...permissions, database_ids: args.database_ids }) + '\n\n' + guide;
  try {
    const child = await ctx.subagents.startActivation({
      provider: 'spawn', agentPreset: role, childId: id, parent: agent, cwd, signal, name,
      maxDepth: ctx.subagents.resolveMaxDepth(), delivery: 'parent',
      label: role === builderRole ? '建设语义知识' : '独立复核语义知识',
      prompt: [{ type: 'text', text: batch.prompt }],
    });
    return { name: child.name, grant };
  } catch (error) {
    instance.batches.delete(id);
    throw error;
  }
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

// The control plugin performs message delivery, steering and cold resume.
// Scope follows the original, host-authored tool result, never message text.
async function send(ctx, exec, next) {
  const { agent, arguments: args, signal } = exec;
  parent(ctx, agent);
  if (!args.message?.trim() || sessionReference.test(args.message) || Buffer.byteLength(args.message) > 8192) {
    throw new Error('补充任务须为简短文本，不可传入会话或证据引用。');
  }
  const id = await ctx.subagents.resolveName(agent, args.agent, signal);
  const instance = ctx.semanticInstance;
  const grant = await instance.delegatedTask(exec, id);
  if (!grant || grant.revision !== instance.sourceRevision() ||
      grant.targets.some(t => instance.currentSnapshot(t.id) !== t.snapshot) ||
      grant.guideHash !== digest(await instructions(ctx, grant.role, exec))) {
    throw new Error('原委派、技能或来源已失效，请核实授权后新建助手。');
  }
  const active = instance.batches.get(id);
  const batch = active ?? activate(ctx, exec, grant);
  let delivered = false;
  try {
    const result = await next();
    delivered = !result.isError;
    return result;
  } finally {
    if (!delivered && !active && instance.batches.get(id) === batch) instance.batches.delete(id);
  }
}

export function guardHandoff(ctx, role) {
  function active(agent) {
    const header = agent?.session.header;
    const batch = ctx.root.get('semanticInstance')?.batches.get(header?.id);
    if (batch?.role === role && !batch.cancelled && header.origin === 'subagent' && !header.isSeeded &&
        header.parentSession === batch.parent && header.cwd === batch.cwd) return batch;
  }
  const standalone = agent => role === reviewerRole && agent.session.header.origin !== 'subagent';
  ctx.on('agent/created', async ({ agent }) => {
    if (!standalone(agent) && !active(agent)) throw new Error('子助手仅限正在执行的受控委派。');
  });
  ctx.on('agent/pre-step', async ({ agent, messages, signal, step }, next) => {
    if (standalone(agent)) return next();
    // Native interrupts park queued steering. A cancelled grant must leave
    // no unconsumed instructions that could run on the next authorization.
    if (step === 1) {
      signal.addEventListener('abort', () => agent.cancel({ kind: 'parent' }), { once: true });
    }
    const batch = active(agent);
    if (!batch) return { kind: 'reject' };
    const handoff = ({ source, content }) => source.kind === 'agent-message'
      ? source.senderSessionId === batch.parent
      : source.kind === 'user' && !source.rpcId && !!batch.prompt && content[0]?.text === batch.prompt &&
        content.length === 2 && content[1].type === 'text';
    if (!messages.every(handoff)) return { kind: 'reject' };
    const decision = await next();
    if (decision.kind === 'enter') {
      if (decision.messages.some(m => !handoff(m) && !['skill-catalog', 'runtime-context'].includes(m.source.kind))) {
        return { kind: 'reject' };
      }
      delete batch.prompt;
    }
    return decision;
  }, { prepend: true });
  return active;
}

function builder(ctx) {
  const { builderTools } = ctx.semanticInstance;
  const active = guardHandoff(ctx, builderRole);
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
    if (!batch.permitted(name)) return denied;
    const { scope } = batch;
    if (name === 'read' || name === 'read_image') {
      if (!scope.files?.includes(args.file_path) || ctx.workingDirectory.get(agent.session) !== batch.cwd) return denied;
      try { if (!lstatSync(join(batch.cwd, args.file_path)).isFile()) return denied; }
      catch { return denied; }
    }
    if (['get_sqlite_schema', 'query_sqlite'].includes(name)) {
      if (!batch.targets.length) return '未获数据库授权。请停止查库，交回主会话核实。';
      try { ctx.semanticInstance.targets.resolve(agent.session, args.database_id); }
      catch { return 'database_id 不在本批授权范围。仅可使用首次交接的完整数据库标识，新增来源请交回主会话。'; }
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
}

export function apply(ctx, config = {}) {
  if (config.builder) return builder(ctx);
  const { batches } = ctx.semanticInstance;
  // The optional DeepSeek extension uploads raw inbox events from before
  // pre-step filtering. Keep the Semantic parent's native log local.
  ctx.inject(['sessionLogDeepSeek'], scope => {
    scope.sessionLogDeepSeek.registerExclusion(({ sessionId }) => {
      const agent = ctx.agents.get(sessionId);
      return !!agent && ctx.agentPresets.composedPreset(agent.ctx) === 'semantic';
    });
  });
  ctx.on('agent/pre-step', async ({ agent, signal, step }, next) => {
    if (step === 1) {
      signal.addEventListener('abort', () => {
        for (const batch of batches.values()) if (batch.parent === agent.id) {
          batch.cancelled = true;
          ctx.agents.get(batch.id)?.cancel({ kind: 'parent' });
        }
      }, { once: true });
    }
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    return { ...decision, messages: decision.messages.map(message => {
      const { source, content } = message;
      if (source.kind !== 'subagent-settled') return message;
      const text = content.map(b => b.text).join('\n');
      if (source.stopReason === 'completed' && !sessionReference.test(text) && Buffer.byteLength(text) <= 8192) return message;
      return { ...message, content: [{ type: 'text', text: source.summary + ' 未采信异常、超限或含引用的报告，请核实变更和缺口。' }] };
    }) };
  });
  ctx.on('subagent/end', ({ id, parentSessionId }) => {
    if (batches.get(id)?.parent === parentSessionId) batches.delete(id);
  });
  ctx.on('tools/execute', (exec, next) => exec.name === 'send_message' ? send(ctx, exec, next) : next());
  ctx.tools.register(ctx.semanticInstance.changeSummary);
  ctx.tools.register({
    name: 'subagent', parameters,
    description: 'Start an independent semantic-builder (default, one at a time) or read-only semantic-reviewer. Returns its name. Wait for automatic completion. Use send_message to steer or resume within unchanged grants.',
    output: {
      schema: { type: 'object', additionalProperties: true },
      presentationMeta: (_args, value) => value.grant,
      render: (_args, value) => [{ type: 'text', text: 'started subagent ' + value.name }],
    },
    execute: (args, exec) => spawn(ctx, args, exec),
  });
}
