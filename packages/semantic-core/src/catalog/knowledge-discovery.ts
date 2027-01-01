import { asString, isPlainObject, type JsonObject } from "../document.ts";
import type { ChangeDocumentRef, ChangeDocumentType } from "../changes/types.ts";
import type { CatalogEntry } from "./scan.ts";
import { KnowledgeStorageError } from "./store-shared.ts";
import { readDiagnostics } from "./read-diagnostics.ts";
import type { CatalogDiagnostic } from "./types.ts";

export const discoveryLimit = { search: 50, fields: 20, fieldCandidates: 10, ids: 20, documentBytes: 32 * 1024 } as const;

interface Binding {
  assetId: string;
  column: string;
  fieldId: string;
  fieldName?: string;
  notes?: string;
  notes_truncated?: boolean;
}

interface MatchReason {
  by: "id" | "name" | "alias" | "binding" | "summary";
  exact: boolean;
}

export interface KnowledgeMatch {
  kind: ChangeDocumentType;
  id: string;
  name: string;
  summary?: string;
  match: MatchReason;
  bindings?: Binding[];
  bindings_truncated?: boolean;
}

export interface FieldQuery {
  key: string;
  query: string;
  limit?: number;
}

export function normalizeKnowledgeQuery(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function compare(left: string, right: string) {
  return left < right ? -1 : Number(left > right);
}

function excerpt(value: string, limit: number) {
  // A UTF-16 cut can leave the first half of a surrogate pair.
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
}

function lookupBindings(assets: readonly CatalogEntry[]) {
  return assets.flatMap(({ id, document }) => {
    const columns: unknown[] = Array.isArray(document.columns) ? document.columns : [];
    return columns.flatMap((column): Binding[] => {
      if (!isPlainObject(column) || typeof column.name !== "string" || typeof column.field_id !== "string") return [];
      const notes = asString(column.notes);
      return [{ assetId: id, column: column.name, fieldId: column.field_id,
        ...(notes ? { notes: excerpt(notes, 120) } : {}), ...(notes.length > 120 ? { notes_truncated: true } : {}) }];
    });
  }).sort((left, right) => compare(left.assetId, right.assetId) || compare(left.column, right.column));
}

function aliases(document: JsonObject): string[] {
  return Array.isArray(document.aliases) ? document.aliases.filter((item): item is string => typeof item === "string") : [];
}

function nameOf(kind: ChangeDocumentType, { id, document }: CatalogEntry) {
  if (kind === "asset") return asString(document.display_name) || asString(document.table_name) || id;
  return asString(document[kind === "domain" ? "title" : "name"]) || id;
}

export function knowledgeSummary(kind: ChangeDocumentType, entry: CatalogEntry) {
  const { document } = entry;
  const name = nameOf(kind, entry);
  const named = kind === "field" || kind === "metric";
  return {
    name: named ? name : excerpt(name, 120),
    ...(!named && name.length > 120 && { name_truncated: true }),
    ...(kind === "asset" && { type: document.kind, column_count: (document.columns as unknown[]).length }),
    ...(kind === "metric" && { type: document.type }),
    ...(kind === "field" && document.semantic_type ? { semantic_type: document.semantic_type } : {}),
  };
}

export function requireIdentifiableEntries(entries: readonly CatalogEntry[], diagnostics: CatalogDiagnostic[]) {
  // A broken reference still has an identifiable owner. A missing file,
  // malformed document or ambiguous identity can hide an entire referrer.
  if (!diagnostics.length) return;
  const readable = new Set(entries.filter(entry => entry.schemaValid).map(entry => entry.source));
  if (diagnostics.some(item => item.path === "/id" || !readable.has(item.source))) {
    throw new KnowledgeStorageError(readDiagnostics(diagnostics));
  }
}

export function inventoryRows(kind: ChangeDocumentType, entries: readonly CatalogEntry[], diagnostics: CatalogDiagnostic[], database?: string) {
  requireIdentifiableEntries(entries, diagnostics);
  const issues = Map.groupBy(diagnostics, item => item.source);
  return entries.filter(({ document }) => database === undefined || document.database === database)
    .sort((a, b) => compare(a.id, b.id)).map(entry => {
      const { id, document } = entry;
      const errors = issues.get(entry.source);
      const summary = asString(document.summary) || asString(document.description);
      const item = {
        kind, id, ...knowledgeSummary(kind, entry),
        ...(summary && { summary: excerpt(summary, 120) }), ...(summary.length > 120 && { summary_truncated: true }),
        ...(document.status ? { status: document.status } : {}),
        ...(kind === "asset" && { database: document.database ?? null }),
        ...(errors && { diagnostics: errors }),
      };
      return { item, revision: document, unresolved: !!errors };
    });
}

const bindingLimit = 10;

export function createKnowledgeSearch(kind: ChangeDocumentType, entries: readonly CatalogEntry[],
  assets: readonly CatalogEntry[], fields: readonly CatalogEntry[]) {
  const fieldTerms = new Map(fields.map(({ id, document }) => [id, [id, asString(document.name), ...aliases(document)]]));
  const bindingsById = Map.groupBy(lookupBindings(assets), binding => kind === "field" ? binding.fieldId : binding.assetId);
  const records = entries.map((entry) => {
    const { id, document } = entry;
    const name = nameOf(kind, entry);
    const summary = asString(document.summary) || asString(document.description);
    const terms = [
      ["id", [id]], ["name", kind === "asset" ? [name, document.table_name] : [name]], ["alias", aliases(document)],
      ["summary", [summary, asString(document.domain), ...(Array.isArray(document.tags) ? document.tags : [])]],
    ] as const;
    const bindings = (bindingsById.get(id) ?? []).map((binding) => ({
      binding: { ...binding, fieldName: kind === "field" ? name : fieldTerms.get(binding.fieldId)?.[1] },
      path: normalizeKnowledgeQuery(`${binding.assetId}.${binding.column}`),
      terms: [binding.column,
        ...(kind === "asset" ? fieldTerms.get(binding.fieldId) ?? [] : [])].map(normalizeKnowledgeQuery),
    }));
    return { id, name, summary, bindings, terms: terms.map(([by, values]) => ({
      by, values: values.filter((value): value is string => typeof value === "string").map(normalizeKnowledgeQuery),
    })) };
  });

  return (query: string, limit: number) => {
    const needle = normalizeKnowledgeQuery(query);
    const ranked = records.flatMap(({ id, name, summary, terms, bindings }) => {
      const direct = terms.flatMap(({ by, values }, index): (MatchReason & { rank: number })[] => {
        if (by !== "summary" && values.includes(needle)) return [{ by, exact: true, rank: index }];
        if (values.some((value) => value.includes(needle))) return [{ by, exact: false, rank: index + 5 }];
        return [];
      });
      const bindingHits = bindings.flatMap(({ binding, path, terms }) => {
        const exact = terms.includes(needle) || path === needle;
        if (exact || terms.some(term => term.includes(needle))) return [{ binding, exact, tableOnly: false }];
        const start = path.lastIndexOf(needle);
        if (start < 0) return [];
        // A qualified fragment may also occur earlier in a dotted database name.
        return [{ binding, exact, tableOnly: start + needle.length <= binding.assetId.length }];
      }).sort((left, right) => Number(right.exact) - Number(left.exact));
      const columns = bindingHits.filter(hit => !hit.tableOnly);
      if (columns.length) {
        const { exact } = columns[0];
        direct.push({ by: "binding", exact, rank: exact ? 3 : 4 });
      } else if (bindingHits.length) {
        // Keep the asset's position but put table-only fields after all direct matches.
        direct.push(kind === "asset" ? { by: "id", exact: false, rank: 4 } : { by: "binding", exact: false, rank: 9 });
      }
      const best = direct.sort((left, right) => left.rank - right.rank)[0];
      if (!best) return [];
      const { by, exact, rank } = best;
      // Keep the original bounded settlement checks even when table matches leave the receipt.
      const context = bindingHits.slice(0, bindingLimit).filter(hit => hit.tableOnly).map(hit => hit.binding);
      const matched = columns.slice(0, bindingLimit).map(hit => hit.binding);
      const related = kind === "field" && !bindingHits.length
        ? bindings.slice(0, bindingLimit).map(item => item.binding) : matched.concat(context);
      const shown = kind === "field" ? related.slice(0, bindingLimit) : matched;
      const match: KnowledgeMatch = { kind, id, name, match: { by, exact },
        ...(summary ? { summary: excerpt(summary, 240) } : {}), ...(shown.length ? { bindings: shown } : {}),
        ...(related.length && shown.length < bindings.length ? { bindings_truncated: true } : {}) };
      return [{ rank, match, related }];
    }).sort((left, right) => left.rank - right.rank || compare(left.match.id, right.match.id));
    const exact = ranked.filter(({ match }) => match.match.exact).length;
    const status = exact === 1 ? "exact" as const : ranked.length ? "candidates" as const : "no_match" as const;
    const selected = ranked.slice(0, limit);
    const targets = selected.flatMap(({ match, related }): ChangeDocumentRef[] => [
      { type: kind, id: match.id },
      ...related.map(({ assetId, fieldId }) => kind === "field"
        ? { type: "asset" as const, id: assetId } : { type: "field" as const, id: fieldId }),
    ]);
    return { status, matches: selected.map(({ match }) => match), targets, ...(ranked.length > limit ? { truncated: true } : {}) };
  };
}
