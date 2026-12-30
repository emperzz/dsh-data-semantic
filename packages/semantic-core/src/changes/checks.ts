import { isDeepStrictEqual } from "node:util";
import type { CatalogError, ValidationError } from "../api-types.ts";
import { isAssetImport, matchesAssetImportApproval, matchesImportDependencies } from "./asset-import.ts";
import { assetUpdateCandidate, changedAssetIdentity, isAssetEdit, isAssetUpdateProposal, sameAssetColumnOrder } from "./asset-update.ts";
import { columnInputIssue, projectAssetColumns, validColumnPatch } from "./column-patch.ts";
import { hasValidDeletionSnapshot } from "./deletion.ts";
import { isDeletionProposal, isMaintenanceRecord, maintenanceSnapshotMatches, maintenanceTargetFile } from "./document-maintenance.ts";
import { isLineageAttachment, lineageMemberMatches } from "./lineage-attachment.ts";
import {
  isKnowledgeEdit, isKnowledgeProposal, knowledgeProposalCandidate, matchesKnowledgeEditSnapshots,
  matchesKnowledgeProposalSnapshots,
} from "./knowledge-object.ts";
import { isMetricProposal, matchesMetricApproval, metricProposalCandidate } from "./metric-proposal.ts";
import { checkProposalKeys, TYPE_LABELS } from "./proposal-keys.ts";
import { isCanonicalIdFileName } from "../fs/file-names.ts";
import type { ChangeDocumentType, ChangeRecord } from "./types.ts";

interface ChangeCheckOptions {
  fileName?: string;
  documentExists: (
    type: ChangeDocumentType,
    id: string,
    referencedAt: string,
    referencedId: string,
    resolveRenames: boolean,
  ) => boolean;
  validateSnapshot: (
    type: ChangeDocumentType,
    document: Record<string, unknown>,
  ) => ValidationError[];
  hasLaterDeletion?: (record: ChangeRecord) => boolean;
}

export function changeRequiresExistingTarget(record: ChangeRecord): boolean {
  if (isKnowledgeProposal(record) && (record.status === "pending" || record.status === "rejected")) return false;
  if (record.status === "rejected" && isMetricProposal(record)) return false;
  if (isAssetUpdateProposal(record) && ["rejected", "withdrawn", "superseded"].includes(record.status)) return false;
  return record.operation !== "delete" &&
    (record.operation !== "create" || record.status === "applied");
}

/**
 * Catalog-level checks for a change record. Schema validation is expected to
 * run first; these checks add cross-file integrity and state rules.
 */
export function checkChange(
  record: ChangeRecord,
  options: ChangeCheckOptions,
): CatalogError[] {
  const errors: CatalogError[] = [];

  if (options.fileName && !isCanonicalIdFileName(options.fileName, record.id)) {
    errors.push({
      code: "CHANGE_ID_MISMATCH",
      path: "/id",
      message: `变更文件名必须为 "${record.id}.yaml"（当前 "${options.fileName}"）`,
    });
  }

  const documentRef = (record as { document?: unknown }).document;
  const type =
    typeof documentRef === "object" && documentRef !== null
      ? (documentRef as { type?: unknown }).type
      : undefined;
  const documentId =
    typeof documentRef === "object" && documentRef !== null
      ? (documentRef as { id?: unknown }).id
      : undefined;

  if (
    (type !== "asset" && type !== "field" && type !== "domain" && type !== "metric") ||
    typeof documentId !== "string" ||
    documentId.length === 0
  ) {
    // Schema validation already reports the missing/invalid document shape.
    return errors;
  }

  const operation = record.operation;
  if (
    operation === "create" &&
    record.status === "pending" &&
    !isKnowledgeProposal(record) &&
    !isAssetImport(record) &&
    options.documentExists(type, documentId, record.created_at, record.id, false)
  ) {
    errors.push({
      code: "CHANGE_TARGET_EXISTS",
      path: "/document/id",
      message: `create 提案的目标${TYPE_LABELS[type]} ${documentId} 已存在`,
      relatedId: documentId,
    });
  } else if (
    changeRequiresExistingTarget(record) &&
    !options.documentExists(
      type,
      documentId,
      record.created_at,
      record.id,
      true,
    ) &&
    !(
      record.status !== "pending" &&
      record.status !== "applying" &&
      options.hasLaterDeletion?.(record)
    )
  ) {
    errors.push({
      code: "CHANGE_UNKNOWN_DOCUMENT",
      path: "/document/id",
      message: `变更引用的${TYPE_LABELS[type]} ${documentId} 不存在`,
      relatedId: documentId,
    });
  }

  const proposalIssues = record.proposal && operation !== "delete" ? checkProposalKeys(type, record.proposal, operation) : [];
  for (const issue of proposalIssues) {
    errors.push({
      code: issue.code,
      path: `/proposal/${issue.key}`,
      message: issue.message,
    });
  }

  if (operation === "update" && record.review?.automatic && record.apply &&
      isDeepStrictEqual(record.apply.before, record.apply.after)) {
    errors.push({ code: "AUTO_REVIEW_NO_CHANGE", path: "/apply", message: "自动审批的更新必须有实际修改。" });
  }

  if (isMetricProposal(record)) {
    const candidate = metricProposalCandidate(record);
    for (const [path, snapshot] of [["/proposal", candidate], ["/proposal_base", record.proposal_base]] as const) {
      if (snapshot && (snapshot.id !== documentId || options.validateSnapshot("metric", snapshot).length)) {
        errors.push({ code: "METRIC_PROPOSAL_INVALID_SNAPSHOT", path, message: "指标定义无效或 ID 与提案目标不符。" });
      }
    }
    if (record.apply && !matchesMetricApproval(record, candidate)) {
      errors.push({
        code: "METRIC_PROPOSAL_SNAPSHOT_MISMATCH", path: "/apply", message: "审批快照与指标提案及审阅记录不符。",
      });
    }
  }

  if (isAssetUpdateProposal(record)) {
    const candidate = assetUpdateCandidate(record);
    if (candidate.id !== documentId || record.proposal_base.id !== documentId ||
        options.validateSnapshot("asset", candidate).length) {
      errors.push({ code: "ASSET_UPDATE_INVALID_SNAPSHOT", path: "/proposal", message: "资产候选无效或 ID 与提案目标不符。" });
    }
    const patch = record.column_patch;
    if (patch) {
      const submitted = projectAssetColumns(record.proposal_base, patch);
      if (submitted.conflicts.length) {
        errors.push({ code: "CHANGE_INVALID_COLUMN_PATCH", ...columnInputIssue(submitted.conflicts[0]) });
      } else if (!isDeepStrictEqual(submitted.candidate, candidate)) {
        errors.push({ code: "CHANGE_INVALID_COLUMN_PATCH", path: "/column_patch", message: "定向列修改与候选不一致。只改列属性请省略 proposal，结构或其他维度变化请用完整列清单并省略 column_patch。" });
      }
    }
    if (record.withdrawal?.session_id !== undefined && record.withdrawal.session_id !== record.dsh_session_id) {
      errors.push({ code: "ASSET_UPDATE_AUTHORIZATION", path: "/withdrawal/session_id", message: "撤回必须来自原提案会话。" });
    }
    if (record.apply) {
      const { before, after, at } = record.apply;
      const projected = patch && before ? projectAssetColumns(before, patch) : undefined;
      const proposed = projected?.candidate ?? candidate;
      const edited = record.review?.outcome === "approved_with_edits";
      if (!before || record.review?.at !== at || before.id !== documentId || after.id !== documentId ||
          (patch ? projected?.conflicts.length || changedAssetIdentity(record.proposal_base, before) ||
            !sameAssetColumnOrder(before, after)
            : !isDeepStrictEqual(before, record.proposal_base)) ||
          changedAssetIdentity(before, after) || isDeepStrictEqual(proposed, after) === edited ||
          isDeepStrictEqual(before, after)) {
        errors.push({ code: "ASSET_UPDATE_SNAPSHOT_MISMATCH", path: "/apply", message: "审批快照与资产提案及审阅记录不符。" });
      }
    }
  }

  if (isAssetEdit(record) && (record.apply.at !== record.created_at ||
      record.apply.after.id !== documentId || (record.operation === "update" &&
        (record.apply.before.id !== documentId || changedAssetIdentity(record.apply.before, record.apply.after) ||
          isDeepStrictEqual(record.apply.before, record.apply.after))))) {
    errors.push({ code: "ASSET_EDIT_SNAPSHOT_MISMATCH", path: "/apply", message: "人工编辑快照与资产目标或编辑记录不符。" });
  }

  if (isKnowledgeProposal(record)) {
    if (record.proposal_base && record.proposal_base.id !== documentId) {
      errors.push({ code: "KNOWLEDGE_PROPOSAL_INVALID_BASE", path: "/proposal_base/id", message: "基线 ID 与提案目标不符。" });
    }
    const candidate = knowledgeProposalCandidate(record);
    if (candidate.id !== documentId || options.validateSnapshot(type, candidate).length) {
      errors.push({ code: "KNOWLEDGE_PROPOSAL_INVALID_CANDIDATE", path: "/proposal", message: "候选无效或 ID 与提案目标不符。" });
    }
    if (record.apply && !matchesKnowledgeProposalSnapshots(record, record.apply)) {
      errors.push({ code: "KNOWLEDGE_PROPOSAL_SNAPSHOT_MISMATCH", path: "/apply", message: "审批快照与提案或审阅记录不符。" });
    }
  }

  if (isKnowledgeEdit(record) && !matchesKnowledgeEditSnapshots(record)) {
    errors.push({ code: "KNOWLEDGE_EDIT_SNAPSHOT_MISMATCH", path: "/apply", message: "人工编辑快照与目标或编辑记录不符。" });
  }

  if (isDeletionProposal(record) && !record.apply && (record.proposal_base.id !== documentId ||
      options.validateSnapshot(type, record.proposal_base).length)) {
    errors.push({ code: "MAINTENANCE_SNAPSHOT_MISMATCH", path: "/proposal_base", message: "删除基线无效或与目标不符。" });
  }
  if (isMaintenanceRecord(record) && (!maintenanceSnapshotMatches(record) ||
      options.validateSnapshot(type, record.apply.before).length)) {
    errors.push({ code: "MAINTENANCE_SNAPSHOT_MISMATCH", path: "/apply", message: "操作快照与目标或原始意图不符。" });
  }
  if (isMaintenanceRecord(record) && record.operation === "update" && record.maintenance.target_file !==
      maintenanceTargetFile(record.apply.after, record.maintenance.source_file)) {
    errors.push({ code: "MAINTENANCE_TARGET_PATH", path: "/maintenance/target_file", message: "改名目标文件名与保存的快照不符。" });
  }

  if (isLineageAttachment(record)) {
    const ids = new Set([documentId]);
    const files = new Set([record.lineage_attachment.upstream_file]);
    for (const [index, member] of record.lineage_attachment.members.entries()) {
      const path = `/lineage_attachment/members/${index}`;
      if (ids.has(member.id) || files.has(member.file) || !lineageMemberMatches(member, documentId)) {
        errors.push({ code: "LINEAGE_SNAPSHOT_MISMATCH", path, relatedId: member.id,
          message: "挂载快照、路径或成员身份与首次确认不符。" });
      }
      ids.add(member.id);
      files.add(member.file);
      const related = { ...record, document: { ...record.document, id: member.id } };
      if (record.status === "applied" && !options.documentExists("asset", member.id, record.created_at, record.id, true) &&
          !options.hasLaterDeletion?.(related)) {
        errors.push({ code: "CHANGE_UNKNOWN_DOCUMENT", path: path + "/id", relatedId: member.id,
          message: `挂载下游 ${member.id} 不存在。` });
      }
    }
  }

  if (record.status === "applying") {
    errors.push({
      code: "CHANGE_NOT_SETTLED",
      path: "/status",
      message: `变更 ${record.id} 仍处于 applying，需要先恢复或结算`,
    });
  }

  if (record.column_patch !== undefined && !validColumnPatch(record.proposal, record.column_patch)) {
    errors.push({
      code: "CHANGE_INVALID_COLUMN_PATCH",
      path: "/column_patch",
      message: `变更 ${record.id} 的列修改目标重复或与提案列清单不一致`,
    });
  }

  if (operation === "delete" && record.apply) {
    if (!hasValidDeletionSnapshot(record, options.validateSnapshot)) {
      errors.push({
        code: "CHANGE_BEFORE_INVALID",
        path: "/apply/before",
        message: `删除变更 ${record.id} 的 before 快照无效或目标不匹配`,
      });
    }
  } else if (record.status === "applied" && record.apply) {
    const schemaErrors = options.validateSnapshot(type, record.apply.after);
    if (schemaErrors.length > 0) {
      errors.push({
        code: "CHANGE_AFTER_INVALID",
        path: "/apply/after",
        message: `变更 ${record.id} 的 after 快照不合法：${schemaErrors[0]?.message ?? "schema error"}`,
      });
    }
  }

  if (isAssetImport(record)) {
    if (record.proposal.id !== documentId ||
        !matchesImportDependencies(record.proposal, record.import_fields, record.import_metrics, record.import_dependencies)) {
      errors.push({ code: "ASSET_IMPORT_INVALID_MEMBERS", path: "/import_fields",
        message: "联合包的成员、依赖或资产 ID 与提案不符。" });
    }
    if ((record.status === "applying" || record.status === "applied") && !matchesAssetImportApproval(record)) {
      errors.push({ code: "ASSET_IMPORT_RECOVERY_CONFLICT", path: "/apply", message: "批准快照与联合包或原决定不符。" });
    }
    if (record.status === "applied") {
      for (const type of ["field", "metric"] as const) {
        const key = type === "field" ? "fields_after" : "metrics_after";
        for (const [index, item] of (record.apply?.[key] ?? []).entries()) {
          const id = String(item.id);
          const member = { ...record, document: { type, id } };
          if (!options.documentExists(type, id, record.created_at, record.id, true) && !options.hasLaterDeletion?.(member)) {
            errors.push({ code: "CHANGE_UNKNOWN_DOCUMENT", path: `/apply/${key}/${index}/id`, relatedId: id,
              message: `已批准的${TYPE_LABELS[type]} ${id} 不存在` });
          }
        }
      }
    }
  }

  return errors;
}
