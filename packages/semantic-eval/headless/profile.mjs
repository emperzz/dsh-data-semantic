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

export function profile({ protocol, model, prompt }, port) {
  return [
    ...disabled.map((id) => ({ id, disabled: true })),
    { id: 'system-prompt', config: { includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: prompt } },
    { id: 'agent-default-model', config: { provider: 'bird-model', model } },
    { id: 'llm-pi-ai', config: { providers: { 'bird-model': {
      api: protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions',
      apiKeyEnv: 'BIRD_RELAY_KEY', baseURL: `http://127.0.0.1:${port}/model`,
      models: [{ id: model, contextWindow: 65536, maxTokens: 8192 }],
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    } } } },
    { insert: [{ id: 'bird-sqlite', name: '/runtime/packages/semantic-eval/headless/sqlite.ts' }] },
  ];
}
