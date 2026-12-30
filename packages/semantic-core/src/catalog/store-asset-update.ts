import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { importFingerprint } from "../changes/asset-import.ts";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import {
  assetUpdateCandidate, changedAssetIdentity, isAssetEdit, isAssetUpdateProposal, sameAssetColumnOrder,
  type AssetEditInput, type AssetEditRecord, type AssetUpdateActor, type AssetUpdateApproval,
  type AssetUpdateDiagnostic, type AssetUpdateInput, type AssetUpdatePreflight, type AssetUpdateRecord,
} from "../changes/asset-update.ts";
import { columnInputIssue, parseColumnPatch, projectAssetColumns } from "../changes/column-patch.ts";
import { checkProposalKeys } from "../changes/proposal-keys.ts";
import type { ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import type { CatalogBaseline, CatalogEntry } from "./scan.ts";
import type { AssetCreationStore } from "./store-asset-creation.ts";
import { noChange } from "./proposal-comparison.ts";
import { CatalogCore, type ApprovalEntry, type AutomaticReviewSubmit } from "./store-core.ts";
import {
  asChange, assistant, invalidMetadata, knowledgeYaml, openProposalConflict, requireText, requireUnoccupiedPath, storageError,
  KnowledgeStorageError, requireUpdateBefore, type ProposalContext,
} from "./store-shared.ts";
import { inspectCatalog } from "./validate-catalog.ts";
import { bindProposal, type BoundProposal } from "./knowledge-references.ts";

function columnDiagnostics(source: string, conflicts: ReturnType<typeof projectAssetColumns>["conflicts"], submitting = false): AssetUpdateDiagnostic[] {
  return conflicts.map(conflict => {
    const { path, patchIndex, ...columnConflict } = conflict;
    const issue = submitting ? columnInputIssue(conflict) : {
      path, message: `列 ${columnConflict.name} 的属性 ${columnConflict.property} 已变化，或目标列缺失或重复。`,
    };
    return { kind: "asset", source, ...issue, columnConflict, code: "ASSET_UPDATE_COLUMN_CONFLICT" };
  });
}

function columnProposal(existing: CatalogEntry, patch: unknown): JsonObject {
  const parsed = parseColumnPatch(patch);
  if ("path" in parsed) throw invalidMetadata(existing.source, parsed.path, parsed.message, "CHANGE_INVALID_COLUMN_PATCH");
  const { candidate, conflicts } = projectAssetColumns(existing.document, parsed.changes);
  if (conflicts.length) throw new KnowledgeStorageError(columnDiagnostics(existing.source, conflicts, true));
  return { columns: candidate.columns };
}

function validateOpenAssetProposal(proposal: JsonObject, source: string): void {
  const issues = checkProposalKeys("asset", proposal);
  if (issues.length) {
    throw new KnowledgeStorageError(issues.map(({ code, key, message }) => ({
      kind: "change", source, code, path: "/proposal/" + key, message,
    })));
  }
}

export type AssetUpdateReference = { request: JsonObject; resolve: () => BoundProposal };

/** Asset update proposals, their preflight plan, review decisions and human edits. */
export class AssetUpdateStore {
  readonly #core: CatalogCore;
  readonly #creations: AssetCreationStore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, creations: AssetCreationStore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#creations = creations;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  getAssetUpdate(id: string): AssetUpdateRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetUpdateProposal(record) ? record : undefined;
  }

  submitAssetUpdate(input: Omit<AssetUpdateInput, "assetId"> & { assetId?: string }, owner?: { by: string; owner: true }, context?: ProposalContext,
    reference?: AssetUpdateReference): AssetUpdateRecord {
    const source = this.#core.directory("change");
    const code = "ASSET_UPDATE_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset update proposal", code);
    const { assetId: requested, proposal: inline, before, proposer, rationale, evidence, dshSessionId, columnPatch: columns, requestId, replaces, replacementBase } =
      this.#core.copy("change", input);
    if (!reference || requested !== undefined) requireText(requested, source, "/asset_id", code);
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    if (reference && (inline !== undefined || columns !== undefined || before !== undefined)) {
      throw invalidMetadata(source, "/candidate_ref", "candidate_ref 不能混入正文或补丁，请核对原预检。", "CANDIDATE_REFERENCE");
    }
    if (!reference && !isPlainObject(inline) && (inline !== undefined || columns === undefined)) {
      throw invalidMetadata(source, "/proposal", "请传资产更新补丁 proposal，或使用 column_patch 定向修改已有列属性。", code);
    }
    if (before !== undefined && columns !== undefined) {
      throw invalidMetadata(source, "/before", "定向列更新只在 column_patch 各项填写 before。", code);
    }
    if (requestId !== undefined) requireText(requestId, source, "/request_id", code);
    if (replaces !== undefined) {
      requireText(replaces, source, "/replaces", code);
      requireText(requestId, source, "/request_id", code);
    }

    return this.#core.writeProposal(context, (submission) => {
      const { baseline, changes, reservedId } = submission;
      const updates = changes.entries.map(asChange).filter(isAssetUpdateProposal);
      const fingerprint = requestId && importFingerprint({ ...input, reference: reference?.request });
      const previous = requestId === undefined ? undefined : updates.find((record) =>
        record.request_id === requestId && record.dsh_session_id === dshSessionId && record.proposer === proposer);
      if (previous) {
        // Reconcile the exact original intent before resolving any names or
        // session references against a potentially different catalog.
        if (previous.request_fingerprint !== fingerprint) {
          throw storageError("change", source, "ASSET_UPDATE_REQUEST_CONFLICT", "该提交标识已用于其他提案内容。");
        }
        return previous;
      }
      const candidateInput = reference?.resolve();
      const assetId = candidateInput ? candidateInput.input.asset_id : requested;
      requireText(assetId, source, "/asset_id", code);
      const resolved = candidateInput ? bindProposal(submission, candidateInput.input, { pinned: candidateInput.bindings, read: candidateInput.read })
        : context && !context.preview && !reservedId
          ? bindProposal(submission, { proposal: inline, before, column_patch: columns }) : undefined;
      const proposal = resolved ? resolved.proposal : inline;
      const columnPatch = resolved ? resolved.column_patch : columns;
      if (proposal !== undefined && !isPlainObject(proposal)) throw invalidMetadata(source, "/proposal", "Expected a patch", code);
      if (replaces !== undefined) {
        const [priorEntry, prior] = this.#requireAssetUpdate(replaces, changes.byId);
        this.#authorizeAssetUpdate(prior, owner ?? { by: proposer, sessionId: dshSessionId }, priorEntry.source);
        if (prior.document.id !== assetId || prior.status !== "pending") {
          throw storageError("change", priorEntry.source, "ASSET_UPDATE_REPLACEMENT_CONFLICT", "只能替代同一资产的待审提案。");
        }
      }
      const existing = this.#core.read("asset", baseline).byId.get(assetId)?.[0];
      if (!existing) {
        throw storageError("asset", this.#core.directory("asset"), "ASSET_UPDATE_TARGET_MISSING", `Asset "${assetId}" does not exist`);
      }
      if (replacementBase !== undefined && !isDeepStrictEqual(existing.document, replacementBase)) {
        throw storageError("asset", existing.source, "ASSET_UPDATE_BASE_CONFLICT", "替代基线已变化，请重新读取当前资产。");
      }
      const open = updates.find((record) => record.id !== replaces &&
        record.document.id === assetId && (record.status === "pending" || record.status === "applying"));
      if (open) throw openProposalConflict(open, existing.source, "ASSET_UPDATE_PENDING");
      if (columnPatch === undefined && proposal && !owner) {
        requireUpdateBefore(existing.source, existing.document, proposal, resolved ? resolved.before : before);
      }
      const now = this.#core.nextChangeTime(changes.entries);
      const record: AssetUpdateRecord = {
        id: reservedId ?? generateUlid(now), document: { type: "asset", id: assetId },
        operation: "update", status: "pending", origin: "agent", proposer, rationale,
        proposal: proposal ?? columnProposal(existing, columnPatch),
        proposal_base: existing.document, dsh_session_id: dshSessionId, created_at: new Date(now).toISOString(),
        ...(evidence === undefined ? {} : { evidence }),
        ...(columnPatch === undefined ? {} : { column_patch: columnPatch as AssetUpdateRecord["column_patch"] }),
        ...(requestId === undefined ? {} : { request_id: requestId, request_fingerprint: fingerprint }),
        ...(requestId && typeof reference?.request.candidate_ref === "string" ? { candidate_ref: reference.request.candidate_ref } : {}),
        ...(replaces === undefined ? {} : { replaces }),
      };
      const candidate = this.#core.validateDocument("asset", assetUpdateCandidate(record));
      const documentWrite = this.#core.projection("asset", existing.fileName, candidate, knowledgeYaml);
      return this.#core.acceptProposal(submission, record, documentWrite);
    });
  }

  submitAssistantAssetUpdate(input: Omit<AssetUpdateInput, "proposer" | "replacementBase" | "assetId"> & { assetId?: string }, evidenceChecks?: ProposalContext["evidenceChecks"],
    reference?: AssetUpdateReference) {
    return this.#submitForAutomaticReview((context) =>
      this.submitAssetUpdate({ ...input, proposer: assistant }, undefined, { ...context, evidenceChecks }, reference));
  }

  preflightAssetUpdate(id: string, candidate?: unknown, draftBase?: unknown): AssetUpdatePreflight {
    return this.#core.withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      this.requirePendingAssetUpdate(entry, record);
      return this.assetUpdatePlan(entry, record, this.#core.copy("asset", candidate), this.#core.copy("asset", draftBase));
    });
  }

  approveAssetUpdate(id: string, review: AssetUpdateApproval): AssetUpdateRecord {
    return this.#reviewAssetUpdate(id, review, "approved");
  }

  rejectAssetUpdate(id: string, review: AssetCreationReviewInput): AssetUpdateRecord {
    return this.#reviewAssetUpdate(id, review, "rejected");
  }

  withdrawAssetUpdate(id: string, actor: AssetUpdateActor, note?: string): AssetUpdateRecord {
    return this.#core.withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      this.#authorizeAssetUpdate(record, actor, entry.source);
      const review = this.#core.reviewDecision({ by: actor.by, note }, entry.source, "rejected", "ASSET_UPDATE_METADATA");
      const sessionId = actor.owner ? undefined : actor.sessionId;
      if (record.status === "withdrawn" && record.withdrawal?.session_id === sessionId &&
          record.withdrawal?.by === review.by && record.withdrawal?.note === review.note) return record;
      this.requirePendingAssetUpdate(entry, record);
      const withdrawn: AssetUpdateRecord = { ...record, status: "withdrawn", withdrawal: {
        by: review.by, at: review.at, ...(sessionId === undefined ? {} : { session_id: sessionId }),
        ...(note === undefined ? {} : { note }),
      } };
      const write = this.#core.projection("change", entry.fileName, withdrawn, knowledgeYaml);
      this.#core.validateProjection(write);
      this.#core.publish(write, "replace");
      return withdrawn;
    });
  }

  createAsset(input: Omit<AssetEditInput, "assetId" | "before">): AssetEditRecord {
    const source = this.#core.directory("change");
    const code = "ASSET_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request", code);
    const { id, after, by, note } = this.#core.copy("change", input);
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const candidate = this.#core.validateDocument("asset", after);
    const assetId = asString(candidate.id);

    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isAssetEdit(record) && record.operation === "create" && record.proposer === by &&
            record.rationale === note && isDeepStrictEqual(record.apply.after, candidate)) {
          return this.#continueAssetEdit(entry, record);
        }
        throw storageError("change", entry.source, "ASSET_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#core.nextChangeTime()).toISOString();
      const record: AssetEditRecord = {
        id, document: { type: "asset", id: assetId },
        operation: "create", origin: "human", workflow: "asset-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, after: candidate },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#core.validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#creations.publishAssetCreation(record, undefined, candidate);
    });
  }

  editAsset(input: AssetEditInput): AssetEditRecord {
    const source = this.#core.directory("change");
    const code = "ASSET_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset edit request", code);
    const { id, assetId, before, after, by, note } = this.#core.copy("change", input);
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const base = this.#core.validateDocument("asset", before);
    const candidate = this.#core.validateDocument("asset", after);
    const identity = base.id !== assetId ? "id" : changedAssetIdentity(base, candidate);
    if (identity) this.rejectAssetIdentity(identity);
    if (isDeepStrictEqual(base, candidate)) {
      throw storageError("asset", this.#core.directory("asset"), "ASSET_EDIT_NO_CHANGE", "The asset edit has no changes");
    }

    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isAssetEdit(record) && record.proposer === by && record.rationale === note &&
            record.document.id === assetId && isDeepStrictEqual(record.apply.before, base) &&
            isDeepStrictEqual(record.apply.after, candidate)) {
          return this.#continueAssetEdit(entry, record);
        }
        throw storageError("change", entry.source, "ASSET_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#core.nextChangeTime()).toISOString();
      const record: AssetEditRecord = {
        id, document: { type: "asset", id: assetId },
        operation: "update", origin: "human", workflow: "asset-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, before: base, after: candidate },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#core.validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#publishAssetUpdate(record, undefined, base, candidate);
    });
  }

  resumeAssetEdit(id: string): AssetEditRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetEdit(record)) {
        throw storageError("change", this.#core.directory("change"), "ASSET_EDIT_NOT_FOUND", `Asset edit "${id}" does not exist`);
      }
      return this.#continueAssetEdit(entry, record);
    });
  }

  #continueAssetEdit(entry: CatalogEntry, record: AssetEditRecord): AssetEditRecord {
    if (record.status === "applied") return record;
    const { at, after } = record.apply;
    if (record.operation === "update") return this.#publishAssetUpdate(record, entry, record.apply.before, after);
    if (at !== record.created_at || after.id !== record.document.id) {
      throw storageError("change", entry.source, "ASSET_CREATION_RECOVERY_CONFLICT",
        "The stored snapshot does not match the manual creation");
    }
    return this.#creations.publishAssetCreation(record, entry, this.#core.validateDocument("asset", after));
  }

  rejectAssetIdentity(identity: string): never {
    const source = this.#core.directory("asset");
    throw new KnowledgeStorageError([{
      kind: "asset", source, path: "/" + identity, code: "ASSET_UPDATE_IDENTITY",
      message: `Asset edits must preserve ${identity}`,
    }], undefined, source);
  }

  #requireAssetUpdate(id: string, byId = this.#core.read("change").byId): [CatalogEntry, AssetUpdateRecord] {
    const entry = byId.get(id)?.[0];
    const record = entry && asChange(entry);
    if (!entry || !record || !isAssetUpdateProposal(record)) {
      throw storageError("change", this.#core.directory("change"), "ASSET_UPDATE_NOT_FOUND", `Asset update "${id}" does not exist`);
    }
    return [entry, record];
  }

  requirePendingAssetUpdate(entry: CatalogEntry, record: AssetUpdateRecord): void {
    if (record.status !== "pending") {
      throw storageError("change", entry.source, "ASSET_UPDATE_REVIEW_CONFLICT",
        `当前状态 "${record.status}" 无法记录新的决定。`);
    }
  }

  #authorizeAssetUpdate(record: AssetUpdateRecord, actor: AssetUpdateActor, source: string): void {
    if (actor.owner !== true && actor.sessionId !== record.dsh_session_id) {
      throw storageError("change", source, "ASSET_UPDATE_AUTHORIZATION", "只能操作当前来源会话的提案。");
    }
  }

  assetUpdatePlan(entry: ApprovalEntry, record: AssetUpdateRecord, draft?: unknown, draftBase?: unknown,
    baseline: CatalogBaseline | undefined = entry.approval?.baseline): AssetUpdatePreflight {
    const existing = this.#core.read("asset", baseline).byId.get(record.document.id)?.[0];
    const before = existing?.document;
    const source = existing?.source ?? this.#core.directory("asset");
    let candidate = assetUpdateCandidate(record);
    const invalid = (diagnostics: readonly AssetUpdateDiagnostic[]): AssetUpdatePreflight => ({
      ok: false, candidate, before, candidateSource: source, diagnostics,
    });
    const issue = (path: string, code: string, message: string) =>
      invalid([{ kind: "asset", source, code, path, message }]);
    try {
      validateOpenAssetProposal(record.proposal, entry.source);
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return invalid(error.diagnostics);
    }
    if (!existing || !before || changedAssetIdentity(record.proposal_base, before) ||
        (!record.column_patch && !isDeepStrictEqual(before, record.proposal_base))) {
      return issue("/id", "ASSET_UPDATE_BASE_CONFLICT", "当前资产与提交基线不符。请检查差异，必要时替代该提案。");
    }
    if (record.column_patch) {
      const projected = projectAssetColumns(before, record.column_patch);
      candidate = projected.candidate;
      if (projected.conflicts.length) return invalid(columnDiagnostics(source, projected.conflicts));
    }
    const proposed = candidate;
    if (draft !== undefined) {
      if (record.column_patch && !isDeepStrictEqual(proposed, draftBase)) {
        return issue("/columns", "ASSET_UPDATE_DRAFT_CONFLICT", "候选编辑期间，实时资产投影已变化。请重新读取候选后编辑。");
      }
      const validation = validateCandidate("asset", draft, { bundle: this.#core.bundle, source });
      if (!validation.ok) return invalid(validation.diagnostics);
      if (!isPlainObject(draft)) return issue("/", "ASSET_UPDATE_METADATA", "审阅候选必须是完整资产。");
      candidate = draft;
    }
    const identity = changedAssetIdentity(before, candidate);
    if (identity) return issue("/" + identity, "ASSET_UPDATE_IDENTITY", `审阅必须保留资产身份 ${identity}。`);
    if (record.column_patch && !sameAssetColumnOrder(before, candidate)) {
      return issue("/columns", "ASSET_UPDATE_COLUMN_STRUCTURE", "定向列提案必须保持实时列名和顺序。");
    }
    const write = this.#core.projection("asset", existing.fileName, candidate, knowledgeYaml);
    candidate = parse(write.text) as JsonObject;
    const unchanged = noChange("asset", before, candidate, source);
    if (unchanged) return invalid([{ ...unchanged, path: record.column_patch ? "/columns" : "/" }]);
    const catalog: [KnowledgeKind, readonly CatalogEntry[]][] = [];
    const report = inspectCatalog(this.#core.root, this.#core.bundle, {
      writes: [write], baseline, onScan: (kind, entries) => catalog.push([kind, entries]),
    });
    if (!report.ok) return invalid(report.diagnostics);
    const hash = createHash("sha256").update(JSON.stringify([record.id, existing.fileName, before]));
    for (const [kind, entries] of catalog) {
      hash.update(JSON.stringify([kind, entries.map(({ fileName, document }) => [fileName, document])]));
    }
    return { ok: true, basis: hash.digest("hex"), candidate, before, candidateSource: source,
      edited: !isDeepStrictEqual(proposed, candidate), diagnostics: [] };
  }

  #reviewAssetUpdate(id: string, input: AssetUpdateApproval, outcome: "approved" | "rejected"): AssetUpdateRecord {
    return this.#core.withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") {
        if (!record.apply?.before) {
          throw storageError("change", entry.source, "ASSET_UPDATE_SNAPSHOT_MISMATCH", "缺少原批准快照。");
        }
        return this.#publishAssetUpdate(record, entry, record.apply.before, record.apply.after);
      }
      this.requirePendingAssetUpdate(entry, record);
      const review = this.#core.reviewDecision(input, entry.source, outcome, "ASSET_UPDATE_METADATA");
      if (outcome === "rejected") {
        const rejected: AssetUpdateRecord = { ...record, status: "rejected", review };
        const write = this.#core.projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }
      const plan = this.assetUpdatePlan(entry, record, this.#core.copy("asset", input.candidate), this.#core.copy("asset", input.draftBase));
      if (!plan.ok) {
        throw new KnowledgeStorageError(plan.diagnostics, undefined, plan.candidateSource);
      }
      if ((input.requireBasis || input.basis !== undefined || input.candidate !== undefined || record.column_patch) &&
          input.basis !== plan.basis) {
        throw new KnowledgeStorageError([{ kind: "asset", source: plan.candidateSource ?? entry.source,
          path: "/", code: "ASSET_UPDATE_PREFLIGHT_CONFLICT", message: "预检依据已过期，请重新预检候选。" }]);
      }
      return this.applyAssetUpdatePlan(entry, record, plan, review);
    });
  }

  applyAssetUpdatePlan(entry: ApprovalEntry, record: AssetUpdateRecord, plan: AssetUpdatePreflight, review: ChangeReview) {
    const { before, candidate: after } = plan;
    if (!plan.ok || !before || !after) {
      throw new KnowledgeStorageError(plan.diagnostics, undefined, plan.candidateSource);
    }
    const applying: AssetUpdateRecord = {
      ...record, status: "applying", review: plan.edited ? { ...review, outcome: "approved_with_edits" } : review,
      apply: { at: review.at, before, after },
    };
    return this.#publishAssetUpdate(applying, entry, before, after);
  }

  #publishAssetUpdate<T extends AssetEditRecord | AssetUpdateRecord>(
    applying: T, entry: ApprovalEntry | undefined, before: JsonObject, after: JsonObject,
  ): T {
    if (isAssetUpdateProposal(applying)) {
      validateOpenAssetProposal(applying.proposal, entry?.source ?? this.#core.directory("change"));
    }
    const id = applying.document.id;
    const continuing = entry?.document.status === "applying";
    const existing = this.#core.read("asset", entry?.approval?.baseline).byId.get(id)?.[0];
    const alreadyPublished = continuing && existing !== undefined && isDeepStrictEqual(existing.document, after);
    if (!existing || (!alreadyPublished && !isDeepStrictEqual(existing.document, before))) {
      throw storageError("asset", existing?.source ?? this.#core.directory("asset"),
        continuing ? "ASSET_UPDATE_RECOVERY_CONFLICT" : "ASSET_UPDATE_BASE_CONFLICT",
        `Current asset "${id}" does not match the ${continuing ? "stored snapshots" : "editing baseline"}`);
    }
    const write = alreadyPublished ? undefined : this.#core.projection("asset", existing.fileName, after, knowledgeYaml);
    return this.#core.settleDocumentChange(applying, entry, write, "replace", existing.source);
  }
}
