import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCanonicalPath } from './snapshot.ts';
import type { DescriptionMaterial } from './descriptions.ts';
import type { SemanticMaterial } from '../headless/semantic-material.ts';

export const documentFormat = { 'bird-dev': 'business-documents-v2', kaggledbqa: 'business-documents-v1' };
export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export function checkPath(path: string, kind: 'directory' | 'file') {
  if (!isCanonicalPath(path, kind)) throw new Error('资料路径无效。');
}

// Only this file is mounted. Never reopen another run's copy, even after a crash.
export function temporaryMaterial(root: string, material: DescriptionMaterial | SemanticMaterial) {
  checkPath(root, 'directory');
  const directory = mkdtempSync(join(root, '.material-'));
  const close = () => rmSync(directory, { recursive: true, force: true });
  try {
    const file = join(directory, 'material.json');
    const content = JSON.stringify(material);
    const sha256 = digest(content);
    writeFileSync(file, content, { flag: 'wx' });
    if (process.platform !== 'win32') chmodSync(file, 0o444);
    return { material, close, checked() {
      checkPath(file, 'file');
      if (digest(readFileSync(file)) !== sha256) throw new Error('临时答题资料校验失败。');
      return { file, sha256 };
    } };
  } catch (error) {
    close();
    throw error;
  }
}
