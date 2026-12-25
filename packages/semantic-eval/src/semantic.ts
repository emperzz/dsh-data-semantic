import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateCandidate, type SchemaBundle } from 'dsh-semantic-core';
import { catalogDirectories } from '../../semantic-core/src/catalog/scan.ts';
import { inspectCatalog } from '../../semantic-core/src/catalog/validate-catalog.ts';
import { isHiddenFile, isYamlFileName } from '../../semantic-core/src/fs/file-names.ts';
import { loadSemantic, type SemanticMaterial } from '../headless/semantic-material.ts';
import { checkPath, materialBinding, materialManifest, MaterialSourceChanged, publishMaterial } from './material.ts';
import type { SnapshotFingerprint } from './snapshot.ts';

export type SemanticSource = { catalogRoot: string; bundle?: SchemaBundle; copied?: (text: string) => boolean };
export type SemanticPreview = { version: string; counts: ReturnType<typeof counts> };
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
const privateMarker = /KaggleDBQA_tables\.json|examples[\\/][\w-]+\.json|dev\.(?:json|sql)\b|\.csv\b|query_ref|question_id|\bevidence\b|##\s*依据|参考\s*SQL|gold_sql|maintenance-qa|database-documents[\\/]|batch-\d+\.jsonl|题号\s*[:：#]?\s*\d+/iu;
function containsSourceMarker(value: unknown, copied: SemanticSource['copied']): boolean {
  if (typeof value === 'string') return privateMarker.test(value) || !!copied?.(value);
  return value !== null && typeof value === 'object' &&
    Object.entries(value).some(([key, item]) => privateMarker.test(key) || containsSourceMarker(item, copied));
}

function counts(material: SemanticMaterial) {
  const result = { asset: 0, field: 0, metric: 0, domain: 0 };
  for (const { kind } of material) result[kind]++;
  return result;
}

export function inspectSemantic({ catalogRoot: root, bundle, copied }: SemanticSource, snapshot: SnapshotFingerprint) {
  const before = inventory(root);
  const material: SemanticMaterial = [];
  const report = inspectCatalog(root, bundle, { onScan(kind, entries) {
    if (kind === 'change') {
      if (entries.some(entry => entry.document.status === 'applying')) throw new SemanticSourceError('semantic_unsettled');
      return;
    }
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
      material.push({ kind, fileName, document: projected });
    }
  } });
  if (!report.ok) throw new SemanticSourceError('semantic_source');
  function verifySource() {
    if (inventory(root) !== before) throw new MaterialSourceChanged();
  }
  verifySource();
  const { manifest, version } = materialManifest('semantic', snapshot, material);
  return { preview: { version, counts: counts(material) }, manifest, material, verifySource };
}

export function frozenSemantic(root: string, snapshot: SnapshotFingerprint, version: string): SemanticPreview {
  return { version, counts: counts(loadSemantic(materialBinding('semantic', root, snapshot, version))) };
}

export function publishSemantic(root: string, source: SemanticSource, snapshot: SnapshotFingerprint, version: string) {
  let checked;
  try { checked = inspectSemantic(source, snapshot); }
  catch (error) { throw new MaterialSourceChanged(error); }
  if (checked.preview.version !== version || !checked.material.length) throw new MaterialSourceChanged();
  return publishMaterial('semantic', root, snapshot, version, checked.manifest, checked.material, checked.verifySource);
}
