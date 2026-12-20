import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { KnowledgeStore } from 'dsh-semantic-core';
import { catalogDirectories } from '../../semantic-core/src/catalog/scan.ts';
import { knowledgeDiscoveryTools } from '../../semantic-plugin/src/knowledge-discovery-tools.ts';
import type { DescriptionBinding } from './descriptions.ts';
import { loadSemantic, semanticTools } from './semantic-material.ts';

export const name = 'bird-semantic';
export const inject = ['tools'];

// Only the frozen JSON file crosses the mount boundary. The store's working copy
// lives in this question's private tmpfs, with no change records or write tools.
export function apply(ctx: Context, binding: DescriptionBinding) {
  const root = '/state/semantic';
  const store = new KnowledgeStore(root);
  for (const { kind, fileName, document } of loadSemantic(binding)) {
    if (!['asset', 'field', 'metric', 'domain'].includes(kind) || basename(fileName) !== fileName ||
        !/^[^.].*\.ya?ml$/iu.test(fileName)) throw new Error('invalid_semantic_entry');
    writeFileSync(join(root, catalogDirectories[kind], fileName), JSON.stringify(document), { flag: 'wx', mode: 0o400 });
  }
  for (const tool of knowledgeDiscoveryTools(store)) {
    if (!Object.hasOwn(semanticTools, tool.name)) continue;
    const description = semanticTools[tool.name as keyof typeof semanticTools];
    ctx.tools.register({ ...tool, description, output: { ...tool.output,
      render: (_, result) => [{ type: 'text', text: JSON.stringify({ version: binding.version, result }) }],
    } });
  }
}
