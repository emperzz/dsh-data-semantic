import type { ChangeDocumentType, ChangeRecord } from "../changes/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { normalizeMetricName } from "../metrics/metric.ts";
import type { CatalogEntry } from "./scan.ts";
import { asChange, invalidMetadata, type ProposalContext } from "./store-shared.ts";

export type NamedKind = "field" | "metric";
export type KnowledgeBinding = { type: NamedKind; id: string; name: string; deletion?: string };
export type ReadIdentity = { type: ChangeDocumentType; id: string; generation?: string };
export type BoundProposal = { input: JsonObject; bindings?: KnowledgeBinding[]; read?: ReadIdentity[] };
export type AuthorizeTarget = (kind: NamedKind, id: string, key?: string) => void;
export type BindingCheck = { pinned?: KnowledgeBinding[]; read?: ReadIdentity[]; authorize?: AuthorizeTarget };
type Reference = (kind: NamedKind, value: string, path: string) => string;

export function namedKind(kind: unknown): kind is NamedKind {
  return kind === "field" || kind === "metric";
}

export function proposalName(record: ChangeRecord) {
  const name = record.apply?.after.name ?? record.proposal?.name ?? record.proposal_base?.name;
  return namedKind(record.document.type) && typeof name === "string" ? { name } : {};
}

export function bindProposal<T extends object>(context: ProposalContext, request: T, check?: BindingCheck): T {
  context.names.checkRead(check?.read);
  const { input, bindings } = context.names.bind(request, check?.pinned);
  context.bindings.push(...bindings);
  const entry = input as JsonObject;
  if (check?.authorize && entry.operation === "update") {
    const kind = entry.kind ?? "metric";
    if (namedKind(kind)) {
      const id = entry[kind + "_id"] ?? entry.metricId ?? entry.documentId;
      if (typeof id === "string") check.authorize(kind, id, asString(entry.key));
    }
  }
  return input;
}

function key(kind: NamedKind, name: string) {
  return kind === "metric" ? normalizeMetricName(name) : name;
}

function index(kind: NamedKind, entries: readonly CatalogEntry[]) {
  const byId = Map.groupBy(entries, entry => entry.id);
  const byName = Map.groupBy(entries, entry => key(kind, asString(entry.document.name)));
  return { byId, byName, entries };
}

// A deleted ID or the old address of a moved asset may be occupied again.
export function knowledgeGenerations(changes: readonly CatalogEntry[]) {
  const latest = new Map<string, number>();
  const generations = new Map<string, string>();
  for (const entry of changes) {
    const record = asChange(entry);
    if (record.status !== "applied") continue;
    const old = record.apply?.before?.id;
    const id = record.operation === "delete" ? record.document.id
      : record.document.type === "asset" && old !== record.document.id ? old : undefined;
    if (typeof id !== "string") continue;
    const token = record.document.type + ":" + id;
    const at = Date.parse(record.apply?.at ?? record.created_at);
    if ((latest.get(token) ?? -Infinity) < at) {
      latest.set(token, at);
      generations.set(token, record.id);
    }
  }
  return generations;
}

export type ReadSnapshot = {
  changes: readonly CatalogEntry[];
  originals: WeakMap<object, JsonObject>;
};

// Each instance belongs to one catalog scan or proposal baseline. Search aliases
// and physical column matches never enter the identity index.
export class KnowledgeNames {
  readonly #load: (kind: NamedKind) => readonly CatalogEntry[];
  readonly #indexes = new Map<NamedKind, ReturnType<typeof index>>();
  readonly #generations: Map<string, string>;

  constructor(load: (kind: NamedKind) => readonly CatalogEntry[], changes: readonly CatalogEntry[] = []) {
    this.#load = load;
    this.#generations = knowledgeGenerations(changes);
  }

  generation({ type, id }: ReadIdentity) {
    return this.#generations.get(type + ":" + id);
  }

  checkRead(read?: ReadIdentity[]) {
    for (const { type, id, generation } of read ?? []) {
      if (this.generation({ type, id }) !== generation) {
        throw invalidMetadata(type, "/read_ref", `原读取的 ${type} ${id} 已删除或迁移，请重新读取。`, "KNOWLEDGE_IDENTITY_CHANGED");
      }
    }
  }

  #index(kind: NamedKind) {
    if (!this.#indexes.has(kind)) this.#indexes.set(kind, index(kind, this.#load(kind)));
    return this.#indexes.get(kind)!;
  }

  resolve(kind: ChangeDocumentType, value: string, path = "/id"): string {
    if (!namedKind(kind)) return value;
    if (value.startsWith("@")) {
      throw invalidMetadata(kind, path, `局部标识 ${value} 只用于联合预检。正式名称以 @ 开头时用 name:${value}。`,
        "INVALID_LOCAL_REFERENCE");
    }
    const explicit = value.startsWith("name:");
    if (value.startsWith("id:")) return value.slice(3);
    const { byId, byName, entries } = this.#index(kind);
    const name = explicit ? value.slice(5) : value;
    const matches = name.trim() ? byName.get(key(kind, name)) ?? [] : [];
    const ids = explicit ? [] : byId.get(value) ?? [];
    if (matches.length > 1 || (matches.length && ids.some(entry => entry.id !== matches[0].id))) {
      const candidates = [...new Set([...ids, ...matches])].map(({ id, document }) => `「${document.name}」(${id})`);
      throw invalidMetadata(kind, path, `${kind} 引用「${value}」不唯一，${candidates.join("、")}。请用 id: 指定身份，或用 name: 指定唯一正式名称。`,
        "AMBIGUOUS_KNOWLEDGE_REFERENCE");
    }
    if (matches.length) return matches[0].id;
    if (!ids.length && entries.some(({ document }) => Array.isArray(document.aliases) && document.aliases.includes(name))) {
      throw invalidMetadata(kind, path, `「${name}」只匹配别名，请先用 search_knowledge 核对 ${kind} 正式名称和 ID。`,
        "ALIAS_NOT_REFERENCE");
    }
    if (explicit) throw invalidMetadata(kind, path, `未找到 ${kind} 正式名称「${name}」，请核实名称或 ID。`, "KNOWLEDGE_NOT_FOUND");
    // Keep absent IDs intact for history, broken references and existing
    // per-item not_found / target-missing diagnostics.
    return value;
  }

  identity(type: NamedKind, id: string): KnowledgeBinding | undefined {
    const { byId, byName } = this.#index(type);
    const entries = byId.get(id);
    if (entries?.length !== 1 || !entries[0].schemaValid) return;
    const name = asString(entries[0].document.name);
    const deletion = this.#generations.get(type + ":" + id);
    if (name && byName.get(key(type, name))?.length === 1) return { type, id, name, ...(deletion && { deletion }) };
  }

  // A preflight or retry has already resolved every reference. Never look up
  // the original spelling in a later catalog, even if an ID now looks like a name.
  bind<T extends object>(request: T, pinned?: KnowledgeBinding[]) {
    if (pinned) {
      const bindings = pinned.map(previous => {
        const current = this.identity(previous.type, previous.id);
        if (!current || current.deletion !== previous.deletion) {
          let location = "/bindings";
          mapReferences(structuredClone(request), (type, value, path) => {
            if (type === previous.type && value === previous.id) location = path;
            return value;
          });
          throw invalidMetadata(previous.type, location,
            `原绑定 ${previous.type}「${previous.name}」(${previous.id}) 已失效，请重新核实并预检。`, "KNOWLEDGE_IDENTITY_CHANGED");
        }
        return current;
      });
      return { input: request, bindings };
    }
    const input = structuredClone(request);
    const bindings = new Map<string, KnowledgeBinding>();
    const members = memberIds(request);
    mapReferences(input, (kind, value, path) => {
      const id = this.resolve(kind, value, path);
      if (members.has(kind + ":" + value) && id !== value) {
        throw invalidMetadata(kind, path, `「${value}」既是包内 ${kind} ID，又是已发布对象 ${id} 的名称。请用 id: 或 name: 消歧。`,
          "AMBIGUOUS_KNOWLEDGE_REFERENCE");
      }
      if (members.has(kind + ":" + id)) return id;
      const identity = this.identity(kind, id);
      if (identity) bindings.set(kind + ":" + id, identity);
      return id;
    });
    return { input, bindings: [...bindings.values()] };
  }

  display<T extends object>(value: T, snapshot?: ReadSnapshot) {
    const document = structuredClone(value);
    const diagnostics: { kind: NamedKind; source: string; code: string; path: string; relatedId: string; message: string }[] = [];
    mapReferences(document, (kind, id, path) => {
      const binding = this.identity(kind, id);
      const name = binding?.name;
      if (name && !this.#index(kind).byId.get(name)?.some(other => other.id !== id)) {
        return /^(?:id:|name:|@)/u.test(name) ? "name:" + name : name;
      }
      diagnostics.push({ kind, source: id, code: "UNRESOLVED_KNOWLEDGE_NAME", path, relatedId: id,
        message: `无法唯一显示 ${kind} ${id} 的名称，保留原 ID。请用 id:${id} 核实。` });
      return id;
    });
    snapshot?.originals.set(document, value as JsonObject);
    return { document, ...(diagnostics.length && { diagnostics }) };
  }
}

function memberIds(input: object) {
  const members = new Set<string>();
  for (const type of ["field", "metric"]) {
    const list = (input as JsonObject)[type + "s"];
    if (Array.isArray(list)) for (const member of list) {
      if (isPlainObject(member)) members.add(type + ":" + member.id);
    }
  }
  return members;
}

// Reconstruct only from the authenticated preflight result or the original
// batch receipt. Local IDs have already been allocated by the import tool.
export function restoreReferences<T extends object>(request: T, bindings: KnowledgeBinding[]): T {
  const input = structuredClone(request);
  const members = memberIds(request);
  mapReferences(input, (kind, value) => {
    if (members.has(kind + ":" + value)) return value;
    return boundId(kind, value, bindings);
  });
  return input;
}

export function boundId(kind: NamedKind, value: string, bindings: KnowledgeBinding[]) {
  if (value.startsWith("id:")) return value.slice(3);
  if (value.startsWith("@")) throw invalidMetadata(kind, "/candidate_ref", "请用原正式名称或 ID。", "INVALID_LOCAL_REFERENCE");
  const name = value.startsWith("name:") ? value.slice(5) : value;
  return bindings.find(item => item.type === kind && key(kind, item.name) === key(kind, name))?.id ?? value;
}

// Only enter reference-bearing structures. In particular, do not traverse
// evidence, literal values, aliases, descriptions or arbitrary JSON metadata.
const containers = new Set(["asset", "columns", "metric", "metrics", "calculation", "expression", "operands",
  "window", "order_by", "formula", "left", "right", "where", "conditions", "before", "proposal", "column_patch",
  "effective", "effective_where", "parents", "inherited", "binding"]);

export function mapReferences(node: unknown, resolve: Reference, path = ""): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => mapReferences(item, resolve, path + "/" + i));
    return;
  }
  if (!isPlainObject(node)) return;
  for (const [property, value] of Object.entries(node)) {
    const key = property === "metricId" ? "metric_id"
      : property === "documentId" && node.kind === "field" ? "field_id" : property;
    const at = path + "/" + key;
    const slot = (property === "before" || property === "after") && path.startsWith("/column_patch/") ? node.property : key;
    if (slot === "field_id" || slot === "metric_id" || slot === "atomic_metric_id") {
      if (typeof value === "string" && value) node[property] = resolve(slot === "field_id" ? "field" : "metric", value, at);
    } else if ((property === "partition_by" || property === "parent_metric_ids") && Array.isArray(value)) {
      node[property] = value.map((id, i) => typeof id === "string"
        ? resolve(property === "partition_by" ? "field" : "metric", id, at + "/" + i) : id);
    } else if (containers.has(property)) mapReferences(value, resolve, at);
  }
}
