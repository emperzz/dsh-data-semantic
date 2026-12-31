import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateCandidate, type SchemaBundle } from 'dsh-semantic-core';
import { inventoryRows } from '../../semantic-core/src/catalog/knowledge-discovery.ts';
import { domainList, domainPageLimit } from '../../semantic-plugin/src/instance-summary.ts';
import { catalogDirectories, type CatalogEntry } from '../../semantic-core/src/catalog/scan.ts';
import { inspectCatalog } from '../../semantic-core/src/catalog/validate-catalog.ts';
import { isHiddenFile, isYamlFileName } from '../../semantic-core/src/fs/file-names.ts';
import type { SemanticMaterial } from '../headless/semantic-material.ts';
import { checkPath } from './material.ts';

export type SemanticSource = { catalogRoot: string; bundle?: SchemaBundle; copied?: (text: string) => boolean; exposed?: number[] };
export type SemanticPreview = { counts: ReturnType<typeof counts> };
type SemanticIssue = 'semantic_source' | 'semantic_unsettled' | 'semantic_private';
export class SemanticSourceError extends Error {
  readonly code: SemanticIssue;
  constructor(code: SemanticIssue) { super(code); this.code = code; }
}

// A read must not create a catalog or acquire its write lock. Detect publication
// (including a writer that finished during the scan) before accepting the view.
function inventory(root: string) {
  checkPath(root, 'directory');
  if (lstatSync(join(root, '.write-lock'), { throwIfNoEntry: false })) throw new SemanticSourceError('semantic_unsettled');
  const files = [];
  for (const dir of Object.values(catalogDirectories)) {
    const directory = join(root, dir);
    checkPath(directory, 'directory');
    for (const name of readdirSync(directory).sort()) {
      if (!isYamlFileName(name) || isHiddenFile(name)) continue;
      const file = join(directory, name);
      checkPath(file, 'file');
      const { ino, size, ctimeNs, mtimeNs } = lstatSync(file, { bigint: true });
      files.push([dir, name, String(ino), String(size), String(ctimeNs), String(mtimeNs)]);
    }
  }
  return JSON.stringify(files);
}

// Inspect the original text, since JSON escaping a newline can hide word boundaries.
const privateMarker = /KaggleDBQA_tables\.json|examples[\\/][\w-]+\.json|dev\.(?:json|sql)\b|\.csv\b|query_ref|question_id|\bevidence\s*[:：]|##\s*依据|参考\s*SQL|gold_sql|maintenance-qa|database-documents[\\/]|batch-\d+\.jsonl|题号\s*[:：#]?\s*\d+/iu;
function containsSourceMarker(value: unknown, copied: SemanticSource['copied']): boolean {
  if (typeof value === 'string') return privateMarker.test(value) || !!copied?.(value);
  return value !== null && typeof value === 'object' &&
    Object.entries(value).some(([key, item]) => privateMarker.test(key) || containsSourceMarker(item, copied));
}

function counts(material: SemanticMaterial['documents']) {
  const result = { asset: 0, field: 0, metric: 0, domain: 0 };
  for (const { kind } of material) result[kind]++;
  return result;
}

export function inspectSemantic({ catalogRoot: root, bundle, copied, exposed }: SemanticSource,
  previous?: { inventory: string; material: SemanticMaterial; preview: SemanticPreview }) {
  // The caller rechecks the full dataset and grant on each question. A changed
  // exposure set can make unchanged definitions unsafe, so rescreen them too.
  const before = inventory(root);
  const identity = JSON.stringify([root, before, exposed]);
  if (previous?.inventory === identity) return previous;
  const documents: SemanticMaterial['documents'] = [];
  let cards: readonly CatalogEntry[] = [];
  const report = inspectCatalog(root, bundle, { onScan(kind, entries) {
    if (kind === 'change') {
      if (entries.some(entry => entry.document.status === 'applying')) throw new SemanticSourceError('semantic_unsettled');
      return;
    }
    if (kind === 'domain') cards = entries;
    for (const { fileName, document } of entries) {
      let projected = document;
      if (kind === 'domain' && typeof document.body === 'string') {
        const body = document.body.split(/^##\s*依据\s*$/mu, 1)[0].trimEnd();
        if (body !== document.body) {
          projected = { ...document, body };
          if (!body || !validateCandidate(kind, projected, { bundle }).ok) throw new SemanticSourceError('semantic_source');
        }
      }
      // Keep business rules. Explicit references to the source questions, answers
      // or operator files must be reviewed instead of being relayed to a model.
      if (containsSourceMarker(projected, copied)) throw new SemanticSourceError('semantic_private');
      documents.push({ kind, fileName, document: projected });
    }
  } });
  if (!report.ok) throw new SemanticSourceError('semantic_source');
  if (inventory(root) !== before) throw new SemanticSourceError('semantic_unsettled');
  // Reuse the validated scan. Reopening the live store could mix two publications.
  const rows = inventoryRows('domain', cards, []);
  const domains = domainList({ items: rows.slice(0, domainPageLimit).map(row => row.item),
    truncated: rows.length > domainPageLimit, unresolved: 0 });
  return { preview: { counts: counts(documents) }, inventory: identity, material: { documents, domains } };
}
