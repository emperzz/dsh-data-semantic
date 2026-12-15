import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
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
import { CatalogCore, type AutomaticReviewSubmit } from "./store-core.ts";
import {
  asChange, assistant, fileNameFor, invalidMetadata, requireText, requireUnoccupiedPath, reviewYaml, storageError,
  type ProposalPreview,
} from "./store-shared.ts";

/** Asset creation proposals, their review decisions and the manual creation guard. */
export class AssetCreationStore {
  readonly #core: CatalogCore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  listAssetCreations(): AssetCreationRecord[] {
    return this.#core.read("change").entries.map(asChange).filter(isAssetCreation);
  }

  getAssetCreation(id: string): AssetCreationRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetCreation(record) ? record : undefined;
  }

  submitAssetCreation(input: AssetCreationInput, reservedId?: string, preview?: ProposalPreview): AssetCreationRecord {
    const source = this.#core.directory("change");
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request");
    const { asset, proposer, rationale, evidence, dshSessionId } = this.#core.copy("change", input);
    requireText(proposer, source, "/proposer");
    requireText(rationale, source, "/rationale");
    if (dshSessionId !== undefined) requireText(dshSessionId, source, "/dsh_session_id");
    const candidate = this.#core.validateDocument("asset", asset);
    const id = asString(candidate.id);
    const assetWrite = this.assetCreationWrite(candidate);

    return this.#core.writeProposal(reservedId, () => {
      this.#core.checkAssetTarget(id, assetWrite, undefined, preview?.baseline);
      const changes = this.#core.read("change", preview?.baseline);
      if (changes.entries.map(asChange).some((record) =>
        record.operation === "create" && record.status === "pending" &&
        record.document.type === "asset" && record.document.id === id)) {
        throw storageError("change", source, "ASSET_CREATION_PENDING", `Asset "${id}" already has a pending creation proposal`);
      }
      const now = this.#core.nextChangeTime(changes.entries);
      const record: AssetCreationRecord = {
        schema_version: "1.0",
        id: reservedId ?? generateUlid(now),
        document: { type: "asset", id },
        operation: "create",
        origin: "agent",
        status: "pending",
        proposal: candidate,
        proposer,
        rationale,
        ...(evidence === undefined ? {} : { evidence }),
        ...(dshSessionId === undefined ? {} : { dsh_session_id: dshSessionId }),
        created_at: new Date(now).toISOString(),
      };
      this.#core.validateDocument("change", record);
      const changeWrite = this.#core.projection("change", record.id + ".yaml", record, reviewYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#core.verifyProposalProjection(assetWrite, preview);
      this.#core.verifyProposalProjection(changeWrite, preview);
      const persisted = parse(changeWrite.text) as AssetCreationRecord;
      if (preview) preview.candidate = persisted.proposal;
      else this.#core.publish(changeWrite, "create");
      return persisted;
    }, preview);
  }

  submitAssistantAssetCreation(input: Omit<AssetCreationInput, "proposer">) {
    return this.#submitForAutomaticReview((id) => this.submitAssetCreation({ ...input, proposer: assistant }, id));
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
        const write = this.#core.projection("change", entry.fileName, rejected, reviewYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }

      return this.applyAssetCreation(entry, record, review);
    });
  }

  applyAssetCreation(entry: CatalogEntry, record: AssetCreationRecord, review: ChangeReview): AssetCreationRecord {
    return this.#publishApproval(entry, {
      ...record, status: "applying", review, apply: { at: review.at, after: record.proposal },
    });
  }

  #publishApproval(entry: CatalogEntry, applying: AssetCreationRecord): AssetCreationRecord {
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
    applying: T, entry: CatalogEntry | undefined, candidate: JsonObject,
  ): T {
    const assetWrite = this.assetCreationWrite(candidate);
    const continuing = entry?.document.status === "applying";
    const existing = applying.origin === "human" && !entry
      ? this.checkManualAssetCreation(candidate, assetWrite)
      : this.#core.checkAssetTarget(applying.document.id, assetWrite, continuing ? candidate : undefined);
    return this.#core.settleDocumentChange(applying, entry, existing ? undefined : assetWrite, "create", existing?.source);
  }
}
