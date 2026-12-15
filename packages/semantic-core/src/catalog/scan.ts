
import { join } from "node:path";
import { isAssetUpdateProposal } from "../changes/asset-update.ts";
import type { ChangeRecord } from "../changes/types.ts";
import { asString, isPlainObject } from "../document.ts";
import { buildEntryIndex } from "../fs/entry-index.ts";
import { isCanonicalIdFileName } from "../fs/file-names.ts";
import { projectYamlDirectory, readYamlDirectory, type YamlDirectoryScan, type YamlFile, type YamlWrite } from "../fs/yaml-directory.ts";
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

export type DirectoryBaseline = YamlDirectoryScan & { validated: WeakSet<YamlFile> };
export type CatalogBaseline = ReadonlyMap<KnowledgeKind, DirectoryBaseline>;

export function scanDocuments(
  root: string,
  kind: KnowledgeKind,
  bundle: SchemaBundle,
  writes?: readonly YamlWrite[],
  removed?: string,
  baseline?: DirectoryBaseline,
) {
  const directory = join(root, catalogDirectories[kind]);
  const scan = baseline ? projectYamlDirectory(directory, kind, baseline, writes ?? []) :
    readYamlDirectory(directory, kind, writes, removed);
  const diagnostics: CatalogDiagnostic[] = [...scan.diagnostics];
  const entries: CatalogEntry[] = [];
  for (const file of scan.files) {
    const { document, fileName, source } = file;
    // Projection preserves unchanged file objects. A replacement always gets a new object.
    let schemaValid = baseline?.validated.has(file) ?? false;
    try {
      if (!schemaValid) {
        const validation = validateCandidate(kind, document, { bundle, source });
        diagnostics.push(...validation.diagnostics);
        schemaValid = validation.ok;
        if (schemaValid) baseline?.validated.add(file);
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      diagnostics.push({ kind, source, code: "CATALOG_DOCUMENT_DEPTH", message: "Document is cyclic or nested too deeply" });
    }
    if (!isPlainObject(document)) continue;
    const id = asString(document.id);
    if (id) entries.push({ id, document, fileName, source, schemaValid });
  }

  const byId = buildEntryIndex(entries, (entry) => entry.id);
  if (kind === "change") {
    // Publishing the successor is the only write needed to switch open eligibility.
    for (const entry of entries) {
      const record = entry.document as unknown as ChangeRecord;
      if (!entry.schemaValid || !record.replaces) continue;
      const priorEntries = byId.get(record.replaces);
      const prior = priorEntries?.[0];
      const original = prior?.document as unknown as ChangeRecord | undefined;
      if (!isCanonicalIdFileName(entry.fileName, entry.id) ||
          !prior || priorEntries?.length !== 1 || !prior.schemaValid ||
          !isCanonicalIdFileName(prior.fileName, prior.id) || !original ||
          !isAssetUpdateProposal(original) || original.status !== "pending" ||
          original.document.id !== record.document.id ||
          Date.parse(original.created_at) >= Date.parse(record.created_at)) {
        diagnostics.push({ kind, source: entry.source, path: "/replaces", code: "ASSET_UPDATE_REPLACEMENT_CONFLICT",
          message: "Replacement must reference an earlier, unreplaced pending proposal for the same asset" });
        continue;
      }
      prior.document = { ...prior.document, status: "superseded", superseded_by: record.id };
    }
  }
  return { entries, byId, total: scan.total, diagnostics };
}
