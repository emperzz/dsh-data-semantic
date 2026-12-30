import { isDeepStrictEqual } from "node:util";
import {
  isAssetCreation,
  type AssetCreationInput,
  type AssetCreationRecord,
  type AssetCreationReviewInput,
} from "../changes/asset-creation.ts";
import type { AssetEditRecord } from "../changes/asset-update.ts";
import type { ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import type { CatalogEntry, CatalogWrite } from "./scan.ts";
import { bindProposal, type BindingCheck } from "./knowledge-references.ts";
import { CatalogCore, type ApprovalEntry, type AutomaticReviewSubmit } from "./store-core.ts";
import {
  asChange, assistant, fileNameFor, invalidMetadata, openProposalConflict, requireText, knowledgeYaml, reviewYaml, storageError,
  type ProposalContext,
} from "./store-shared.ts";

/** Asset creation proposals, their review decisions and the manual creation guard. */
export class AssetCreationStore {
  readonly #core: CatalogCore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  getAssetCreation(id: string): AssetCreationRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetCreation(record) ? record : undefined;
  }

  submitAssetCreation(input: AssetCreationInput, context?: ProposalContext): AssetCreationRecord {
    const source = this.#core.directory("change");
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request");
    const { asset, proposer, rationale, evidence, dshSessionId } = this.#core.copy("change", input);
    requireText(proposer, source, "/proposer");
    requireText(rationale, source, "/rationale");
    requireText(dshSessionId, source, "/dsh_session_id");
    const candidate = this.#core.validateDocument("asset", asset);
    const id = asString(candidate.id);
    const assetWrite = this.assetCreationWrite(candidate);

    return this.#core.writeProposal(context, (submission) => {
      const { baseline, changes, reservedId } = submission;
      const open = changes.entries.map(asChange).find((record) =>
        record.operation === "create" && (record.status === "pending" || record.status === "applying") &&
        record.document.type === "asset" && record.document.id === id);
      if (open) throw openProposalConflict(open, source, "ASSET_CREATION_PENDING");
      this.#core.checkAssetTarget(id, assetWrite, undefined, baseline);
      const now = this.#core.nextChangeTime(changes.entries);
      const record: AssetCreationRecord = {
        id: reservedId ?? generateUlid(now),
        document: { type: "asset", id },
        operation: "create",
        origin: "agent",
        status: "pending",
        proposal: candidate,
        proposer,
        rationale,
        ...(evidence === undefined ? {} : { evidence }),
        dsh_session_id: dshSessionId,
        created_at: new Date(now).toISOString(),
      };
      return this.#core.acceptProposal(submission, record, assetWrite);
    });
  }

  submitAssistantAssetCreation(input: Omit<AssetCreationInput, "proposer">, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#submitForAutomaticReview((context) =>
      this.submitAssetCreation({ ...bindProposal(context, input, check), proposer: assistant }, { ...context, evidenceChecks }));
  }

  approveAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#reviewAssetCreation(id, review, "approved");
  }

  rejectAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#reviewAssetCreation(id, review, "rejected");
  }

  #reviewAssetCreation(
    id: string,
    input: AssetCreationReviewInput,
    outcome: "approved" | "rejected",
  ): AssetCreationRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetCreation(record)) {
        throw storageError("change", this.#core.directory("change"), "ASSET_CREATION_NOT_FOUND",
          `Asset creation proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") {
        return this.#publishApproval(entry, record);
      }
      if (record.status !== "pending") {
        throw storageError("change", entry.source, "ASSET_CREATION_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      const review = this.#core.reviewDecision(input, entry.source, outcome);
      if (outcome === "rejected") {
        const rejected: AssetCreationRecord = { ...record, status: "rejected", review };
        const write = this.#core.projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }

      return this.applyAssetCreation(entry, record, review);
    });
  }

  applyAssetCreation(entry: ApprovalEntry, record: AssetCreationRecord, review: ChangeReview): AssetCreationRecord {
    return this.#publishApproval(entry, {
      ...record, status: "applying", review, apply: { at: review.at, after: record.proposal },
    });
  }

  #publishApproval(entry: ApprovalEntry, applying: AssetCreationRecord): AssetCreationRecord {
    return this.publishAssetCreation(applying, entry, this.validateApprovalSnapshot(entry, applying));
  }

  validateApprovalSnapshot(entry: CatalogEntry, applying: AssetCreationRecord): JsonObject {
    const { apply, document, review } = applying;
    if (!apply || apply.after.id !== document.id || review?.outcome !== "approved" ||
        (review.automatic && !review.policy) ||
        apply.at !== review.at || !isDeepStrictEqual(apply.after, applying.proposal)) {
      throw storageError("change", entry.source, "ASSET_CREATION_RECOVERY_CONFLICT",
        "The stored approval does not match the asset creation proposal");
    }
    return this.#core.validateDocument("asset", apply.after);
  }

  assetCreationWrite(candidate: JsonObject): CatalogWrite {
    return this.#core.projection("asset", fileNameFor("asset", asString(candidate.id), candidate), candidate, reviewYaml);
  }

  checkManualAssetCreation(candidate: JsonObject, write: CatalogWrite): undefined {
    const id = asString(candidate.id);
    this.#core.checkAssetTarget(id, write);
    const pending = this.#core.read("change").entries.find((entry) => {
      const record = asChange(entry);
      return record.document.type === "asset" && record.document.id === id &&
        record.operation === "create" && record.status === "pending";
    });
    if (pending) {
      throw storageError("change", pending.source, "ASSET_CREATION_PENDING",
        `资产 "${id}" 已有待审创建提案，请先在「变更」中处理该提案。`);
    }
  }

  publishAssetCreation<T extends AssetCreationRecord | AssetEditRecord>(
    applying: T, entry: ApprovalEntry | undefined, candidate: JsonObject,
  ): T {
    const assetWrite = this.assetCreationWrite(candidate);
    const continuing = entry?.document.status === "applying";
    const existing = applying.origin === "human" && !entry
      ? this.checkManualAssetCreation(candidate, assetWrite)
      : this.#core.checkAssetTarget(applying.document.id, assetWrite, continuing ? candidate : undefined, entry?.approval?.baseline);
    return this.#core.settleDocumentChange(applying, entry, existing ? undefined : assetWrite, "create", existing?.source);
  }
}
