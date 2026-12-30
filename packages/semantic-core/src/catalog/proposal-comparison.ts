import { isDeepStrictEqual } from "node:util";
import { importMembers, isAssetImport } from "../changes/asset-import.ts";
import { assetUpdateCandidate, isAssetUpdateProposal } from "../changes/asset-update.ts";
import { projectAssetColumns } from "../changes/column-patch.ts";
import { isKnowledgeProposal, knowledgeProposalCandidate } from "../changes/knowledge-object.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import { isMetricProposal, metricProposalCandidate } from "../changes/metric-proposal.ts";
import type { ProposalWarning } from "../changes/proposal-batch.ts";
import type { ChangeDocumentType, ChangeRecord } from "../changes/types.ts";
import type { JsonObject } from "../document.ts";
import { proposalSimilarity, proposalText } from "./proposal-similarity.ts";
import type { CatalogEntry, scanDocuments } from "./scan.ts";
import { asChange } from "./store-shared.ts";
import type { CatalogRuleDiagnostic } from "./types.ts";

type Kind = ChangeDocumentType;
const warningLimit = 3;
type Member = { kind: Kind; document: JsonObject };
type Reference = {
  id: string;
  status: "published" | "pending" | "applying" | "batch";
  changeId?: string;
  key?: string;
  definition: JsonObject;
  text?: string[];
};

export function changeCandidate(change: ChangeRecord) {
  if (change.operation === "delete") return;
  return change.apply?.after ?? (isAssetUpdateProposal(change) ? assetUpdateCandidate(change) :
    isMetricProposal(change) ? metricProposalCandidate(change) : isKnowledgeProposal(change) ? knowledgeProposalCandidate(change) :
    change.proposal);
}

// A resumed import may have fewer drafts than its original proposal.
function members(change: ChangeRecord, liveAsset?: JsonObject): Member[] {
  if (change.operation === "delete") return [];
  if (isLineageAttachment(change)) {
    return change.lineage_attachment.members.map(({ after }) => ({ kind: "asset", document: after }));
  }
  if (isAssetImport(change)) {
    return importMembers(change.apply?.after ?? change.proposal, change.apply?.fields_after ?? change.import_fields,
      change.apply?.metrics_after ?? change.import_metrics).map(({ target, document }) => ({ kind: target.type, document }));
  }
  const document = liveAsset && change.column_patch && change.status === "pending"
    ? projectAssetColumns(liveAsset, change.column_patch).candidate : changeCandidate(change);
  return document ? [{ kind: change.document.type, document }] : [];
}

function reference({ id, ...definition }: JsonObject, status: Reference["status"], changeId?: string, key?: string): Reference {
  return { id: String(id), definition, status, changeId, key };
}

function describe(match: Reference) {
  const origin = match.changeId ? "，变更 " + match.changeId : match.key ? "，条目 " + match.key : "";
  return `${match.id}（${match.status}${origin}）`;
}

function similarDefinitions(kind: Kind, candidate: Reference, references: Reference[]) {
  const text = proposalText(kind, candidate.definition);
  const best: ProposalWarning[] = [];
  if (!text.length) return best;
  for (const item of references) {
    if (item.status === "batch") continue;
    item.text ??= proposalText(kind, item.definition);
    const similarity = proposalSimilarity(text, item.text);
    if (similarity === undefined) continue;
    best.push({
      code: "POSSIBLE_DUPLICATE", kind, candidateId: candidate.id, relatedId: item.id, status: item.status,
      ...(item.changeId && { changeId: item.changeId }), similarity,
      message: `${kind} ${candidate.id} 与 ${describe(item)} 文本相似度 ${(similarity * 100).toFixed(2)}%。请查阅原定义，核对是否复用、更新或新建。`,
    });
    best.sort((a, b) => b.similarity - a.similarity ||
      (a.relatedId < b.relatedId ? -1 : Number(a.relatedId > b.relatedId)));
    if (best.length > warningLimit) best.pop();
  }
  return best;
}

export function noChange(kind: Kind, before: JsonObject, after: JsonObject, source: string): CatalogRuleDiagnostic | undefined {
  if (!isDeepStrictEqual(before, after)) return;
  return { kind, source, path: "/", code: kind.toUpperCase() + "_UPDATE_NO_CHANGE", relatedId: String(before.id),
    message: `候选与当前 ${kind} ${before.id} 相同，无可发布的差异。请复用已有定义。` };
}

type ReadKind = (kind: Kind) => ReturnType<typeof scanDocuments>;

/** One complete baseline, shared by independent previews. Never used as a source of published bindings. */
export class ProposalComparison {
  readonly #published: ReadKind;
  readonly #changes: CatalogEntry[];
  readonly #references = new Map<Kind, Reference[]>();
  readonly #batch = new Map<Kind, Reference[]>();

  constructor(changes: CatalogEntry[], published: ReadKind) {
    this.#changes = changes;
    this.#published = published;
  }

  #ofKind(kind: Kind) {
    let list = this.#references.get(kind);
    if (!list) {
      list = [];
      const published = this.#published(kind);
      for (const entry of this.#changes) {
        const change = asChange(entry);
        if (change.status !== "pending" && change.status !== "applying") continue;
        if (change.document.type !== kind && !isAssetImport(change)) continue;
        const live = kind === "asset" && change.column_patch ? published.byId.get(change.document.id)?.[0]?.document : undefined;
        for (const member of members(change, live)) {
          if (member.kind === kind) list.push(reference(member.document, change.status, change.id));
        }
      }
      for (const entry of published.entries) list.push(reference(entry.document, "published"));
      this.#references.set(kind, list);
    }
    return list;
  }

  remember(record: ChangeRecord, key: string) {
    for (const { kind, document } of members(record)) {
      const earlier = this.#batch.get(kind) ?? [];
      earlier.push(reference(document, "batch", undefined, key));
      this.#batch.set(kind, earlier);
    }
  }

  check(record: ChangeRecord, source: string, warnings?: ProposalWarning[]): CatalogRuleDiagnostic[] {
    if (record.operation === "update") {
      const { type: kind, id } = record.document;
      const candidate = changeCandidate(record)!;
      const issue = noChange(kind, record.apply?.before ?? record.proposal_base!, candidate, source);
      if (issue) return [issue];
      const earlier = this.#batch.get(kind)?.find(item => item.id === id &&
        isDeepStrictEqual({ id, ...item.definition }, candidate));
      return earlier ? [{ kind, source, code: "DUPLICATE_KNOWLEDGE", path: "/", relatedId: id,
        message: `更新 ${id} 的结果与同批条目 ${earlier.key} 相同，请保留一项。` }] : [];
    }
    const local = new Map<Kind, Reference[]>();
    const diagnostics: CatalogRuleDiagnostic[] = [];
    for (const { kind, document } of members(record)) {
      const candidate = reference(document, "batch");
      const earlier = local.get(kind) ?? [];
      const matches = (item: Reference) => item.changeId !== record.id &&
        (item.id === candidate.id || isDeepStrictEqual(candidate.definition, item.definition));
      const references = this.#ofKind(kind);
      const match = references.find(matches) ?? this.#batch.get(kind)?.find(matches) ?? earlier.find(matches);
      if (match) {
        const member = isAssetImport(record) && record.status === "pending" ? candidate.id : source;
        diagnostics.push({ kind, source: member, path: "/id", code: "DUPLICATE_KNOWLEDGE", relatedId: match.id,
          message: `${kind} ${candidate.id} 与 ${describe(match)} 的标识或定义重复。请回查原定义或变更，复用或更新，勿重复新建。` });
      } else if (warnings) warnings.push(...similarDefinitions(kind, candidate, references));
      earlier.push(candidate);
      local.set(kind, earlier);
    }
    return diagnostics;
  }
}
