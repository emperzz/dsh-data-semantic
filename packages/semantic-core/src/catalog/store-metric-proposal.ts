import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import {
  isMetricProposal,
  matchesMetricApproval,
  metricProposalCandidate,
  type MetricProposalInput,
  type MetricProposalRecord,
} from "../changes/metric-proposal.ts";
import type { ChangeRecord, ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import type { CatalogEntry } from "./scan.ts";
import { CatalogCore, type AutomaticReviewSubmit } from "./store-core.ts";
import {
  asChange, assistant, fileNameFor, invalidMetadata, requireText, requireUnoccupiedPath, reviewYaml, storageError,
  type ProposalPreview,
} from "./store-shared.ts";

/** Metric create and update proposals, their review decisions and recovery. */
export class MetricProposalStore {
  readonly #core: CatalogCore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  listMetricProposals(): MetricProposalRecord[] {
    return this.#core.read("change").entries.map(asChange).filter(isMetricProposal);
  }

  getMetricProposal(id: string): MetricProposalRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isMetricProposal(record) ? record : undefined;
  }

  submitMetricProposal(input: MetricProposalInput, reservedId?: string, preview?: ProposalPreview): MetricProposalRecord {
    const source = this.#core.directory("change");
    const code = "METRIC_PROPOSAL_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a metric proposal", code);
    const draft = this.#core.copy("change", input);
    const { operation, proposer, rationale, evidence, dshSessionId } = draft;
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    if (operation !== "create" && operation !== "update") {
      throw invalidMetadata(source, "/operation", "Expected create or update", code);
    }
    const proposal = operation === "create" ? this.#core.validateDocument("metric", draft.metric) : draft.proposal;
    if (!isPlainObject(proposal)) throw invalidMetadata(source, "/proposal", "Expected a metric proposal object", code);
    const id = operation === "create" ? asString(proposal.id) : draft.metricId;
    requireText(id, source, "/document/id", code);

    return this.#core.writeProposal(reservedId, () => {
      const existing = this.#core.read("metric", preview?.baseline).byId.get(id)?.[0];
      if (operation === "create" && existing) {
        throw storageError("metric", existing.source, "METRIC_PROPOSAL_TARGET_EXISTS", `Metric "${id}" already exists`);
      }
      if (operation === "update" && !existing) {
        throw storageError("metric", source, "METRIC_PROPOSAL_TARGET_MISSING", `Metric "${id}" does not exist`);
      }
      const changes = this.#core.read("change", preview?.baseline);
      if (changes.entries.map(asChange).filter(isMetricProposal).some((record) =>
        record.document.id === id && (record.status === "pending" || record.status === "applying"))) {
        throw storageError("change", source, "METRIC_PROPOSAL_PENDING", `Metric "${id}" already has an open proposal`);
      }
      const now = this.#core.nextChangeTime(changes.entries);
      const common = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), document: { type: "metric", id },
        status: "pending", origin: "agent", proposer, rationale, proposal, dsh_session_id: dshSessionId,
        ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(),
      } as const;
      const record: MetricProposalRecord = existing
        ? { ...common, operation: "update", proposal_base: existing.document }
        : { ...common, operation: "create" };
      this.#core.validateDocument("change", record);
      const candidate = this.#core.validateDocument("metric", metricProposalCandidate(record));
      const fileName = existing?.fileName ?? fileNameFor("metric", id, candidate);
      if (!existing) this.#core.requireProposalTargetAvailable("metric", fileName, preview?.baseline);
      const changeWrite = this.#core.projection("change", record.id + ".yaml", record, reviewYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      const documentWrite = this.#core.projection("metric", fileName, candidate, reviewYaml);
      this.#core.verifyProposalProjection(documentWrite, preview);
      this.#core.verifyProposalProjection(changeWrite, preview);
      if (preview) preview.candidate = parse(documentWrite.text) as JsonObject;
      else this.#core.publish(changeWrite, "create");
      return parse(changeWrite.text) as MetricProposalRecord;
    }, preview);
  }

  submitAssistantMetricProposal(input: MetricProposalInput) {
    return this.#submitForAutomaticReview((id) => this.submitMetricProposal({ ...input, proposer: assistant }, id));
  }

  approveMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#reviewMetricProposal(id, review, "approved");
  }

  rejectMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#reviewMetricProposal(id, review, "rejected");
  }

  #reviewMetricProposal(
    id: string,
    input: AssetCreationReviewInput,
    outcome: "approved" | "rejected",
  ): MetricProposalRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isMetricProposal(record)) {
        throw storageError("change", this.#core.directory("change"), "METRIC_PROPOSAL_NOT_FOUND",
          `Metric proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") return this.#publishMetricApproval(entry, record);
      if (record.status !== "pending") {
        throw storageError("change", entry.source, "METRIC_PROPOSAL_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      const review = this.#core.reviewDecision(input, entry.source, outcome, "METRIC_PROPOSAL_METADATA");
      if (outcome === "rejected") {
        const rejected: MetricProposalRecord = { ...record, status: "rejected", review };
        const write = this.#core.projection("change", entry.fileName, rejected, reviewYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }
      return this.applyMetricProposal(entry, record, review);
    });
  }

  applyMetricProposal(entry: CatalogEntry, record: MetricProposalRecord, review: ChangeReview): MetricProposalRecord {
    const candidate = metricProposalCandidate(record);
    this.checkAutomaticUpdate(entry, record, review, candidate);
    return this.#publishMetricApproval(entry, {
      ...record, status: "applying", review,
      apply: {
        at: review.at, after: candidate,
        ...(record.operation === "update" ? { before: record.proposal_base } : {}),
      },
    });
  }

  checkAutomaticUpdate(entry: CatalogEntry, record: ChangeRecord, review: ChangeReview, candidate: JsonObject): void {
    if (review.automatic && record.operation === "update" && isDeepStrictEqual(candidate, record.proposal_base)) {
      throw storageError("change", entry.source, "AUTO_REVIEW_NO_CHANGE", "提案没有实际修改，仍可人工审阅。");
    }
  }

  #publishMetricApproval(entry: CatalogEntry, applying: MetricProposalRecord): MetricProposalRecord {
    const { document, apply, operation } = applying;
    const continuing = entry.document.status === "applying";
    const candidate = metricProposalCandidate(applying);
    if (!apply || candidate.id !== document.id ||
        (operation === "update" && applying.proposal_base.id !== document.id) ||
        !matchesMetricApproval(applying, candidate)) {
      throw storageError("change", entry.source, "METRIC_PROPOSAL_RECOVERY_CONFLICT",
        "The stored approval does not match the metric proposal");
    }
    const existing = this.#core.read("metric").byId.get(document.id)?.[0];
    const fileName = existing?.fileName ?? fileNameFor("metric", document.id, candidate);
    const alreadyPublished = continuing && existing !== undefined &&
      (operation === "update" || fileName === fileNameFor("metric", document.id, candidate)) &&
      isDeepStrictEqual(existing.document, apply.after);
    if (!alreadyPublished) {
      if (operation === "create" && existing) {
        throw storageError("metric", existing.source,
          continuing ? "METRIC_PROPOSAL_RECOVERY_CONFLICT" : "METRIC_PROPOSAL_TARGET_EXISTS",
          `Metric "${document.id}" already exists`);
      }
      if (operation === "update" && (!existing || !isDeepStrictEqual(existing.document, apply.before))) {
        throw storageError("metric", existing?.source ?? this.#core.directory("metric"),
          continuing ? "METRIC_PROPOSAL_RECOVERY_CONFLICT" : "METRIC_PROPOSAL_BASE_CONFLICT",
          `Current metric "${document.id}" does not match the reviewed baseline`);
      }
      if (!existing) requireUnoccupiedPath("metric", join(this.#core.directory("metric"), fileName));
    }
    const write = alreadyPublished ? undefined : this.#core.projection("metric", fileName, candidate, reviewYaml);
    return this.#core.settleDocumentChange(applying, entry, write, operation === "create" ? "create" : "replace", existing?.source);
  }
}
