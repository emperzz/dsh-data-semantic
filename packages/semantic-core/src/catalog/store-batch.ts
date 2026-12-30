import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AssetUpdateActor } from "../changes/asset-update.ts";
import { importFingerprint } from "../changes/asset-import.ts";
import { bindProposal, namedKind, proposalName, restoreReferences, type AuthorizeTarget, type ReadIdentity } from "./knowledge-references.ts";
import type {
  AutoReviewPolicy, AutoReviewPolicyInput, ProposalBatchItem, ProposalBatchResult, ProposalDiagnostic, StoredProposalBatch,
} from "../changes/proposal-batch.ts";
import type { ChangeDocumentType, ChangeEvidence, ChangeRecord } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import type { CatalogEntry } from "./scan.ts";
import type { AssetCreationStore } from "./store-asset-creation.ts";
import type { AssetUpdateStore } from "./store-asset-update.ts";
import { CatalogCore } from "./store-core.ts";
import type { KnowledgeObjectStore } from "./store-knowledge-object.ts";
import type { MetricProposalStore } from "./store-metric-proposal.ts";
import type { MaintenanceStore } from "./store-maintenance.ts";
import {
  asChange, assistant, invalidMetadata, proposalDiagnostics, requireDirectory, requireText, storageError,
  KnowledgeStorageError, type CandidateResolver, type ProposalContext,
} from "./store-shared.ts";

const batchIdPattern = /^[a-f0-9]{64}$/u;
const proposalBatchLimit = 50;

function storedJson<T>(path: string): T | undefined {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error("Expected a regular file");
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw storageError("catalog", path, "STORAGE_WORKBENCH_STATE", "Cannot read workbench state", error);
  }
}

function retryableProposal(diagnostics: ProposalDiagnostic[]) {
  return diagnostics.some(({ code }) => code?.startsWith("STORAGE_") || code?.endsWith("_PENDING") ||
    code?.endsWith("_TARGET_MISSING") || code?.endsWith("_TARGET_EXISTS") || code?.endsWith("_BASE_CONFLICT") ||
    ["MAINTENANCE_REFERENCE", "MAINTENANCE_OPEN_CHANGE", "CANDIDATE_SESSION_UNAVAILABLE", "QUERY_SESSION_UNAVAILABLE", "QUERY_SOURCE_UNAVAILABLE", "QUERY_TOOL_UNAVAILABLE",
      "DUPLICATE_KNOWLEDGE", "CATALOG_BUSY", "CATALOG_MISSING_REFERENCE", "CATALOG_MISSING_FIELD", "CATALOG_MISSING_METRIC", "CHANGE_NOT_SETTLED",
      "CATALOG_LINEAGE_CYCLE", "DOMAIN_UNKNOWN_RELATED_CARD", "FIELD_DUPLICATE_NAME", "KNOWLEDGE_TARGET_CONFLICT", "METRIC_UNKNOWN_FIELD",
      "METRIC_UNKNOWN_METRIC", "METRIC_DEPENDENCY_INVALID", "METRIC_DEPENDENCY_CYCLE", "METRIC_DUPLICATE_NAME",
      "METRIC_DUPLICATE_DERIVATION"].includes(code ?? ""));
}

function normalizeBatchInput(value: unknown): unknown {
  // The persisted request and the request used for validation must have identical JSON semantics.
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined || typeof item === "function" || typeof item === "symbol" ||
        (typeof item === "number" && !Number.isFinite(item))) throw new Error("Expected a JSON value");
    return item;
  }));
}

function isPolicyInput(value: unknown): value is AutoReviewPolicyInput {
  return isPlainObject(value) && Object.keys(value).length === 1 && typeof value.enabled === "boolean";
}

function hasUserEvidence(input: JsonObject) {
  return Array.isArray(input.evidence) && input.evidence.some(item => item?.source === "user");
}

// Older direct requests did not distinguish an ordinary session from a builder.
function unmarkedUserEvidence(entry: StoredProposalBatch["entries"][number]) {
  return entry.requiresSession === undefined && !Object.hasOwn(entry.input, "candidate_ref") &&
    !Object.hasOwn(entry.input, "read_ref") && hasUserEvidence(entry.input);
}

export function batchTarget(input: JsonObject): Pick<ProposalBatchItem, "document" | "operation"> {
  const { kind, operation } = input;
  if (kind !== "asset" && kind !== "field" && kind !== "domain" && kind !== "metric") return {};
  if (operation !== "create" && operation !== "update" && operation !== "delete") return {};
  const doc = input[kind];
  const id = operation === "create" ? isPlainObject(doc) && doc.id : input[kind + "_id"];
  return typeof id === "string" && id.trim() ? { document: { type: kind, id }, operation } : {};
}

// Single submissions and independent entries use the same create/update payload.
export function proposalPayload(kind: ChangeDocumentType, operation: unknown, payload: JsonObject,
  invalid: (path: string, message: string) => Error) {
  const id = kind + "_id";
  const patch = kind === "asset" ? "proposal 或定向列补丁 column_patch" : "proposal";
  if (operation !== "create" && operation !== "update") {
    throw invalid("/operation", `${operation === undefined ? "缺少" : "无效的"} operation。新建用 create 和完整 ${kind}，更新用 update、${id} 和 ${patch}。`);
  }
  const allowed = operation === "create" ? [kind] : [id, "proposal", "before", ...(kind === "asset" ? ["column_patch"] : [])];
  const extra = Object.keys(payload).find(key => !allowed.includes(key));
  if (extra !== undefined) {
    const expected = operation === "create" ? `create 只传完整 ${kind}` : `update 需要 ${id} 和 ${patch}`;
    throw invalid("/" + extra.replace(/~/gu, "~0").replace(/\//gu, "~1"), `请移除此参数。${expected}。`);
  }
  if (operation === "create") {
    const document = payload[kind];
    if (!isPlainObject(document)) throw invalid("/" + kind, `create 需要完整的 ${kind} 对象。`);
    return { operation, document } as const;
  }
  const target = payload[id];
  if (typeof target !== "string" || !target.trim()) throw invalid("/" + id, `update 需要用 ${id} 指定已发布的目标 ID。`);
  const { proposal, column_patch } = payload;
  if (!isPlainObject(proposal) && (proposal !== undefined || column_patch === undefined)) {
    throw invalid("/proposal", `update 需要只含改动维度的对象补丁 ${patch}。`);
  }
  return { operation, target, proposal, column_patch, before: payload.before } as const;
}

export interface BatchSubmission {
  authorize?: AuthorizeTarget;
  restricted?: boolean;
  authorizeEntry?: (input: JsonObject) => void;
  checkCancelled?: () => void;
  /** Output only. Keep this call's decisions separate from the persisted batch and tool response. */
  approvals?: Map<string, ChangeRecord>;
}

export interface BatchDependencies {
  maintenance: MaintenanceStore;
  creations: AssetCreationStore;
  metrics: MetricProposalStore;
  knowledge: KnowledgeObjectStore;
  updates: AssetUpdateStore;
  reviewAutomatically: (record: ChangeRecord) => ChangeRecord;
}

/** Proposal batches, their receipts, and the auto review policy record. */
export class ProposalBatchStore {
  readonly #core: CatalogCore;
  readonly #deps: BatchDependencies;

  constructor(core: CatalogCore, deps: BatchDependencies) {
    this.#core = core;
    this.#deps = deps;
  }

  getAutoReviewPolicy(): AutoReviewPolicy {
    const path = join(this.#core.root, ".auto-review.json");
    const saved = storedJson<AutoReviewPolicy>(path);
    if (saved === undefined) return { enabled: false, version: null };
    const { version, configuredBy, configuredAt, ...scope } = saved ?? {};
    if (!isPolicyInput(scope) || typeof version !== "string" || !/^[0-9A-HJKMNP-TV-Z]{26}$/u.test(version) ||
        typeof configuredBy !== "string" || !configuredBy.trim() || typeof configuredAt !== "string" ||
        !Number.isFinite(Date.parse(configuredAt))) {
      throw storageError("catalog", path, "STORAGE_AUTO_REVIEW_POLICY", "自动审批策略记录无效。请备份并移走 .auto-review.json 后重新配置，默认关闭。");
    }
    return { enabled: scope.enabled, version, configuredBy, configuredAt };
  }

  saveAutoReviewPolicy(scope: unknown, version: string | null, actor: AssetUpdateActor): AutoReviewPolicy {
    const path = join(this.#core.root, ".auto-review.json");
    if (actor?.owner !== true || typeof actor.by !== "string" || !actor.by.trim()) {
      throw storageError("catalog", path, "AUTO_REVIEW_AUTHORIZATION", "只有所有者可配置自动审批。");
    }
    const input = this.#core.copy("change", scope);
    if (!isPolicyInput(input)) {
      throw invalidMetadata(path, "/", "自动审批设置需要有效的启用状态。", "AUTO_REVIEW_POLICY_INVALID");
    }
    return this.#core.withCatalogWrite(() => {
      if (this.getAutoReviewPolicy().version !== version) {
        throw storageError("catalog", path, "AUTO_REVIEW_POLICY_CONFLICT", "策略已变化，请重新读取后保存。");
      }
      const now = Date.now();
      const saved = { enabled: input.enabled, version: generateUlid(now), configuredBy: actor.by, configuredAt: new Date(now).toISOString() };
      publishYaml(path, JSON.stringify(saved), version === null ? "create" : "replace");
      return saved;
    });
  }

  submitProposalBatch(sessionId: string, requestId: string, entries: unknown[], evidenceChecks?: ProposalContext["evidenceChecks"],
    resolveCandidate?: CandidateResolver, scope: BatchSubmission = {}): ProposalBatchResult {
    const directory = join(this.#core.root, ".proposal-batches");
    const invalid = (path: string, message: string) => invalidMetadata(directory, path, message, "BATCH_METADATA");
    requireText(sessionId, directory, "/session", "BATCH_METADATA");
    if (typeof requestId !== "string" || !requestId.trim() || requestId.length > 128) {
      throw invalid("/batch_key", "请提供不超过 128 个字符的非空批次键。");
    }
    const input = this.#independentEntries(entries, directory);
    const id = createHash("sha256").update(JSON.stringify([sessionId, requestId])).digest("hex");
    return this.#core.withCatalogWrite(() => {
      mkdirSync(directory, { recursive: true });
      requireDirectory(directory, "change");
      const existing = this.#readBatch(id);
      if (existing) {
        const original = new Map(existing.entries.map(entry => [entry.key, entry.fingerprint]));
        if (existing.sessionId !== sessionId || existing.requestId !== requestId || original.size !== input.length ||
            input.some(entry => original.get(entry.key) !== importFingerprint(entry.input))) {
          throw storageError("change", directory, "BATCH_REQUEST_CONFLICT", "此批次键已绑定其他条目内容。");
        }
        return this.#processBatch(existing, undefined, undefined, evidenceChecks, resolveCandidate, scope);
      }
      const first = this.#core.proposalContext();
      const now = this.#core.nextChangeTime(first.changes.entries);
      const batch: StoredProposalBatch = { id, sessionId, requestId, createdAt: new Date(now).toISOString(),
        entries: input.map(entry => {
          const saved = { ...entry, fingerprint: importFingerprint(entry.input), changeId: generateUlid(now) };
          if (Object.hasOwn(entry.input, "candidate_ref")) return saved;
          // Pin direct inputs before the first item can rename a dependency or
          // the process can stop. Retries compare the original request above.
          try {
            if (Object.hasOwn(entry.input, "read_ref")) {
              // Resolve copied display names against the read before binding new
              // names. Keep the original request for event checks and replay.
              let resolved;
              try {
                resolved = resolveCandidate?.(entry.input);
              } catch (error) {
                // Pin new names even if the source event can only be checked on retry.
                if (!(error instanceof KnowledgeStorageError) ||
                    !error.diagnostics.some(d => "code" in d && d.code === "CANDIDATE_SESSION_UNAVAILABLE")) throw error;
              }
              return { ...saved, bindings: first.names.bind(resolved?.input ?? entry.input).bindings };
            }
            let requiresSession: boolean | undefined;
            const namedUpdate = namedKind(entry.input.kind) && entry.input.operation === "update";
            if (scope.restricted && (scope.authorizeEntry || namedUpdate)) requiresSession = true;
            else if (hasUserEvidence(entry.input)) requiresSession = !!evidenceChecks?.canCiteUser;
            return { ...saved, ...first.names.bind(entry.input), requiresSession };
          } catch (error) {
            if (!(error instanceof KnowledgeStorageError)) throw error;
            return { ...saved, failure: { diagnostics: proposalDiagnostics(error), retryable: false } };
          }
        }) };
      this.#writeBatch(batch, "create");
      return this.#processBatch(batch, undefined, first, evidenceChecks, resolveCandidate, scope);
    });
  }

  #independentEntries(entries: unknown, source: string) {
    const invalid = (path: string, message: string) => invalidMetadata(source, path, message, "BATCH_METADATA");
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > proposalBatchLimit) {
      throw invalid("/entries", "需提供 1 至 50 个条目。");
    }
    let normalized: unknown;
    try {
      normalized = normalizeBatchInput(entries);
    } catch {
      throw invalid("/entries", "批次条目必须使用 JSON 数据。");
    }
    if (!Array.isArray(normalized)) throw invalid("/entries", "批次条目必须是数组。");
    const keys = new Set<string>();
    return normalized.map((entry, index) => {
      if (!isPlainObject(entry) || typeof entry.key !== "string" || !entry.key.trim() ||
          entry.key.length > 128 || keys.has(entry.key)) {
        if (isPlainObject(entry) && entry.operation === "delete" && entry.read_ref === undefined && entry.key === undefined) {
          throw invalid("/entries/" + index + "/read_ref", "删除须提供完整读取的 read_ref，可用它作为默认 key。");
        }
        throw invalid("/entries/" + index + "/key", "每项须有批内唯一的非空 key，最多 128 个字符。");
      }
      keys.add(entry.key);
      return { key: entry.key, input: entry };
    });
  }

  validateKnowledgeProposalCandidate(input: JsonObject, includeCandidate = false, resolveRead?: CandidateResolver) {
    return this.#previewIndependentEntry(input, includeCandidate, resolveRead);
  }

  validateKnowledgeProposalBatch(entries: unknown, includeCandidate = false, resolveRead?: CandidateResolver) {
    const items = this.#independentEntries(entries, this.#core.directory("change"));
    let context: ProposalContext;
    try {
      context = this.#core.proposalContext();
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { items: items.map(({ key, input }) => ({ key, ...batchTarget(input), ok: false, diagnostics: error.diagnostics })) };
    }
    return { items: items.map(({ key, input }) => ({ key, ...this.#previewIndependentEntry(input, includeCandidate, resolveRead, context, key) })) };
  }

  #previewIndependentEntry(input: JsonObject, includeCandidate: boolean, resolveRead?: CandidateResolver, shared?: ProposalContext, key?: string) {
    let target = batchTarget(input);
    const preview: { candidate?: JsonObject } = {};
    try {
      const context: ProposalContext = { ...(shared ?? this.#core.proposalContext()), preview, warnings: [], bindings: [] };
      const resolved = input.read_ref !== undefined && resolveRead ? resolveRead(input) : undefined;
      input = bindProposal(context, resolved?.input ?? input, { read: resolved?.read });
      target = batchTarget(input);
      const record = this.#submitBatchEntry("candidate-preflight", input, context);
      if (key) shared?.comparison.remember(record, key);
      const generation = record.operation === "update" && !namedKind(record.document.type)
        ? context.names.generation(record.document) : undefined;
      return { ...target, document: record.document, ...(generation && { generation }), ...proposalName(record), bindings: context.bindings, ok: true, diagnostics: [],
        ...(context.warnings.length ? { warnings: context.warnings } : {}),
        ...(includeCandidate && preview.candidate ? { candidate: preview.candidate } : {}) };
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { ...target, ok: false, diagnostics: error.diagnostics, ...(error.warnings && { warnings: error.warnings }) };
    }
  }

  listProposalBatches(): ProposalBatchResult[] {
    const directory = join(this.#core.root, ".proposal-batches");
    if (!lstatSync(directory, { throwIfNoEntry: false })) return [];
    requireDirectory(directory, "change");
    const batches = readdirSync(directory).filter((file) => file.endsWith(".json") && batchIdPattern.test(file.slice(0, -5)))
      .map((file) => this.#readBatch(file.slice(0, -5))).filter((batch) => batch !== undefined);
    const records = this.#core.read("change").byId;
    return batches.map((batch) => this.#batchResult(batch, records))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  getProposalBatch(id: string): ProposalBatchResult | undefined {
    const batch = this.#readBatch(id);
    return batch && this.#batchResult(batch, this.#core.read("change").byId);
  }

  unmarkedUserSession(id: string, key: string) {
    const batch = this.#readBatch(id);
    const entry = batch?.entries.find(item => item.key === key);
    if (entry && !entry.accepted && entry.failure?.retryable !== false && unmarkedUserEvidence(entry)) return batch?.sessionId;
  }

  retryProposalBatchItem(id: string, key: string, verifiedSession?: string): ProposalBatchResult {
    return this.#core.withCatalogWrite(() => {
      const batch = this.#readBatch(id);
      if (!batch?.entries.some((entry) => entry.key === key)) {
        throw storageError("change", this.#core.root, "BATCH_NOT_FOUND", "找不到批次条目。");
      }
      return this.#processBatch(batch, { key, verifiedSession });
    });
  }

  #readBatch(id: string): StoredProposalBatch | undefined {
    if (!batchIdPattern.test(id)) return undefined;
    const directory = join(this.#core.root, ".proposal-batches");
    if (!lstatSync(directory, { throwIfNoEntry: false })) return undefined;
    requireDirectory(directory, "change");
    const path = join(directory, id + ".json");
    const batch = storedJson<StoredProposalBatch>(path);
    if (batch !== undefined && (batch?.id !== id || !Array.isArray(batch.entries))) {
      throw storageError("change", path, "STORAGE_PROPOSAL_BATCH", "批次记录无效。");
    }
    return batch;
  }

  #writeBatch(batch: StoredProposalBatch, operation: "create" | "replace") {
    publishYaml(join(this.#core.root, ".proposal-batches", batch.id + ".json"), JSON.stringify(batch), operation);
  }

  #batchResult(batch: StoredProposalBatch, records?: ReadonlyMap<string, CatalogEntry[]>,
    approvals?: ReadonlyMap<string, ChangeRecord>): ProposalBatchResult {
    const { entries, ...summary } = batch;
    const counts: ProposalBatchResult["counts"] = {};
    const items = entries.map((entry): ProposalBatchItem => {
      const stored = records?.get(entry.changeId)?.[0];
      const record = approvals?.get(entry.changeId) ?? (stored && asChange(stored));
      const warnings = entry.warnings?.length ? { warnings: entry.warnings } : {};
      if (record?.dsh_session_id === batch.sessionId && record.proposer === assistant &&
          (record.operation === "delete") === (entry.input.operation === "delete")) {
        const automatic = record.status === "applied" && record.review?.automatic;
        const diagnostics = entry.reviewDiagnostics ?? [];
        return { key: entry.key, status: automatic ? "automatic-applied" : record.status,
          changeId: record.id, document: record.document, operation: record.operation, retryable: false, ...proposalName(record),
          ...(entry.bindings?.length && { bindings: entry.bindings }),
          ...warnings,
          diagnostics: record.status === "pending" || record.status === "applying" ? diagnostics :
            automatic ? diagnostics.filter(issue => issue.code === "AUTO_REVIEW_CONFLICT") : [] };
      }
      const target = batchTarget(entry.input);
      if (entry.accepted || record) return { ...target, key: entry.key, status: "failed", retryable: false,
        diagnostics: [{ code: "BATCH_CHANGE_MISSING", message: "无法读取已受理的变更记录。" }] };
      return { ...target, ...warnings, key: entry.key, status: entry.failure ? "failed" : "unsubmitted",
        retryable: entry.failure?.retryable ?? true, diagnostics: entry.failure?.diagnostics ?? [] };
    });
    for (const { status } of items) counts[status] = (counts[status] ?? 0) + 1;
    return { ...summary, counts, items };
  }

  #processBatch(batch: StoredProposalBatch, retry?: { key: string; verifiedSession?: string }, first?: ProposalContext,
    evidenceChecks?: ProposalContext["evidenceChecks"],
    resolveCandidate?: CandidateResolver, { authorize, authorizeEntry, approvals, checkCancelled }: BatchSubmission = {}): ProposalBatchResult {
    const settled = new Map<string, ChangeRecord>();
    const replay = !first;
    let interruptedWrite = false;
    for (const entry of batch.entries) {
      if ((retry && retry.key !== entry.key) || entry.accepted || entry.failure?.retryable === false) continue;
      checkCancelled?.();
      const context = first ?? this.#core.proposalContext();
      first = undefined;
      const existing = context.changes.byId.get(entry.changeId)?.[0];
      if (existing) {
        // The proposal was published before its receipt. Its first decision, if any, is authoritative.
        entry.accepted = true;
        delete entry.failure;
        this.#writeBatch(batch, "replace");
        continue;
      }
      const saveWarnings = () => {
        if (context.warnings.length) entry.warnings = context.warnings;
        else delete entry.warnings;
      };
      let publishing = false;
      try {
        // Do not expand references on the web or before reconciling a lost receipt.
        let input = entry.input;
        if ((entry.requiresSession && !authorize) ||
            (retry && retry.verifiedSession !== batch.sessionId && unmarkedUserEvidence(entry))) {
          throw invalidMetadata(this.#core.directory("change"), "/entries",
            "请回到原执行会话核实授权和证据后重试。", "CANDIDATE_SESSION_UNAVAILABLE");
        }
        let pinned = entry.bindings;
        let deletion: ReadIdentity | undefined;
        if (Object.hasOwn(input, "candidate_ref") || Object.hasOwn(input, "read_ref")) {
          if (!resolveCandidate) throw invalidMetadata(this.#core.directory("change"), input.read_ref ? "/read_ref" : "/candidate_ref",
            "请回到原会话核实引用后重试。", "CANDIDATE_SESSION_UNAVAILABLE");
          const resolved = resolveCandidate(input);
          context.names.checkRead(resolved.read);
          if (input.operation === "delete" && input.read_ref) deletion = resolved.read?.[0];
          if (input.read_ref && pinned) {
            input = restoreReferences(resolved.input, pinned);
          } else {
            input = resolved.input;
            pinned = resolved.bindings;
          }
        }
        input = bindProposal(context, input, { pinned, authorize });
        // Keep the first spellings until acceptance. A failed retry after a
        // rename must still be able to restore the original patch next time.
        if (entry.input.candidate_ref) entry.bindings = context.bindings;
        const record = this.#submitBatchEntry(batch.sessionId, input, {
          ...context, evidenceChecks, reservedId: entry.changeId,
          beforePublish: () => {
            authorizeEntry?.(input);
            // After this boundary always finish the decision and its receipt.
            checkCancelled?.();
            publishing = true;
            // If the final receipt is interrupted, replay must not recompute warnings against the new catalog.
            if (!(entry.input.candidate_ref && entry.bindings?.length) && isDeepStrictEqual(entry.warnings ?? [], context.warnings)) return;
            saveWarnings();
            this.#writeBatch(batch, "replace");
          },
        }, deletion);
        if (entry.input.read_ref) entry.bindings = context.bindings;
        entry.accepted = true;
        delete entry.failure;
        if (record.id === entry.changeId) {
          const decision = this.#deps.reviewAutomatically(record);
          if (decision.status === "applied") settled.set(record.id, decision);
        }
      } catch (error) {
        // An aborted host check must not become a permanent item failure.
        if (!publishing) checkCancelled?.();
        if (publishing) interruptedWrite = true;
        const diagnostics = proposalDiagnostics(error);
        if (entry.accepted) entry.reviewDiagnostics = diagnostics;
        else {
          saveWarnings();
          entry.failure = { diagnostics, retryable: retryableProposal(diagnostics) };
        }
      }
      this.#writeBatch(batch, "replace");
    }
    // Replays and interrupted items need their actual state. Newly settled items
    // keep the original decision for the tool's independent publication check.
    for (const [id, record] of settled) approvals?.set(id, record);
    const unresolved = batch.entries.some(entry => (replay || entry.accepted) && !settled.has(entry.changeId));
    const records = interruptedWrite || unresolved ? this.#core.read("change").byId : undefined;
    return this.#batchResult(batch, records, settled);
  }

  #submitBatchEntry(sessionId: string, input: JsonObject, context: ProposalContext, deletion?: ReadIdentity): ChangeRecord {
    const { preview } = context;
    const { key, kind, operation, rationale, evidence, ...payload } = input;
    const source = this.#core.directory("change");
    const invalid = (path: string, message: string) => invalidMetadata(source, path, message, "BATCH_ITEM_INVALID");
    if (preview && (rationale !== undefined || evidence !== undefined)) {
      throw invalid(rationale !== undefined ? "/rationale" : "/evidence", "预检请移除 rationale 和 evidence，仅在正式提交时附上。");
    }
    const reason = preview ? "Candidate preflight" : rationale;
    if (operation === "delete") {
      const { before } = payload;
      if (preview || !deletion || deletion.type !== kind || !isPlainObject(before) || deletion.id !== before.id ||
          payload[deletion.type + "_id"] !== deletion.id) {
        throw invalid("/read_ref", "删除仅限正式批次，请用本会话的完整读取引用指定目标。");
      }
      requireText(reason, source, "/rationale", "BATCH_ITEM_INVALID");
      if (!Array.isArray(evidence) || !evidence.length) throw invalid("/evidence", "删除需要提供核实失效的证据。");
      return this.#deps.maintenance.submitDeletion(context, sessionId, deletion, before, reason, evidence);
    }
    if (kind !== "asset" && kind !== "field" && kind !== "domain" && kind !== "metric") {
      throw invalid("/kind", "请用 kind 指明 asset、field、domain 或 metric。");
    }
    const draft = proposalPayload(kind, operation, payload, invalid);
    if (typeof reason !== "string" || !reason.trim()) throw invalid("/rationale", "正式提交请用非空 rationale 说明改动理由。");
    const args = { rationale: reason, evidence: evidence as ChangeEvidence[] | undefined, proposer: assistant, dshSessionId: sessionId };
    if (draft.operation === "create") {
      if (kind === "asset") return this.#deps.creations.submitAssetCreation({ ...args, asset: draft.document }, context);
      if (kind === "metric") return this.#deps.metrics.submitMetricProposal({ ...args, operation: draft.operation, metric: draft.document }, context);
      return this.#deps.knowledge.submitKnowledgeProposal({ ...args, kind, ...draft }, context);
    }
    const { target, proposal, column_patch, before } = draft;
    if (kind === "asset") return this.#deps.updates.submitAssetUpdate({ ...args, assetId: target, proposal, before, columnPatch: column_patch }, undefined, context);
    if (kind === "metric") return this.#deps.metrics.submitMetricProposal({ ...args, operation: draft.operation, metricId: target, proposal, before }, context);
    return this.#deps.knowledge.submitKnowledgeProposal({ ...args, kind, operation: draft.operation, documentId: target, proposal, before }, context);
  }
}
