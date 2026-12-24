// The pinned headless bundle supplies the runner, native executor and session persistence.
// Keep the operator's configuration outside this profile and exclude general-purpose tools.
const disabled = [
  'agent-instructions', 'session-title-llm', 'llm-deepseek', 'llm-deepseek-account', 'plan-mode', 'compaction-basic',
  'command-compact', 'goal-round-driver', 'working-directory', 'tool-working-directory', 'tool-bash', 'tool-pwsh',
  'tool-jobs', 'tool-fs', 'tool-fs-search',
  'tool-skill', 'tool-agent-team', 'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork', 'tool-workflow',
  'tool-todo', 'tool-goal', 'tool-web', 'web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http',
  'skill-filesystem', 'repeat-tool-reminder', 'otel', 'session-telemetry-otel',
];

export function profile({ provider, model, prompt, contextWindow, retryPolicy, descriptions, semantic }, port) {
  return [
    ...disabled.filter(id => !descriptions || !['tool-fs', 'working-directory'].includes(id)).map(id => ({ id, disabled: true })),
    ...(descriptions ? [{ id: 'tool-fs', config: { read: true, readImage: false, write: false, edit: false, applyPatch: false } }] : []),
    { id: 'system-prompt', config: { includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: prompt } },
    { id: 'agent-default-model', config: { provider, model } },
    { id: 'llm-pi-ai', disabled: true },
    { insert: [{ id: 'eval-dsh-relay', name: '/runtime/packages/semantic-eval/headless/dsh-relay.mjs',
      config: { provider, model, port, contextWindow, retryPolicy } }] },
    ...(semantic ? [{ insert: [{ id: 'eval-semantic', name: '/runtime/packages/semantic-eval/headless/semantic.ts',
      config: semantic }] }] : []),
    { insert: [{ id: 'eval-sqlite', name: '/runtime/packages/semantic-eval/headless/sqlite.ts', config: { descriptions, prompt } }] },
  ];
}
