import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import {
  hasAssetImportEdits, importDependencyKeys, importFingerprint, importMembers, isAssetImport, matchesAssetImportApproval,
  type AssetImportCandidate, type AssetImportInput, type AssetImportPreview, type AssetImportRecord,
} from "../changes/asset-import.ts";
import { changedAssetIdentity } from "../changes/asset-update.ts";
import type { ChangeReview, ImportDependency, ImportTarget } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { formatCatalogYaml } from "../fs/yaml-format.ts";
import type { MetricDocument } from "../metrics/metric.ts";
import type { CatalogBaseline, CatalogEntry, CatalogWrite, scanDocuments } from "./scan.ts";
import { CatalogCore, type ApprovalEntry, type AutomaticReviewSubmit } from "./store-core.ts";
import {
  asChange, assistant, invalidMetadata, knowledgeYaml, openProposalConflict, publishedTarget, requireText, storageError,
  KnowledgeStorageError, type ProposalContext,
} from "./store-shared.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { bindProposal, type BindingCheck, type KnowledgeBinding } from "./knowledge-references.ts";

/** Joint asset creation with new fields and metrics, its preview and approval. */
export class AssetImportStore {
  readonly #core: CatalogCore;
  readonly #submitForAutomaticReview: AutomaticReviewSubmit;

  constructor(core: CatalogCore, submitForAutomaticReview: AutomaticReviewSubmit) {
    this.#core = core;
    this.#submitForAutomaticReview = submitForAutomaticReview;
  }

  submitAssetImport(input: AssetImportInput): AssetImportRecord {
    return this.#submitAssetImport(input);
  }

  submitAssistantAssetImport(input: AssetImportInput, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#submitForAutomaticReview((context) =>
      this.#submitAssetImport(bindProposal(context, input, check), { ...context, evidenceChecks }));
  }

  validateAssetImportCandidate(input: Pick<AssetImportInput, "asset" | "fields" | "metrics">, includeCandidate = false) {
    // An empty list means binding completed with no published dependencies.
    let bindings: KnowledgeBinding[] | undefined;
    try {
      const extra = Object.keys(input).find(key => !["asset", "fields", "metrics"].includes(key));
      if (extra) throw invalidMetadata(this.#core.directory("change"), "/" + extra, "联合预检只接受候选定义。", "ASSET_IMPORT_INPUT");
      const context = { ...this.#core.proposalContext(), preview: {} };
      const pack = bindProposal(context, input);
      bindings = context.bindings;
      const record = this.#submitAssetImport({ ...pack, dshSessionId: "candidate-preflight", rationale: "Candidate preflight" }, context);
      return {
        ok: true, document: record.document, operation: record.operation, diagnostics: [],
        bindings: context.bindings,
        dependencies: record.import_dependencies.map(({ type, id, name }) => ({ type, id, name })),
        ...(context.warnings.length && { warnings: context.warnings }),
        ...(includeCandidate && { candidate: this.#importSnapshotFromRecord(record) }),
      };
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { ok: false, diagnostics: error.diagnostics, ...(bindings && { bindings }), ...(error.warnings && { warnings: error.warnings }) };
    }
  }

  #submitAssetImport(input: AssetImportInput, context?: ProposalContext): AssetImportRecord {
    const source = this.#core.directory("change");
    const code = "ASSET_IMPORT_INPUT";
    const request = this.#core.copy("change", input);
    if (!isPlainObject(request)) throw invalidMetadata(source, "/", "需要联合建档请求。", code);
    const extra = Object.keys(request).find((key) =>
      !["asset", "fields", "metrics", "rationale", "evidence", "dshSessionId"].includes(key));
    if (extra) throw invalidMetadata(source, "/" + extra, "联合建档请求包含未支持的参数。", code);
    const { asset, fields, metrics, rationale, evidence, dshSessionId } = request;
    requireText(dshSessionId, source, "/dsh_session_id", code);
    requireText(rationale, source, "/rationale", code);
    if (!Array.isArray(fields) || !fields.length) throw invalidMetadata(source, "/fields", "至少需要一个新字段。", code);
    if (!Array.isArray(metrics)) throw invalidMetadata(source, "/metrics", "指标使用数组，无新指标时传 []。", code);
    const proposal = this.#importSnapshot("asset", asset, "/asset");
    const paths = new Map([["asset:" + proposal.id, "/asset"]]);
    const locate = (issue: CatalogDiagnostic) => {
      const prefix = paths.get(issue.kind + ":" + issue.source);
      return prefix ? { ...issue, path: prefix + (issue.path === "/" ? "" : issue.path ?? "") } : issue;
    };
    const members = (kind: "field" | "metric", items: unknown[]) => {
      return items.map((item, index) => {
        const path = `/${kind}s/${index}`;
        const document = this.#importSnapshot(kind, item, path);
        const id = asString(document.id);
        const key = kind + ":" + id;
        if (paths.has(key)) throw new KnowledgeStorageError([{ kind, source, path: path + "/id", relatedId: id,
          code: "ASSET_IMPORT_DUPLICATE_MEMBER", message: `联合包内的新建成员 ID ${id} 重复。` }]);
        paths.set(key, path);
        return document;
      });
    };
    const newFields = members("field", fields);
    const newMetrics = members("metric", metrics) as unknown as MetricDocument[];
    return this.#core.writeProposal(context, (submission) => {
      const { baseline, changes: { entries } } = submission;
      const dependencies = this.#readImportDependencies(proposal, newFields, newMetrics, "create", baseline);
      this.#requireImportDiagnostics(dependencies.diagnostics.map(locate));
      const assetId = asString(proposal.id);
      const open = entries.map(asChange).find((record) => record.operation === "create" &&
        (record.status === "pending" || record.status === "applying") &&
        record.document.type === "asset" && record.document.id === assetId);
      if (open) throw openProposalConflict(open, source, "ASSET_CREATION_PENDING", "/asset/id");
      const now = this.#core.nextChangeTime(entries);
      const record: AssetImportRecord = {
        id: generateUlid(now), workflow: "asset-dependency-import", operation: "create",
        origin: "agent", document: { type: "asset", id: assetId }, status: "pending", proposer: assistant,
        dsh_session_id: dshSessionId, rationale, ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(), proposal, import_fields: newFields, import_metrics: newMetrics,
        import_dependencies: dependencies.current,
      };
      const targets = this.#inspectImportMembers(record, undefined, baseline);
      try {
        this.#requireImportDiagnostics(targets.diagnostics);
        return this.#core.acceptProposal(submission, record, targets.writes);
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        // Projection reports file paths. Members may be published in dependency order.
        for (const { type, id, path } of targets.members) paths.set(type + ":" + path, paths.get(type + ":" + id)!);
        throw new KnowledgeStorageError(error.diagnostics.map(locate), { cause: error }, error.candidateSource);
      }
    });
  }

  getAssetImport(id: string): AssetImportPreview | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    if (!entry) return undefined;
    const record = asChange(entry);
    if (!isAssetImport(record)) return undefined;
    return this.assetImportDetail(entry, record);
  }

  previewAssetImport(id: string, input: unknown): AssetImportPreview {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    if (!entry || !record || !isAssetImport(record)) {
      throw storageError("change", this.#core.directory("change"), "ASSET_IMPORT_NOT_FOUND", `找不到联合建档提案 ${id}。`);
    }
    this.#requirePendingImport(entry, record);
    try {
      return this.assetImportDetail(entry, record, this.#normalizeImportCandidate(entry, record, input));
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { record, members: [], diagnostics: [...error.diagnostics], dependencies: [] };
    }
  }

  #requirePendingImport(entry: CatalogEntry, record: AssetImportRecord) {
    if (record.status !== "pending") {
      throw storageError("change", entry.source, "ASSET_IMPORT_REVIEW_CONFLICT", `状态 ${record.status} 已有审阅决定。`);
    }
  }

  #importSnapshot(kind: "asset" | "field" | "metric", document: unknown, prefix: string, source?: string) {
    try {
      return this.#core.validateDocument(kind, parse(formatCatalogYaml(this.#core.validateDocument(kind, document), knowledgeYaml)));
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      throw new KnowledgeStorageError(error.diagnostics.map((issue) => ({ ...issue, source: source ?? issue.source,
        path: prefix + (issue.path === "/" ? "" : issue.path ?? "") })));
    }
  }

  #normalizeImportCandidate(entry: CatalogEntry, record: AssetImportRecord, input: unknown): AssetImportCandidate {
    const candidate = this.#core.copy("change", input);
    const invalid = (path: string, message: string) => invalidMetadata(entry.source, path, message, "ASSET_IMPORT_CANDIDATE");
    if (!isPlainObject(candidate) || Object.keys(candidate).some((key) => !["asset", "fields", "metrics"].includes(key)) ||
        !Array.isArray(candidate.fields) || !Array.isArray(candidate.metrics)) {
      throw invalid("/candidate", "需要资产、字段及指标候选。");
    }
    const asset = this.#importSnapshot("asset", candidate.asset, "/candidate/asset", entry.source);
    const identity = changedAssetIdentity(record.proposal, asset);
    if (identity) throw invalid(`/candidate/asset/${identity}`, "资产目标身份不可修改。");
    const members = (kind: "field" | "metric", submitted: { id?: unknown; type?: unknown }[], edited: unknown[]) => {
      const prefix = kind === "field" ? "/candidate/fields" : "/candidate/metrics";
      if (edited.length !== submitted.length) throw invalid(prefix, "包内草稿清单不可修改。");
      return submitted.map((original, index) => {
        const path = `${prefix}/${index}`;
        const item = edited[index];
        if (!isPlainObject(item) || item.id !== original.id) throw invalid(path + "/id", "包内草稿 ID 不可修改。");
        if (kind === "metric" && item.type !== original.type) throw invalid(path + "/type", "包内草稿的指标类型不可修改。");
        return this.#importSnapshot(kind, item, path, entry.source);
      });
    };
    return { asset, fields: members("field", record.import_fields, candidate.fields),
      metrics: members("metric", record.import_metrics, candidate.metrics) as unknown as MetricDocument[] };
  }

  assetImportDetail(entry: CatalogEntry, record: AssetImportRecord, candidate?: AssetImportCandidate): AssetImportPreview {
    const dependencyCheck = this.#inspectImportDependencies(record, candidate);
    const targets = this.#inspectImportMembers(record, dependencyCheck.plan);
    const diagnostics = [...targets.diagnostics, ...dependencyCheck.diagnostics];
    if ((record.status === "pending" || record.status === "applying") && !diagnostics.length) {
      try {
        const intent = record.status === "pending" ? this.#assetImportIntent(record, dependencyCheck.plan, {
          at: record.created_at, by: record.proposer, outcome: "approved",
        }, dependencyCheck.current, targets.targets) : record;
        const projected = { ...intent, status: "applied" as const };
        const writes = [...targets.writes, this.#core.projection("change", entry.fileName, projected, knowledgeYaml)];
        if (record.status === "pending") this.#core.validateApproval(intent, writes);
        else this.#core.validateProjection(writes);
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        diagnostics.push(...error.diagnostics);
      }
    }
    return {
      record, members: targets.members, diagnostics, dependencies: dependencyCheck.differences,
      confirmation: diagnostics.length ? undefined : this.#importConfirmation(record, dependencyCheck, targets.targets, candidate),
      ...(candidate && { plan: dependencyCheck.plan }),
      removed: this.#removedImportDrafts(record, dependencyCheck.plan),
    };
  }

  reviewAssetImport(id: string, decision: "approve" | "reject",
    input: AssetCreationReviewInput & { confirmation?: string; candidate?: unknown }): AssetImportRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetImport(record)) {
        throw storageError("change", this.#core.directory("change"), "ASSET_IMPORT_NOT_FOUND", `找不到联合建档提案 ${id}。`);
      }
      if (decision !== "approve" && decision !== "reject") {
        throw invalidMetadata(entry.source, "/review/outcome", "联合建档审阅决定无效。", "ASSET_IMPORT_INPUT");
      }
      const review = this.#core.reviewDecision(input, entry.source, decision === "approve" ? "approved" : "rejected", "ASSET_IMPORT_INPUT");
      if (input.candidate !== undefined) {
        this.#requirePendingImport(entry, record);
        if (decision !== "approve") throw invalidMetadata(entry.source, "/candidate", "仅批准可提交修正候选。", "ASSET_IMPORT_INPUT");
      }
      if ((record.status === "applied" && decision === "approve") ||
          (record.status === "rejected" && decision === "reject")) return record;
      if (record.status === "applying" && decision === "approve") {
        const targets = this.#inspectImportMembers(record);
        this.#requireImportDiagnostics([...targets.diagnostics, ...this.#inspectImportDependencies(record).diagnostics]);
        return this.#core.settleDocumentChange(record, entry, targets.writes, "create");
      }
      this.#requirePendingImport(entry, record);
      if (decision === "reject") {
        const rejected: AssetImportRecord = { ...record, status: "rejected", review };
        const write = this.#core.projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#core.validateProjection(write);
        this.#core.publish(write, "replace");
        return rejected;
      }
      const candidate = input.candidate === undefined ? undefined : this.#normalizeImportCandidate(entry, record, input.candidate);
      return this.approveAssetImport(entry, record, review, input.confirmation, candidate);
    });
  }

  approveAssetImport(entry: ApprovalEntry, record: AssetImportRecord, review: ChangeReview,
    confirmation?: string, candidate?: AssetImportCandidate): AssetImportRecord {
    const baseline = entry.approval?.baseline;
    const dependencies = this.#inspectImportDependencies(record, candidate, baseline);
    const { plan } = dependencies;
    const targets = this.#inspectImportMembers(record, plan, baseline);
    this.#requireImportDiagnostics([...targets.diagnostics, ...dependencies.diagnostics]);
    if (this.#importConfirmation(record, dependencies, targets.targets, candidate) !== confirmation) {
      const changed = dependencies.differences.flatMap(({ before, current }, index): CatalogDiagnostic[] =>
        isDeepStrictEqual(before, current) ? [] : [{
          kind: "change", source: entry.source, path: `/import_dependencies/${index}`,
          relatedId: current?.id ?? before?.id, code: "ASSET_IMPORT_DEPENDENCY_CHANGED",
          message: `依赖 ${current?.name ?? before?.name}（${current?.id ?? before?.id}）与原提交有差异，请重新预览和确认。`,
        }]);
      if (candidate) {
        changed.unshift({
          kind: "change", source: entry.source, path: "/candidate", code: "ASSET_IMPORT_CONFIRMATION_CHANGED",
          message: "候选、目标或复用依赖与确认依据不一致，请重新预览和确认。",
        });
        for (const { type, id, name } of dependencies.current) {
          for (const location of dependencies.references.get(type + ":" + id) ?? []) {
            changed.push({
              kind: location.kind, source: location.id, path: location.path, relatedId: id,
              code: "ASSET_IMPORT_CONFIRMATION_CHANGED", message: `请核对复用依赖 ${name}（${id}）。`,
            });
          }
        }
      }
      if (!changed.length) changed.push({
        kind: "change", source: entry.source, path: "/import_dependencies", code: "ASSET_IMPORT_DEPENDENCY_CHANGED",
        message: "依赖已恢复为提案提交时的定义，请返回预览并核对当前依赖。",
      });
      this.#requireImportDiagnostics(changed);
    }
    const applying = this.#assetImportIntent(record, plan, review, dependencies.current, targets.targets);
    return this.#core.settleDocumentChange(applying, entry, targets.writes, "create");
  }

  #assetImportIntent(record: AssetImportRecord, plan: AssetImportCandidate, review: ChangeReview,
    dependencies: ImportDependency[], targets: ImportTarget[]): AssetImportRecord {
    if (hasAssetImportEdits(record, plan)) review = { ...review, outcome: "approved_with_edits" };
    return {
      ...record, status: "applying", review,
      apply: { at: review.at, after: plan.asset, fields_after: plan.fields, metrics_after: plan.metrics,
        import_dependencies: dependencies, import_targets: targets },
    };
  }

  #requireImportDiagnostics(diagnostics: CatalogDiagnostic[]): void {
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
  }

  #importConfirmation(record: AssetImportRecord, { current }: { current: ImportDependency[] },
    targets: ImportTarget[], candidate?: AssetImportCandidate) {
    if (record.status === "pending" && (candidate || !isDeepStrictEqual(record.import_dependencies, current))) {
      return importFingerprint({ record, candidate, targets, current });
    }
  }

  #importSnapshotFromRecord(record: AssetImportRecord): AssetImportCandidate {
    return { asset: record.apply?.after ?? record.proposal, fields: record.apply?.fields_after ?? record.import_fields,
      metrics: record.apply?.metrics_after ?? record.import_metrics };
  }

  #removedImportDrafts(record: AssetImportRecord, plan: AssetImportCandidate) {
    const fields = new Set(plan.fields.map(({ id }) => id));
    const metrics = new Set(plan.metrics.map(({ id }) => id));
    return [
      ...record.import_fields.filter(({ id }) => !fields.has(id))
        .map(({ id, name }) => ({ type: "field" as const, id: asString(id), name: asString(name) })),
      ...record.import_metrics.filter(({ id }) => !metrics.has(id))
        .map(({ id, name }) => ({ type: "metric" as const, id, name })),
    ];
  }

  #readImportDependencies(asset: JsonObject, fields: JsonObject[], metrics: MetricDocument[],
    mode: "create" | "edit" | "recover", baseline?: CatalogBaseline) {
    const scans = {
      field: this.#core.scan("field", baseline),
      metric: this.#core.scan("metric", baseline),
    };
    const current: ImportDependency[] = [];
    const definitions = new Map<string, JsonObject>();
    const diagnostics: CatalogDiagnostic[] = [];
    const reachable = importDependencyKeys(asset, fields, metrics, (id) => {
      const entries = scans.metric.byId.get(id);
      return entries?.length === 1 && entries[0]?.schemaValid
        ? entries[0].document as unknown as MetricDocument : undefined;
    });
    const { keys, unusedFields, unusedMetrics, references } = reachable;
    if (mode !== "edit") {
      for (const [kind, unused] of [["field", unusedFields], ["metric", unusedMetrics]] as const) {
        for (const item of unused) {
          diagnostics.push({ kind, source: asString(item.id), path: "/",
            code: "ASSET_IMPORT_UNUSED_MEMBER", relatedId: asString(item.id), message: `资产未引用成员 ${item.id}。` });
        }
      }
    }
    // Before approval, published dependencies must resolve without the drafts.
    // Recovery checks the saved fingerprints and partially published targets instead.
    if (mode !== "recover") {
      const draftMetrics = new Set(metrics.map(({ id }) => id));
      for (const [type, drafts] of [["field", reachable.fields], ["metric", reachable.metrics]] as const) {
        for (const { id } of drafts) {
          if (scans[type].byId.has(asString(id))) continue; // Occupied targets are reported by the member check.
          for (const location of references.get(type + ":" + id) ?? []) {
            if (location.kind === "metric" && !draftMetrics.has(location.id)) {
              diagnostics.push({ kind: location.kind, source: location.id, path: location.path, relatedId: asString(id),
                code: "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE", message: `已发布指标 ${location.id} 引用了尚未发布的草稿 ${id}。` });
            }
          }
        }
      }
    }
    for (const { type, id } of keys) {
      const entries = scans[type].byId.get(id) ?? [];
      const entry = entries[0];
      if (entries.length !== 1 || !entry?.schemaValid) {
        for (const location of references.get(type + ":" + id) ?? []) {
          diagnostics.push({ kind: location.kind, source: location.id, path: location.path, relatedId: id,
            code: "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE", message: `无法读取唯一且有效的${type === "field" ? "字段" : "指标"}依赖 ${id}。` });
        }
      } else {
        current.push({ type, id, name: asString(entry.document.name), hash: importFingerprint(entry.document) });
        definitions.set(type + ":" + id, entry.document);
      }
    }
    return { current, diagnostics, definitions, references, plan: { asset, fields: reachable.fields, metrics: reachable.metrics } };
  }

  #inspectImportDependencies(record: AssetImportRecord, candidate?: AssetImportCandidate, baseline?: CatalogBaseline) {
    const original = record.import_dependencies;
    const settled = record.apply?.import_dependencies ?? original;
    const closed = record.status === "applied" || record.status === "rejected";
    const snapshot = candidate ?? this.#importSnapshotFromRecord(record);
    const { current, diagnostics, definitions, plan, references } = closed
      ? { current: settled, diagnostics: [] as CatalogDiagnostic[], definitions: undefined, plan: snapshot, references: new Map() }
      : this.#readImportDependencies(snapshot.asset, snapshot.fields, snapshot.metrics,
        record.status === "applying" ? "recover" : candidate ? "edit" : "create", baseline);
    const compare = (prior: ImportDependency[]) => {
      const priorByKey = new Map(prior.map((item) => [item.type + ":" + item.id, item]));
      const currentByKey = new Map(current.map((item) => [item.type + ":" + item.id, item]));
      return [...new Set([...priorByKey.keys(), ...currentByKey.keys()])].sort()
        .map((key) => ({ before: priorByKey.get(key), current: currentByKey.get(key), definition: definitions?.get(key) }));
    };
    if (record.status === "applying") {
      for (const difference of compare(settled)) {
        if (!isDeepStrictEqual(difference.current, difference.before)) {
          const dependency = difference.before ?? difference.current!;
          diagnostics.push({ kind: dependency.type, source: this.#core.directory(dependency.type), path: "/id", relatedId: dependency.id,
            code: "ASSET_IMPORT_RECOVERY_CONFLICT", message: `依赖 ${dependency.name}（${dependency.id}）与首次批准时的定义不符。` });
        }
      }
    }
    return { current, diagnostics, differences: compare(original), plan: candidate ? plan : snapshot, references };
  }

  #inspectImportMembers(record: AssetImportRecord, plan = this.#importSnapshotFromRecord(record), baseline?: CatalogBaseline) {
    const members: AssetImportPreview["members"] = [];
    const writes: CatalogWrite[] = [];
    const diagnostics: CatalogDiagnostic[] = [];
    const snapshots = importMembers(plan.asset, plan.fields, plan.metrics);
    const targets = snapshots.map(({ target }) => target);
    const continuing = record.status === "applying";
    if (continuing && !matchesAssetImportApproval(record)) {
      diagnostics.push({ kind: "change", source: join(this.#core.directory("change"), record.id + ".yaml"), path: "/apply",
        code: "ASSET_IMPORT_RECOVERY_CONFLICT", message: "首次批准保存的成员快照、目标路径或决定与联合提案不符。" });
    }
    const scans = new Map<"asset" | "field" | "metric", ReturnType<typeof scanDocuments>>();
    for (const { target: { type, id, file }, document } of snapshots) {
      const path = join(this.#core.directory(type), file);
      if (record.status === "applied" || record.status === "rejected") {
        members.push({ type, id, path, status: record.status === "applied" ? "applied" : "pending" });
        continue;
      }
      let scan = scans.get(type);
      if (!scan) {
        // Recovery needs the original per-member conflict, including the occupied path.
        scan = continuing ? this.#core.scan(type, baseline) : this.#core.read(type, baseline);
        scans.set(type, scan);
      }
      const existing = scan.byId.get(id) ?? [];
      const occupant = lstatSync(path, { throwIfNoEntry: false });
      if (continuing && existing.length === 1 && existing[0]?.fileName === file &&
          occupant?.isFile() && existing[0].schemaValid && isDeepStrictEqual(existing[0].document, document)) {
        members.push({ type, id, path, status: "published" });
      } else if (existing.length || occupant) {
        const source = existing.find(({ fileName }) => fileName !== file)?.source ?? path;
        const code = continuing ? "ASSET_IMPORT_RECOVERY_CONFLICT" : existing.length ? "ASSET_IMPORT_TARGET_EXISTS" : "STORAGE_PATH_OCCUPIED";
        members.push({ type, id, path: source, status: "conflict" });
        diagnostics.push({ kind: type, source, path: "/id", relatedId: id, code,
          message: continuing ? `成员 ${id} 的文件内容或路径与首次批准不符。` :
            existing.length ? publishedTarget(id) : `成员 ${id} 的目标已占用。` });
      } else {
        members.push({ type, id, path, status: "pending" });
        writes.push(this.#core.projection(type, file, document, knowledgeYaml));
      }
    }
    return { members, targets, writes, diagnostics };
  }
}
