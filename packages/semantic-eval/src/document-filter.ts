import { join, dirname } from 'node:path';
import { datasetInput, readDataset, type DatasetKind } from './dataset.ts';
import { checkPath, digest } from './material.ts';

// Compare private inputs on the host. Neither matches nor rejected text belong in diagnostics.
function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().replace(/[.;?]+$/u, '');
}

export function documentFilter(dbRoot: string, kind: DatasetKind) {
  const path = join(dirname(dbRoot), kind === 'bird-dev' ? 'dev.json' : 'examples');
  checkPath(path, kind === 'bird-dev' ? 'file' : 'directory');
  const { questions, prompts, text: input } = readDataset(path);
  const fingerprint = { source: 'document-screening-input', sha256: digest(input) };
  const privateTexts = [...new Set(questions.flatMap((q, i) =>
    [prompts[i].question, q.evidence, q.SQL].map(normalize).filter(Boolean)))];
  function clean(raw: string) {
    // BIRD appends labeled hints after otherwise usable business definitions.
    const prefix = raw.split(/\b(?:commonsense\s+)?(?:evidence|question|answer|hint|gold[_ ]sql|reference[_ ]sql)\s*[:：]/iu, 1)[0];
    const text = prefix === raw ? raw : prefix.trimEnd();
    if (!text) return '';
    const comparable = normalize(text);
    if (/\bselect\b[\s\S]*\bfrom\b|^\s*[qa]\s*:\s|参考答案|参考\s*SQL|[?？]/imu.test(text) ||
        privateTexts.some(fragment => comparable.includes(fragment))) return '';
    return text;
  }
  return { clean, fingerprint, verify() {
    checkPath(path, kind === 'bird-dev' ? 'file' : 'directory');
    if (digest(datasetInput(path).text) !== fingerprint.sha256) throw new Error('资料筛选依据已变化，请重新预检。');
  } };
}
