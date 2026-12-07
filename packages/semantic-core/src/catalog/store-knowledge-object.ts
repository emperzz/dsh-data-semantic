import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import {
  isKnowledgeEdit, isKnowledgeProposal, KNOWLEDGE_OBJECT_KINDS, knowledgeProposalCandidate, matchesKnowledgeEditSnapshots,
  matchesKnowledgeProposalSnapshots,
  type KnowledgeEditInput, type KnowledgeEditRecord, type KnowledgeObjectKind,
  type KnowledgeProposalInput, type KnowledgeProposalKind, type KnowledgeProposalRecord,
} from "../changes/knowledge-object.ts";
import { checkProposalKeys } from "../changes/proposal-keys.ts";
import type { ChangeOperation, ChangeRecord, ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import type { CatalogEntry, CatalogWrite } from "./scan.ts";
import { CatalogCore, type AutomaticReviewSubmit } from "./store-core.ts";
import type { MetricProposalStore } from "./store-metric-proposal.ts";
import {
  asChange, assistant, fileNameFor, invalidMetadata, knowledgeYaml, requireText, requireUnoccupiedPath, storageError,
  KnowledgeStorageError, type ProposalPreview,
} from "./store-shared.ts";

function isAppliedAssetMetricImport(record: ChangeRecord): record is ChangeRecord & {
  operation: "create"; status: "applied";
} {
  return record.document.type === "asset" && record.operation === "create" && record.status === "applied" &&
    Boolean(record.apply?.metrics_after?.length);
}

/** Knowledge object proposals and human edits, including their recovery paths. */
export class KnowledgeObjectStore {
  readonly #core: CatalogCore;
  readonly #metrics: MetricProposalStore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, metrics: MetricProposalStore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#metrics = metrics;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  getKnowledgeProposal(kind: KnowledgeProposalKind, id: string): KnowledgeProposalRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isKnowledgeProposal(record) && record.document.type === kind ? record : undefined;
  }

  getKnowledgeEdit(id: string): KnowledgeEditRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isKnowledgeEdit(record) ? record : undefined;
  }

  getAppliedAssetMetricImport(id: string): ChangeRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAppliedAssetMetricImport(record) ? record : undefined;
  }

  submitKnowledgeProposal(input: KnowledgeProposalInput, reservedId?: string, preview?: ProposalPreview): KnowledgeProposalRecord {
    const source = this.#core.directory("change");
    const code = "KNOWLEDGE_PROPOSAL_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a knowledge proposal", code);
    const draft = this.#core.copy("change", input);
    const { kind, operation, proposer, rationale, evidence, dshSessionId } = draft;
    if (kind !== "field" && kind !== "domain") throw invalidMetadata(source, "/document/type", "Expected field or domain", code);
    if (operation !== "create" && operation !== "update") throw invalidMetadata(source, "/operation", "Expected create or update", code);
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    const proposal = operation === "create" ? this.#core.validateDocument(kind, draft.document) : draft.proposal;
    if (!isPlainObject(proposal) || !Object.keys(proposal).length) {
      throw invalidMetadata(source, "/proposal", "Expected a non-empty proposal", code);
    }
    const target = operation === "create" ? proposal.id : draft.documentId;
    requireText(target, source, "/document/id", code);
    const issues = checkProposalKeys(kind, proposal, operation);
    if (issues.length) throw new KnowledgeStorageError(issues.map(({ code, key, message }) => ({
      kind: "change", source, code, path: "/proposal/" + key, message,
    })));

    return this.#core.writeProposal(reservedId, () => {
      const changes = this.#core.read("change", preview?.baseline);
      if (changes.entries.map(asChange).some((record) => isKnowledgeProposal(record) &&
          record.document.type === kind && record.document.id === target &&
          (record.status === "pending" || record.status === "applying"))) {
        throw storageError("change", source, "KNOWLEDGE_PROPOSAL_PENDING", `"${target}" already has an open proposal`);
      }
      const existing = this.#core.read(kind, preview?.baseline).byId.get(target)?.[0];
      if (operation === "update" && !existing) {
        throw this.#knowledgeConflict(kind, "KNOWLEDGE_BASE_CONFLICT", "The proposal target does not exist");
      }
      const now = this.#core.nextChangeTime(changes.entries);
      const common = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), document: { type: kind, id: target },
        workflow: "knowledge-proposal", status: "pending", origin: "agent", proposer, rationale, proposal,
        dsh_session_id: dshSessionId, ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(),
      } as const;
      const record: KnowledgeProposalRecord = operation === "update" && existing
        ? { ...common, operation, proposal_base: existing.document }
        : { ...common, operation: "create" };
      const candidate = this.#core.validateDocument(kind, knowledgeProposalCandidate(record));
      const documentWrite = this.#knowledgeDocumentWrite(kind, target, operation, record.proposal_base, candidate, false, preview?.baseline);
      if (documentWrite) this.#core.verifyProposalProjection(documentWrite, preview);
      const changeWrite = this.#core.projection("change", record.id + ".yaml", record, knowledgeYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#core.verifyProposalProjection(changeWrite, preview);
      if (preview) preview.candidate = documentWrite ? parse(documentWrite.text) as JsonObject : candidate;
      else this.#core.publish(changeWrite, "create");
      return record;
    }, preview);
  }

  submitAssistantKnowledgeProposal(input: KnowledgeProposalInput) {
    return this.#submitForAutomaticReview((id) => this.submitKnowledgeProposal({ ...input, proposer: assistant }, id));
  }

  reviewKnowledgeProposal(kind: KnowledgeProposalKind, id: string, input: AssetCreationReviewInput,
    outcome: "approved" | "rejected"): KnowledgeProposalRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isKnowledgeProposal(record) || record.document.type !== kind) {
        throw storageError("change", this.#core.directory("change"), "KNOWLEDGE_PROPOSAL_NOT_FOUND", `Proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status !== "pending" && !(record.status === "applying" && outcome === "approved")) {
        throw storageError("change", entry.source, "KNOWLEDGE_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      if (record.status === "applying") {
        if (!record.apply || !matchesKnowledgeProposalSnapshots(record, record.apply)) {
          throw storageError("change", entry.source, "KNOWLEDGE_RECOVERY_CONFLICT", "Stored approval does not match the proposal");
        }
        return this.#publishKnowledgeChange(record, entry, record.apply);
      }
      const review = this.#core.reviewDecision(input, entry.source, outcome, "KNOWLEDGE_PROPOSAL_METADATA");
      if (outcome === "rejected") {
        const rejected: KnowledgeProposalRecord = { ...record, status: "rejected", review };
        const write = this.#core.projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }
      return this.applyKnowledgeProposal(entry, record, review);
    });
  }

  applyKnowledgeProposal(entry: CatalogEntry, record: KnowledgeProposalRecord, review: ChangeReview): KnowledgeProposalRecord {
    const candidate = knowledgeProposalCandidate(record);
    this.#metrics.checkAutomaticUpdate(entry, record, review, candidate);
    const apply = { at: review.at, after: candidate,
      ...(record.operation === "update" ? { before: record.proposal_base } : {}) };
    return this.#publishKnowledgeChange({ ...record, status: "applying", review, apply }, entry, apply);
  }

  validateKnowledgeDraft(kind: KnowledgeObjectKind, documentId: string, after: unknown, before?: unknown): void {
    const candidate = this.#core.validateDocument(kind, after);
    const base = before === undefined ? undefined : this.#core.validateDocument(kind, before);
    const write = this.#knowledgeDocumentWrite(kind, documentId, base ? "update" : "create", base, candidate);
    if (write) this.#core.validateProjection(write);
  }

  editKnowledgeObject(input: KnowledgeEditInput): KnowledgeEditRecord {
    const source = this.#core.directory("change");
    const code = "KNOWLEDGE_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a knowledge edit", code);
    const { kind, id, documentId, before, after, by, note } = this.#core.copy("change", input);
    if (!KNOWLEDGE_OBJECT_KINDS.includes(kind)) {
      throw invalidMetadata(source, "/document/type", "Expected field, domain or metric", code);
    }
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const base = before === undefined ? undefined : this.#core.validateDocument(kind, before);
    const candidate = this.#core.validateDocument(kind, after);
    if (base && isDeepStrictEqual(base, candidate)) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_EDIT_NO_CHANGE", "The edit has no changes");
    }
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isKnowledgeEdit(record) && record.document.type === kind && record.document.id === documentId &&
            record.proposer === by && record.rationale === note && isDeepStrictEqual(record.apply.before, base) &&
            isDeepStrictEqual(record.apply.after, candidate)) return this.#continueKnowledgeEdit(entry, record);
        throw storageError("change", entry.source, "KNOWLEDGE_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#core.nextChangeTime()).toISOString();
      const record: KnowledgeEditRecord = {
        schema_version: "1.0", id, document: { type: kind, id: documentId },
        operation: base ? "update" : "create", origin: "human", workflow: "knowledge-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, after: candidate, ...(base ? { before: base } : {}) },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#core.validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#publishKnowledgeChange(record, undefined, record.apply);
    });
  }

  resumeKnowledgeEdit(kind: KnowledgeObjectKind, id: string): KnowledgeEditRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isKnowledgeEdit(record) || record.document.type !== kind) {
        throw storageError("change", this.#core.directory("change"), "KNOWLEDGE_EDIT_NOT_FOUND", `Edit "${id}" does not exist`);
      }
      return this.#continueKnowledgeEdit(entry, record);
    });
  }

  #continueKnowledgeEdit(entry: CatalogEntry, record: KnowledgeEditRecord): KnowledgeEditRecord {
    if (!matchesKnowledgeEditSnapshots(record)) {
      throw storageError("change", entry.source, "KNOWLEDGE_RECOVERY_CONFLICT", "Stored snapshots do not match the edit");
    }
    return record.status === "applied" ? record : this.#publishKnowledgeChange(record, entry, record.apply);
  }

  #publishKnowledgeChange<T extends KnowledgeProposalRecord | KnowledgeEditRecord>(
    applying: T, entry: CatalogEntry | undefined, snapshots: NonNullable<ChangeRecord["apply"]>,
  ): T {
    const { type: kind, id } = applying.document;
    const candidate = this.#core.validateDocument(kind, snapshots.after);
    const write = this.#knowledgeDocumentWrite(kind, id, applying.operation, snapshots.before, candidate,
      entry?.document.status === "applying");
    return this.#core.settleDocumentChange(applying, entry, write, applying.operation === "create" ? "create" : "replace",
      write ? undefined : this.#core.read(kind).byId.get(id)?.[0]?.source);
  }

  #knowledgeDocumentWrite(kind: KnowledgeObjectKind, id: string, operation: ChangeOperation,
    before: JsonObject | undefined, after: JsonObject, continuing = false, baseline?: ProposalPreview["baseline"]): CatalogWrite | undefined {
    if (after.id !== id || (before && before.id !== id)) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_IDENTITY", "The document ID must remain stable");
    }
    if (before && before.schema_version !== after.schema_version) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_IDENTITY", "The schema version must remain stable", undefined, "/schema_version");
    }
    const existing = this.#core.read(kind, baseline).byId.get(id)?.[0];
    const fileName = existing?.fileName ?? fileNameFor(kind, id, after);
    if (continuing && existing && (operation === "update" || fileName === fileNameFor(kind, id, after)) &&
        isDeepStrictEqual(existing.document, after)) return undefined;

    if (operation === "create") {
      if (existing) throw this.#knowledgeConflict(kind, continuing ? "KNOWLEDGE_RECOVERY_CONFLICT" : "KNOWLEDGE_TARGET_CONFLICT",
        `"${id}" already exists`, existing.source);
      this.#core.requireProposalTargetAvailable(kind, fileName, baseline);
    } else if (!existing || !isDeepStrictEqual(existing.document, before)) {
      throw this.#knowledgeConflict(kind, continuing ? "KNOWLEDGE_RECOVERY_CONFLICT" : "KNOWLEDGE_BASE_CONFLICT",
        `Current document "${id}" does not match the stored baseline`, existing?.source);
    }
    return this.#core.projection(kind, fileName, after, knowledgeYaml);
  }

  #knowledgeConflict(kind: KnowledgeObjectKind, code: string, message: string, source = this.#core.directory(kind), path = "/id") {
    return new KnowledgeStorageError([{ kind, source, code, path, message }], undefined, source);
  }
}
