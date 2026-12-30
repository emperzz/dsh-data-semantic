import { join, dirname } from 'node:path';
import { datasetInput, readDataset, type DatasetKind } from './dataset.ts';
import { checkPath, digest } from './material.ts';

// Compare private inputs on the host. Neither matches nor rejected text belong in diagnostics.
function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim().replace(/[.;?]+$/u, '');
}

export function copiedText(texts: string[], hints: string[] = []) {
  const fragments = [...new Set(texts.map(normalize).filter(Boolean))];
  // In published knowledge, a single hint token such as "1" or "id" can occur
  // inside unrelated identifiers. Only match that token as a complete value.
  const exact = new Set<string>();
  for (const hint of new Set(hints.map(normalize).filter(Boolean))) {
    if (/^[\p{L}\p{N}]+$/u.test(hint)) exact.add(hint);
    else fragments.push(hint);
  }
  const shortest = Math.min(...fragments.map(text => text.length));
  return (text: string) => {
    const comparable = normalize(text);
    return exact.has(comparable) || (comparable.length >= shortest && fragments.some(fragment => comparable.includes(fragment)));
  };
}

export function documentFilter(dbRoot: string, kind: DatasetKind) {
  const path = join(dirname(dbRoot), kind === 'bird-dev' ? 'dev.json' : 'examples');
  checkPath(path, kind === 'bird-dev' ? 'file' : 'directory');
  const { questions, prompts, text: input } = readDataset(path);
  const fingerprint = { source: 'document-screening-input', sha256: digest(input) };
  // BIRD hints can duplicate legitimate CSV formulas. Match the question and gold SQL only.
  const copied = copiedText(questions.flatMap((q, i) => [prompts[i].question, q.SQL]));
  function clean(raw: string) {
    if (kind === 'bird-dev') {
      const prefix = raw.split(/(?:\b(?:question|answer|gold[_ ]sql|reference[_ ]sql)|^\s*[qa]|(?:参考)?答案|参考\s*SQL)\s*[:：]/imu, 1)[0];
      if (copied(prefix)) return '';
      return prefix === raw ? raw : prefix.trimEnd();
    }
    const prefix = raw.split(/\b(?:commonsense\s+)?(?:evidence|question|answer|hint|gold[_ ]sql|reference[_ ]sql)\s*[:：]/iu, 1)[0];
    const text = prefix === raw ? raw : prefix.trimEnd();
    if (!text) return '';
    if (/\bselect\b[\s\S]*\bfrom\b|^\s*[qa]\s*:\s|参考答案|参考\s*SQL|[?？]/imu.test(text) || copied(text)) return '';
    return text;
  }
  return { clean, fingerprint, verify() {
    checkPath(path, kind === 'bird-dev' ? 'file' : 'directory');
    if (digest(datasetInput(path).text) !== fingerprint.sha256) throw new Error('资料筛选依据已变化，请重新预检。');
  } };
}
