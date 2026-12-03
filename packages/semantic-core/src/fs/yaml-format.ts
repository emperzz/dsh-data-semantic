import { stringify, type CreateNodeOptions } from 'yaml';

export function formatCatalogYaml(document: object, options?: CreateNodeOptions): string {
  return stringify(document, { lineWidth: 0, indent: 2, ...options });
}
