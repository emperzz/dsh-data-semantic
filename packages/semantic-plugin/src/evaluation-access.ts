import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { SQLiteSourceError, type SQLiteSource } from 'dsh-semantic-core';
import { isSQLiteFile } from '../../semantic-core/src/sqlite/sources.ts';
import { isRecord } from '../../semantic-eval/src/bird.ts';
import { birdId } from '../../semantic-eval/src/run.ts';
import { parseManagedEvaluationConfig, readEvaluationConfig } from './evaluation-config.ts';
import { checkLocalPath, workspace } from './evaluation-environment.ts';

const readers = new Set([
  'get_knowledge', 'search_knowledge', 'get_knowledge_schema', 'resolve_knowledge_fields', 'match_metric',
  'get_knowledge_change', 'list_knowledge_history', 'list_pending_changes',
  'list_sqlite_databases', 'get_sqlite_schema', 'query_sqlite',
  'read', 'read_image', 'glob', 'grep', 'skill',
]);
const maintainers = new Set([...readers,
  'working_directory', 'ask_user_question', 'create_goal', 'get_goal', 'update_goal', 'review_semantic_build',
  'submit_asset_creation', 'submit_asset_import', 'submit_asset_update', 'withdraw_asset_update',
  'submit_domain_proposal', 'submit_field_proposal', 'submit_metric_proposal', 'submit_proposal_batch',
  'validate_knowledge_candidate',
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
  }

  // A fork can carry arbitrary parent events, including the archived SQL
  // transcript. Reject it before an Agent (and manual compaction) is usable.
  ctx.on('agent/created', async ({ agent }) => {
    if (!allowed(agent)) throw new Error('BIRD Dev 仅允许专用工作区中的独立语义会话。');
  });

  const safeInput = (messages: UserMessage[]) => messages.every(message =>
    message.content.every(block => block.type === 'text' && !/dsh-session:/iu.test(block.text)));
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    if (!allowed(agent) || !safeInput(messages)) return { kind: 'reject' };
    const decision = await next();
    return decision.kind === 'enter' && !safeInput(decision.messages) ? { kind: 'reject' } : decision;
  }, { prepend: true });
  ctx.tools.guard(({ agent, name }) =>
    agent && allowed(agent)?.has(name) ? undefined : 'BIRD Dev 不允许此工具或来源。');
}

// Probe only direct BIRD candidates, never a recursive scan on each query.
// Use the physical filename for the same case-sensitive match as discovery.
function maintenanceCandidates(root: string) {
  checkLocalPath(root);
  const candidates = new Set<string>();
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const file = join(root, dir.name, dir.name + '.sqlite');
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1) continue;
    const actual = realpathSync.native(file);
    const path = relative(root, actual);
    if (!relative(file, actual) && birdId(path.split(sep).join('/')) && isSQLiteFile(actual)) candidates.add(path);
  }
  return candidates;
}

// Both authorization and snapshot rechecks use the current registration.
export function birdSourceScope(home: string) {
  return (source: SQLiteSource) => {
    const denied = new SQLiteSourceError(422, '请核对 BIRD Dev 当前登记的 11 个候选库，再选择其根目录或其中一个候选库文件。');
    try {
      const raw = readEvaluationConfig(join(home, 'semantic-evaluation.json'));
      const { datasets } = parseManagedEvaluationConfig(raw, home);
      // Retained registrations support old batches, not maintenance grants.
      const selected = isRecord(raw.webSettings) && raw.webSettings.datasetId;
      const dataset = typeof selected === 'string' ? datasets.get(selected)
        : raw.webSettings === undefined && datasets.size === 1 ? datasets.values().next().value : undefined;
      if (!dataset) throw denied;
      const candidates = maintenanceCandidates(dataset.dbRoot);
      if (candidates.size !== 11) throw denied;
      const allowed = (file: string) => candidates.has(relative(dataset.dbRoot, file));
      if (source.kind === 'directory' ? relative(dataset.dbRoot, source.path) : !allowed(source.path)) throw denied;
      return allowed;
    } catch { throw denied; }
  };
}
