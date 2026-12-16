import { asString, isPlainObject, type JsonObject } from "../document.ts";
import type { ChangeDocumentType } from "../changes/types.ts";
import type { CatalogEntry } from "./scan.ts";

export const discoveryLimit = { search: 50, fields: 20, fieldCandidates: 10, ids: 20, documentBytes: 32 * 1024 } as const;

interface Binding {
  assetId: string;
  column: string;
  fieldId: string;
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

function indexBindings(bindings: Binding[], key: "fieldId" | "assetId") {
  const index = new Map<string, Binding[]>();
  for (const binding of bindings) {
    const group = index.get(binding[key]);
    if (group) group.push(binding);
    else index.set(binding[key], [binding]);
  }
  return index;
}

export function createKnowledgeSearch(kind: ChangeDocumentType, entries: readonly CatalogEntry[],
  assets: readonly CatalogEntry[], fields: readonly CatalogEntry[]) {
  const fieldTerms = new Map(fields.map(({ id, document }) => [id, [id, asString(document.name), ...aliases(document)]]));
  const bindingsById = indexBindings(lookupBindings(assets), kind === "field" ? "fieldId" : "assetId");
  const records = entries.map((entry) => {
    const { id, document } = entry;
    const name = nameOf(kind, entry);
    const summary = asString(document.summary) || asString(document.description);
    const terms = [
      ["id", [id]], ["name", kind === "asset" ? [name, document.table_name] : [name]], ["alias", aliases(document)],
      ["summary", [summary, asString(document.domain), ...(Array.isArray(document.tags) ? document.tags : [])]],
    ] as const;
    const bindings = (bindingsById.get(id) ?? []).map((binding) => ({
      binding,
      terms: [binding.column, `${binding.assetId}.${binding.column}`,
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
      const bindingHits = bindings.flatMap(({ binding, terms }) => {
        if (terms.includes(needle)) return [{ binding, rank: 3 }];
        if (terms.some((term) => term.includes(needle))) return [{ binding, rank: 4 }];
        return [];
      });
      const exactBinding = bindingHits.some(({ rank }) => rank === 3);
      if (bindingHits.length) direct.push({ by: "binding", exact: exactBinding, rank: exactBinding ? 3 : 4 });
      const best = direct.sort((left, right) => left.rank - right.rank)[0];
      if (!best) return [];
      const { by, exact, rank } = best;
      const evidence = bindingHits.length ? bindingHits.sort((left, right) => left.rank - right.rank).map(({ binding }) => binding) :
        kind === "field" ? bindings.map(({ binding }) => binding) : [];
      const shown = evidence.slice(0, 10);
      const match: KnowledgeMatch = { kind, id, name, match: { by, exact },
        ...(summary ? { summary: excerpt(summary, 240) } : {}), ...(shown.length ? { bindings: shown } : {}),
        ...(shown.length && shown.length < bindings.length ? { bindings_truncated: true } : {}) };
      return [{ rank, match }];
    }).sort((left, right) => left.rank - right.rank || compare(left.match.id, right.match.id));
    const exact = ranked.filter(({ match }) => match.match.exact).length;
    const status = exact === 1 ? "exact" as const : ranked.length ? "candidates" as const : "no_match" as const;
    return { status, matches: ranked.slice(0, limit).map(({ match }) => match), ...(ranked.length > limit ? { truncated: true } : {}) };
  };
}
