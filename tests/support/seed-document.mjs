import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogDirectories } from '../../packages/semantic-core/src/catalog/scan.ts';
import { fileNameFor } from '../../packages/semantic-core/src/catalog/store-shared.ts';
import { formatCatalogYaml } from '../../packages/semantic-core/src/fs/yaml-format.ts';

// Pre-existing files in a temporary catalog, without adding an edit to its history.
export function seedDocument(root, kind, document) {
  const file = join(root, catalogDirectories[kind], fileNameFor(kind, document.id, document));
  writeFileSync(file, formatCatalogYaml(document), { flag: 'wx' });
}
