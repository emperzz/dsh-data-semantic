import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { SQLiteSourceError, type SQLiteSource } from 'dsh-semantic-core';
import { isSQLiteFile } from '../../semantic-core/src/sqlite/sources.ts';
import { documentRevision, maintenanceSourceAuthorized } from './maintenance-documents.ts';
import { managedDataset } from './evaluation-datasets.ts';
import { workspace } from './evaluation-environment.ts';

const readers = new Set([
  'get_knowledge', 'list_knowledge', 'search_knowledge', 'get_knowledge_schema', 'resolve_knowledge_fields', 'match_metric',
  'get_knowledge_change', 'list_knowledge_history', 'list_pending_changes',
  'list_sqlite_databases', 'get_sqlite_schema', 'query_sqlite',
  'read', 'read_image', 'glob', 'grep', 'skill',
]);
const proposals = [
  'submit_asset_creation', 'submit_asset_import', 'submit_asset_update',
  'submit_domain_proposal', 'submit_field_proposal', 'submit_metric_proposal', 'submit_proposal_batch',
  'validate_knowledge_candidate',
];
export const builderTools = new Set([...readers, ...proposals, 'structured_output']
  .filter(name => !['list_sqlite_databases', 'glob', 'grep'].includes(name)));
const maintainers = new Set([...readers, ...proposals,
  'working_directory', 'ask_user_question', 'create_goal', 'get_goal', 'update_goal', 'review_semantic_build',
  'maintain_semantic_batch', 'summarize_semantic_changes', 'withdraw_asset_update',
]);

export function restrictEvaluationAgents(ctx: Context, home: string) {
  const root = join(home, workspace);
  function allowed(agent: Agent) {
    const { cwd, isSeeded } = agent.session.header;
    if (isSeeded || !cwd || relative(root, cwd)) return;
    try {
      if (relative(root, realpathSync.native(cwd))) return;
    } catch { return; }
    const preset = ctx.get('agentPresets')?.composedPreset(agent.ctx);
    if (preset === 'semantic') return maintainers;
    if (preset === 'semantic-reviewer') return readers;
    if (preset === 'semantic-builder') return builderTools;
  }

  // A fork can carry arbitrary parent events, including the archived SQL
  // transcript. Reject it before an Agent (and manual compaction) is usable.
  ctx.on('agent/created', async ({ agent }) => {
    if (!allowed(agent)) throw new Error('评测环境仅允许专用工作区中的独立语义会话。');
  });

  const safeInput = (messages: UserMessage[]) => messages.every(message =>
    message.content.every(block => block.type === 'text' && !/dsh-session:/iu.test(block.text)));
  // DSH may allow an exact search spill to be read again within the same turn.
  // Pin that turn to its original grant, including across retries and in children.
  const grants = new WeakMap<Agent, { turn: number; revision?: string }>();
  const files = new Set(['read', 'read_image', 'glob', 'grep']);
  const stale = '评测维护资料授权已失效。请核对数据源并新开会话。';
  function authorized(agent: Agent) {
    const revision = grants.get(agent)?.revision;
    return revision !== undefined && revision === documentRevision(home);
  }
  ctx.on('agent/pre-step', async ({ agent, messages, turn }, next) => {
    if (!allowed(agent) || !safeInput(messages)) return { kind: 'reject' };
    if (grants.get(agent)?.turn !== turn) grants.set(agent, { turn, revision: documentRevision(home) });
    const decision = await next();
    return decision.kind === 'enter' && !safeInput(decision.messages) ? { kind: 'reject' } : decision;
  }, { prepend: true });
  ctx.tools.guard(({ agent, name }) => {
    if (!agent || !allowed(agent)?.has(name)) return '评测环境不允许此工具或来源。';
    if (files.has(name) && !authorized(agent)) return stale;
  });
  ctx.on('tools/post-execute', async ({ agent, name }, result, next) => {
    if (agent && files.has(name) && !result.isError && !authorized(agent))
      return { kind: 'block', feedback: [{ type: 'text', text: stale }] };
    return next();
  }, { prepend: true });
}

// Re-check the published inventory on every authorization, including direct IDs.
export function evaluationSourceScope(home: string) {
  return (source: SQLiteSource, operation: 'configure' | 'read') => {
    const denied = new SQLiteSourceError(422, '请先在正式工作台下载数据集，再选择受管候选库。');
    try {
      const dataset = managedDataset(home);
      if (!dataset) throw denied;
      // Configuration validates a proposed source. Reads also require a committed grant,
      // including after an interruption between the two file publications.
      if (operation !== 'configure' && !maintenanceSourceAuthorized(home, dataset, source)) throw denied;
      const paths = new Set(dataset.databases.map(name => join(name, name + '.sqlite')));
      for (const path of paths) if (!isSQLiteFile(join(dataset.dbRoot, path))) throw denied;
      const allowed = (file: string) => paths.has(relative(dataset.dbRoot, file));
      if (source.kind === 'directory' ? relative(dataset.dbRoot, source.path) : !allowed(source.path)) throw denied;
      return allowed;
    } catch { throw denied; }
  };
}
