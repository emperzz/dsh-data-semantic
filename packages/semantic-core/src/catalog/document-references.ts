import type { ChangeDocumentType } from "../changes/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { collectMetricFieldReferences, collectMetricReferences, type MetricDefinition } from "../metrics/metric.ts";
import { collectAssetReferences } from "./checks.ts";

export type KnowledgeTarget = { kind: ChangeDocumentType; id: string };
export type DocumentReference = { target: KnowledgeTarget; path: string; column?: string };

// Paths always belong to the referring document, even when queried in reverse.
// Only structural references count. In particular, a locator is not an asset ID.
export function directReferences(kind: ChangeDocumentType, document: JsonObject): DocumentReference[] {
  const refs: DocumentReference[] = [];
  if (kind === "asset") {
    if (Array.isArray(document.columns)) document.columns.forEach((column, index) => {
      if (!isPlainObject(column)) return;
      for (const kind of ["field", "metric"] as const) {
        const id = asString(column[kind + "_id"]);
        if (id) refs.push({ target: { kind, id }, path: `/columns/${index}/${kind}_id`, column: asString(column.name) });
      }
    });
    for (const { assetId, path } of collectAssetReferences(document)) {
      refs.push({ target: { kind: "asset", id: assetId }, path });
    }
  } else if (kind === "metric") {
    const metric = document as unknown as MetricDefinition;
    for (const { metricId, path } of collectMetricReferences(metric)) {
      refs.push({ target: { kind: "metric", id: metricId }, path });
    }
    for (const { fieldId, path } of collectMetricFieldReferences(metric)) {
      refs.push({ target: { kind: "field", id: fieldId }, path });
    }
  } else if (kind === "domain" && Array.isArray(document.related_cards)) {
    document.related_cards.forEach((id, index) => refs.push({ target: { kind, id }, path: `/related_cards/${index}` }));
  }
  return refs;
}
