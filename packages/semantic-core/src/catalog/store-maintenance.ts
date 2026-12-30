import { linkSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { validHistoryEdges } from "../changes/catalog-validation.ts";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import { isDeletionProposal, isMaintenanceRecord, locatorPaths, maintenanceTargetFile, openChangePaths, referencePaths, renamedAsset,
  type DeletionProposal,
  type MaintenanceBlocker, type MaintenanceInput, type MaintenancePreview, type MaintenanceRecord, type MaintenanceRequest,
} from "../changes/document-maintenance.ts";
import { resolveDocumentId } from "../changes/rename-chain.ts";
import { CHANGE_DOCUMENT_TYPES, type ChangeDocumentType, type ChangeEvidence, type ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import type { CatalogBaseline } from "./scan.ts";
import type { ReadIdentity } from "./knowledge-references.ts";
import { CatalogCore, type ApprovalEntry } from "./store-core.ts";
import {
  asChange, assistant, codeOf, fileVersion, invalidMetadata, knowledgeYaml, requireText, storageError, KnowledgeStorageError,
  type ProposalContext,
} from "./store-shared.ts";

function fileRevision(path: string): string | undefined {
  return fileVersion(path)?.revision;
}

/** Reference-safe delete and asset rename, staged through a hard link so recovery stays observable. */
export class MaintenanceStore {
  readonly #core: CatalogCore;

  constructor(core: CatalogCore) {
    this.#core = core;
  }

  previewMaintenance(request: MaintenanceRequest): MaintenancePreview {
    const { source, after, revision, blockers } = this.#prepareMaintenance(request);
    return { id: generateUlid(Date.now()), documentId: source.id, revision, blockers,
      ...(after ? { targetId: asString(after.id) } : {}) };
  }

  getMaintenance(id: string): MaintenanceRecord | DeletionProposal | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && (isMaintenanceRecord(record) || isDeletionProposal(record)) ? record : undefined;
  }

  submitDeletion(context: ProposalContext, sessionId: string, target: ReadIdentity, before: JsonObject,
    rationale: string, evidence: ChangeEvidence[]): DeletionProposal {
    const { type: kind, id } = target;
    const { source, revision, blockers } = this.#prepareMaintenance({ kind, documentId: id }, context.baseline);
    if (target.revision !== revision || !isDeepStrictEqual(source.document, before)) {
      throw invalidMetadata(source.source, "/read_ref", `对象 ${id} 已变化，请重新读取并核实删除依据。`, "MAINTENANCE_STALE");
    }
    this.#requireUnblocked(blockers);
    const record: DeletionProposal = {
      id: context.reservedId!, workflow: "document-maintenance", origin: "agent", proposer: assistant,
      document: { type: kind, id }, operation: "delete", status: "pending", dsh_session_id: sessionId,
      created_at: new Date(this.#core.nextChangeTime(context.changes.entries)).toISOString(),
      proposal_base: before, rationale, evidence,
      maintenance: { source_file: source.fileName, source_revision: revision },
    };
    return this.#core.acceptProposal(context, record, []);
  }

  checkDeletion(record: DeletionProposal, baseline: CatalogBaseline) {
    const { type: kind, id: documentId } = record.document;
    const { source, revision, blockers } = this.#prepareMaintenance({ kind, documentId }, baseline, record.id);
    if (source.fileName !== record.maintenance.source_file || revision !== record.maintenance.source_revision ||
        !isDeepStrictEqual(source.document, record.proposal_base)) {
      throw storageError(kind, source.source, "MAINTENANCE_STALE", `对象 ${documentId} 已变化，请核实后重新提案。`);
    }
    this.#requireUnblocked(blockers);
  }

  reviewDeletion(id: string, input: AssetCreationReviewInput, outcome: "approved" | "rejected") {
    return this.#core.withCatalogWrite(() => {
      const approval = this.#core.proposalContext();
      const entry = approval.changes.byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isDeletionProposal(record)) {
        throw storageError("change", this.#core.directory("change"), "MAINTENANCE_NOT_FOUND", "找不到删除提案。");
      }
      if (record.status !== "pending") {
        if (record.review?.outcome !== outcome) {
          throw storageError("change", entry.source, "MAINTENANCE_REVIEW_CONFLICT", "不能更改已保存的删除决定。");
        }
        return isMaintenanceRecord(record) ? this.#settleMaintenance(record, { ...entry, approval }) : record;
      }
      const review = this.#core.reviewDecision(input, entry.source, outcome, undefined, approval.changes.entries);
      if (outcome === "approved") return this.approveDeletion({ ...entry, approval }, record, review);
      const rejected: DeletionProposal = { ...record, status: "rejected", review };
      const write = this.#core.projection("change", entry.fileName, rejected, knowledgeYaml);
      this.#core.validateProjection(write, entry.source, undefined, undefined, approval.baseline);
      this.#core.publish(write, "replace");
      return rejected;
    });
  }

  approveDeletion(entry: ApprovalEntry, record: DeletionProposal, review: ChangeReview) {
    return this.#settleMaintenance({ ...record, status: "applying", review,
      apply: { before: record.proposal_base, after: {}, at: review.at } }, entry);
  }

  applyMaintenance(input: MaintenanceInput): MaintenanceRecord {
    const { id, by, target, reason, revision, kind, documentId } = this.#core.copy("change", input);
    const directory = this.#core.directory("change");
    requireText(by, directory, "/proposer", "MAINTENANCE_INPUT");
    if (kind !== "asset" && target !== undefined) {
      throw invalidMetadata(directory, "/target", "只有资产可以改名。", "MAINTENANCE_INPUT");
    }
    if (target === undefined || reason !== undefined) requireText(reason, directory, "/rationale", "MAINTENANCE_INPUT");
    return this.#core.withCatalogWrite(() => {
      const changes = this.#core.read("change");
      const entry = changes.byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isMaintenanceRecord(record) && record.origin === "human" && record.document.type === kind && record.apply.before.id === documentId &&
            record.proposer === by && record.maintenance.source_revision === revision && record.rationale === reason &&
            (target === undefined ? record.operation === "delete" : record.operation === "update" &&
              isDeepStrictEqual(renamedAsset(record.apply.before, target), record.apply.after))) {
          return this.#settleMaintenance(record, entry);
        }
        throw storageError("change", entry.source, "MAINTENANCE_ID_CONFLICT", "该请求 ID 已用于其他操作。");
      }
      const prepared = this.#prepareMaintenance({ kind, documentId, target });
      this.#requireUnblocked(prepared.blockers);
      if (prepared.revision !== revision) {
        throw storageError(kind, prepared.source.source, "MAINTENANCE_STALE", `对象 ${documentId} 已变化，请重新预览。`);
      }
      const at = new Date(this.#core.nextChangeTime(changes.entries)).toISOString();
      const record: MaintenanceRecord = {
        id, workflow: "document-maintenance", origin: "human", proposer: by,
        document: { type: kind, id: prepared.after ? asString(prepared.after.id) : documentId },
        operation: prepared.after ? "update" : "delete", status: "applying", created_at: at,
        ...(reason === undefined ? {} : { rationale: reason }),
        apply: { at, before: prepared.source.document, after: prepared.after ?? {} },
        maintenance: { source_file: prepared.source.fileName, source_revision: revision,
          ...(prepared.targetFile ? { target_file: prepared.targetFile } : {}) },
      };
      this.#core.validateDocument("change", record);
      return this.#settleMaintenance(record);
    });
  }

  resumeMaintenance(id: string): MaintenanceRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!record || !isMaintenanceRecord(record)) {
        throw storageError("change", this.#core.directory("change"), "MAINTENANCE_NOT_FOUND", `找不到操作 ${id}。`);
      }
      return this.#settleMaintenance(record, entry);
    });
  }

  #prepareMaintenance({ kind, documentId, target }: MaintenanceRequest, baseline?: CatalogBaseline, except?: string) {
    if (!CHANGE_DOCUMENT_TYPES.includes(kind) || (target !== undefined && kind !== "asset")) {
      throw invalidMetadata(this.#core.directory("change"), "/document/type", "对象类型不支持此操作。", "MAINTENANCE_INPUT");
    }
    const scan = this.#core.read(kind, baseline);
    const source = scan.byId.get(documentId)?.[0];
    if (!source) throw storageError(kind, this.#core.directory(kind), "MAINTENANCE_NOT_FOUND", `找不到对象 ${documentId}。`);
    const revision = fileRevision(source.source);
    if (!revision) throw storageError(kind, source.source, "MAINTENANCE_STALE", `对象 ${documentId} 的文件已变化。`);
    const after = target === undefined ? undefined : this.#core.validateDocument("asset", renamedAsset(source.document, target));
    const targetId = after && asString(after.id);
    const targetFile = after && maintenanceTargetFile(after, source.fileName);
    const blockers = this.#maintenanceBlockers(kind, documentId, targetId || undefined, except, baseline);
    if (targetId && targetFile) {
      for (const path of locatorPaths(source.document, targetId)) {
        blockers.push({ kind, id: source.id, source: source.source, path, code: "MAINTENANCE_REFERENCE",
          message: `该上游位置 ${targetId} 会在改名后引用资产自身。` });
      }
      const targetPath = join(this.#core.directory(kind), targetFile);
      const existing = scan.byId.get(targetId)?.[0];
      if (existing || fileRevision(targetPath) !== undefined) {
        blockers.push({ kind, id: targetId, source: existing?.source ?? targetPath, path: "/id",
          code: "MAINTENANCE_TARGET_OCCUPIED", message: `目标 ${targetId} 已被占用。` });
      }
    }
    return { source, revision, after, targetFile, blockers };
  }

  #maintenanceBlockers(kind: ChangeDocumentType, id: string, targetId?: string, except?: string, baseline?: CatalogBaseline): MaintenanceBlocker[] {
    const blockers: MaintenanceBlocker[] = [];
    const documents = new Map(CHANGE_DOCUMENT_TYPES.map((type) => [type, this.#core.read(type, baseline)]));
    for (const from of CHANGE_DOCUMENT_TYPES) {
      // A rename can briefly have both versions on disk. They are the same subject of the operation.
      for (const entry of documents.get(from)!.entries) {
        if (from === kind && (entry.id === id || entry.id === targetId)) continue;
        for (const path of referencePaths(from, entry.document, kind, id)) {
          blockers.push({ kind: from, id: entry.id, source: entry.source, path,
            code: "MAINTENANCE_REFERENCE", message: `${entry.id} 在 ${path} 引用了 ${id}。` });
        }
        if (from === "asset") for (const path of locatorPaths(entry.document, targetId)) {
          blockers.push({ kind: from, id: entry.id, source: entry.source, path, code: "MAINTENANCE_REFERENCE",
            message: `${entry.id} 的 ${path} 指向改名目标 ${targetId}。` });
        }
      }
    }
    const changes = this.#core.read("change", baseline).entries;
    const edges = validHistoryEdges(changes);
    for (const entry of changes) {
      if (entry.id === except) continue;
      const record = asChange(entry);
      const resolved = resolveDocumentId(edges, record.document.type, record.document.id, record.created_at, record.id);
      for (const path of openChangePaths(record, kind, id, targetId, resolved, this.#core.bundle)) {
        blockers.push({ kind: "change", id: entry.id, source: entry.source, path,
          code: "MAINTENANCE_OPEN_CHANGE", message: `请先处理未结束的变更 ${entry.id}。` });
      }
    }
    return blockers;
  }

  #requireUnblocked(blockers: MaintenanceBlocker[]): void {
    if (blockers.length) throw new KnowledgeStorageError(blockers.map(({ id, ...blocker }) => ({ ...blocker, relatedId: id })));
  }

  #settleMaintenance(record: MaintenanceRecord, entry?: ApprovalEntry): MaintenanceRecord {
    if (record.status === "applied") return record;
    const baseline = entry?.approval?.baseline;
    const approving = entry?.document.status === "pending";
    const kind = record.document.type;
    const { source_file, target_file, source_revision } = record.maintenance;
    const beforeId = asString(record.apply.before.id);
    const targetId = target_file ? record.document.id : undefined;
    const directory = this.#core.directory(kind);
    const source = join(directory, source_file);
    const target = target_file && join(directory, target_file);
    const staged = join(directory, ".maintenance-" + record.id);
    const snapshot = record.apply.after;
    const stagedWrite = target_file && this.#core.projection(kind, target_file, snapshot, knowledgeYaml);
    const conflict = (path: string, id: string) => new KnowledgeStorageError([{
      kind, source: path, path: "/id", relatedId: id, code: "MAINTENANCE_RECOVERY_CONFLICT",
      message: `对象 ${id} 的文件身份或内容与已保存的操作不符。`,
    }]);
    const scan = this.#core.read(kind, baseline);
    const liveSource = scan.byId.get(beforeId)?.[0];
    const liveTarget = targetId && scan.byId.get(targetId)?.[0];
    const revision = fileRevision(source);
    const installed = target && fileRevision(target);
    if ((revision !== undefined && (revision !== source_revision || liveSource?.fileName !== source_file ||
          !isDeepStrictEqual(liveSource?.document, record.apply.before))) || (revision === undefined && liveSource)) {
      throw conflict(liveSource?.source ?? source, beforeId);
    }
    const stage = fileVersion(staged);
    const stageRevision = stage?.revision;
    if (approving && (revision === undefined || stageRevision !== undefined)) throw conflict(source, beforeId);
    if (target && targetId) {
      if ((liveTarget && liveTarget.fileName !== target_file) || (installed !== undefined &&
          (!installed || installed !== stageRevision || !isDeepStrictEqual(liveTarget && liveTarget.document, snapshot)))) {
        throw conflict((liveTarget && liveTarget.source) || target, targetId);
      }
      if (revision === undefined && installed === undefined) throw conflict(source, beforeId);
    } else if ((stageRevision !== undefined && stageRevision !== source_revision) ||
        (revision === undefined && (!stage?.bytes || !isDeepStrictEqual(parse(stage.bytes.toString("utf8")), record.apply.before)))) {
      throw conflict(stageRevision === undefined ? source : staged, beforeId);
    }
    this.#requireUnblocked(this.#maintenanceBlockers(kind, beforeId, targetId, record.id, baseline));
    const fileName = entry?.fileName ?? record.id + ".yaml";
    const applied: MaintenanceRecord = { ...record, status: "applied" };
    const settled = this.#core.projection("change", fileName, applied, knowledgeYaml);
    this.#core.validateProjection(stagedWrite ? [stagedWrite, settled] : settled, source, { kind, fileName: source_file }, undefined, baseline);
    if (!entry || approving) {
      this.#core.publish(this.#core.projection("change", fileName, record, knowledgeYaml), entry ? "replace" : "create");
    }
    if (target && stagedWrite && installed === undefined) {
      if (stageRevision === undefined) publishYaml(staged, stagedWrite.text, "create");
      else if (!stageRevision || readFileSync(staged, "utf8") !== stagedWrite.text) throw conflict(staged, record.document.id);
      try {
        linkSync(staged, target);
      } catch (error) {
        if (codeOf(error) === "EEXIST") throw conflict(target, record.document.id);
        throw error;
      }
    }
    const requirePublishedTarget = () => {
      if (target && stagedWrite && (!fileRevision(staged) || fileRevision(target) !== fileRevision(staged) ||
          readFileSync(target, "utf8") !== stagedWrite.text)) throw conflict(target, record.document.id);
    };
    requirePublishedTarget();
    if (revision !== undefined) {
      if (fileRevision(source) !== source_revision) throw conflict(source, beforeId);
      if (!target && stageRevision === undefined) linkSync(source, staged);
      if (!target && fileRevision(staged) !== source_revision) throw conflict(staged, beforeId);
      unlinkSync(source);
    }
    requirePublishedTarget();
    this.#core.publish(settled, "replace");
    try { unlinkSync(staged); } catch { /* The settled record and published target are already durable. */ }
    return applied;
  }
}
