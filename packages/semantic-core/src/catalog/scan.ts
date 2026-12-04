
import { join } from "node:path";
import { asString, isPlainObject } from "../document.ts";
import { buildEntryIndex } from "../fs/entry-index.ts";
import { readYamlDirectory, type YamlWrite } from "../fs/yaml-directory.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import type { SchemaBundle } from "../validation/types.ts";
import type { CatalogDiagnostic } from "./types.ts";

export const catalogDirectories = {
  asset: "assets",
  field: "fields",
  metric: "metrics",
  domain: "domain",
  change: "changes",
} as const satisfies Record<KnowledgeKind, string>;

export interface CatalogEntry {
  id: string;
  document: Record<string, unknown>;
  fileName: string;
  source: string;
  schemaValid: boolean;
}

export interface CatalogWrite extends YamlWrite {
  kind: KnowledgeKind;
}

export function scanDocuments(
  root: string,
  kind: KnowledgeKind,
  bundle: SchemaBundle,
  write?: YamlWrite,
  removed?: string,
) {
  const scan = readYamlDirectory(join(root, catalogDirectories[kind]), kind, write, removed);
  const diagnostics: CatalogDiagnostic[] = [...scan.diagnostics];
  const entries: CatalogEntry[] = [];
  for (const { document, fileName, source } of scan.files) {
    let schemaValid = false;
    try {
      const validation = validateCandidate(kind, document, { bundle, source });
      diagnostics.push(...validation.diagnostics);
      schemaValid = validation.ok;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      diagnostics.push({ kind, source, code: "CATALOG_DOCUMENT_DEPTH", message: "Document is cyclic or nested too deeply" });
    }
    if (!isPlainObject(document)) continue;
    const id = asString(document.id);
    if (id) entries.push({ id, document, fileName, source, schemaValid });
  }

  return { entries, byId: buildEntryIndex(entries, (entry) => entry.id), total: scan.total, diagnostics };
}
