
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CatalogError } from "../api-types.ts";
import { checkChangeCatalog } from "../changes/catalog-validation.ts";
import { asString } from "../document.ts";
import { checkDomainDocument } from "../domain/checks.ts";
import { checkFieldDocument } from "../fields/checks.ts";
import { isTolerantIdFileName } from "../fs/file-names.ts";
import { checkMetricCatalog } from "../metrics/catalog-validation.ts";
import type { KnowledgeKind } from "../validation/candidate.ts";
import { getSchemaBundle } from "../validation/load-schema.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { checkCatalogDocument } from "./checks.ts";
import { readDiagnostics } from "./read-diagnostics.ts";
import { catalogDirectories, scanDocuments, type CatalogBaseline, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import { requireDirectory } from "./store-shared.ts";
import type { CatalogDiagnostic, CatalogReport } from "./types.ts";

export function validateCatalog(catalogRoot: string, bundle?: SchemaBundle): CatalogReport {
  return inspectCatalog(catalogRoot, bundle);
}

type DocumentScan = ReturnType<typeof scanDocuments>;

function inspectFields(fields: DocumentScan) {
  const fieldNames = Map.groupBy(fields.entries, ({ document }) => asString(document.name));
  const fieldIds = new Set<string>();
  const diagnostics: CatalogDiagnostic[] = [];
  for (const entry of fields.entries) {
    if (!entry.schemaValid) continue;
    const errors = checkFieldDocument(entry.document, {
      byId: fields.byId, byName: fieldNames, fileName: entry.fileName,
    });
    diagnostics.push(...errors.map((error) => ({ ...error, kind: "field" as const, source: entry.source })));
    if (errors.length === 0) fieldIds.add(entry.id);
  }
  return { fieldIds, diagnostics };
}

export function inspectAssetBindings(fields: DocumentScan, metricEntries: CatalogEntry[]) {
  const { fieldIds, diagnostics } = inspectFields(fields);
  const metrics = checkMetricCatalog(metricEntries, fieldIds);
  diagnostics.push(...metrics.diagnostics);
  return { fieldIds, metrics, diagnostics };
}

export function inspectCatalog(catalogRoot: string, bundle?: SchemaBundle, {
  writes = [], removal, onScan, baseline, discovery,
}: {
  writes?: readonly CatalogWrite[];
  removal?: Pick<CatalogWrite, "kind" | "fileName">;
  onScan?: (kind: KnowledgeKind, entries: readonly CatalogEntry[], byId: DocumentScan["byId"]) => void;
  baseline?: CatalogBaseline;
  discovery?: KnowledgeKind;
} = {}): CatalogReport {
  const counts = { asset: 0, field: 0, domain: 0, metric: 0, change: 0 };
  const root = catalogRoot.trim() ? resolve(catalogRoot) : catalogRoot;
  const diagnostics: CatalogDiagnostic[] = [];
  try {
    if (!root) throw new Error("An explicit catalog directory is required");
    if (!baseline) readdirSync(root);
  } catch (error) {
    return {
      root, ok: false, total: 0, counts,
      diagnostics: [{
        kind: "catalog", source: root, code: "CATALOG_INPUT",
        message: error instanceof Error ? error.message : String(error),
      }],
    };
  }

  const contract = bundle ?? getSchemaBundle();
  function scan(kind: KnowledgeKind) {
    if (discovery && !baseline) requireDirectory(join(root, catalogDirectories[kind]), kind);
    const projected = writes.filter((write) => write.kind === kind);
    const result = scanDocuments(root, kind, contract, projected,
      removal?.kind === kind ? removal.fileName : undefined, baseline?.get(kind));
    counts[kind] = result.total;
    // When projecting a candidate, only untouched directories have purely
    // pre-existing scan errors. Keep all projected and cross-document issues.
    const shared = writes.length && !projected.length && removal?.kind !== kind;
    diagnostics.push(...(shared ? readDiagnostics(result.diagnostics) : result.diagnostics));
    onScan?.(kind, result.entries, result.byId);
    return result;
  }
  function report(kind: KnowledgeKind, entry: CatalogEntry, errors: CatalogError[]) {
    diagnostics.push(...errors.map((error) => ({ ...error, kind, source: entry.source })));
  }

  function result(): CatalogReport {
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    return { root, ok: diagnostics.length === 0, total, counts, diagnostics };
  }

  if (discovery === "domain") {
    inspectDomains();
    return result();
  }
  const fields = scan("field");
  if (discovery === "field") {
    diagnostics.push(...inspectFields(fields).diagnostics);
    return result();
  }
  const bindings = inspectAssetBindings(fields, scan("metric").entries);
  const { fieldIds, metrics } = bindings;
  diagnostics.push(...bindings.diagnostics);
  if (discovery === "metric") return result();

  const assets = scan("asset");
  const assetDocuments = new Map<string, CatalogEntry["document"]>();
  for (const [id, entries] of assets.byId) {
    const [entry] = entries;
    if (entries.length !== 1 || !entry.schemaValid) continue;
    const { table_name, database } = entry.document;
    if (id === (database ? String(database) + "." + String(table_name) : table_name)) {
      assetDocuments.set(id, entry.document);
    }
  }
  for (const entry of assets.entries) {
    if (!entry.schemaValid) continue;
    report("asset", entry, checkCatalogDocument(entry.document, {
      documentsById: assetDocuments,
      entriesById: assets.byId,
      fieldIds,
      metricIds: metrics.usableIds,
      fileName: entry.fileName,
    }));
  }

  if (discovery === "asset") return result();

  function inspectDomains() {
    const domains = scan("domain");
    const domainIds = new Set<string>();
    for (const [id, entries] of domains.byId) {
      const [entry] = entries;
      if (entries.length === 1 && entry.schemaValid && isTolerantIdFileName(entry.fileName, id)) domainIds.add(id);
    }
    for (const entry of domains.entries) {
      if (!entry.schemaValid) continue;
      report("domain", entry, checkDomainDocument(entry.document, {
        entriesById: domains.byId, validIds: domainIds, fileName: entry.fileName,
      }));
    }
    return domains;
  }

  const domains = inspectDomains();
  const changes = scan("change");
  diagnostics.push(...checkChangeCatalog(changes.entries, contract, {
    asset: new Set(assets.byId.keys()),
    field: new Set(fields.byId.keys()),
    domain: new Set(domains.byId.keys()),
    metric: metrics.indexedIds,
  }, discovery === "change"));

  return result();
}
