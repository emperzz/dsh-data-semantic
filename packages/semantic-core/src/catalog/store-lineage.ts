import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { locatorPaths } from "../changes/document-maintenance.ts";
import {
  firstDifferentPath, isLineageAttachment, isLineageRequest, lineageMemberMatches, projectLineageMember,
  type LineageCandidates, type LineageDetail, type LineagePreview, type LineageRecord, type LineageRequest, type LineageSnapshot,
} from "../changes/lineage-attachment.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject } from "../document.ts";
import { scanDocuments, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import { CatalogCore } from "./store-core.ts";
import {
  asChange, fileVersion, invalidMetadata, knowledgeYaml, requireDirectory, requireText, storageError, KnowledgeStorageError,
} from "./store-shared.ts";
import type { CatalogDiagnostic } from "./types.ts";

function lineageVersion(entry: CatalogEntry | undefined) {
  if (!entry?.schemaValid) return undefined;
  try {
    const version = fileVersion(entry.source);
    if (!version?.bytes ||
        !isDeepStrictEqual(parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(version.bytes)), entry.document)) {
      return undefined;
    }
    return {
      revision: createHash("sha256").update(entry.fileName).update(":").update(version.revision).digest("hex"),
      digest: createHash("sha256").update(version.bytes).digest("hex"),
    };
  } catch {
    // An unreadable or replaced member must never be eligible for publication.
    return undefined;
  }
}

function lineageLocation(id: string, path: string, file: string, upstreamId: string) {
  return { id, path, file, locator: upstreamId, upstreamId };
}

function lineageDiagnostic(id: string, source: string, path: string, code: string, message: string): CatalogDiagnostic {
  return { kind: "asset", source, path, code, relatedId: id, message };
}

/** Audited lineage attachment from one upstream asset to a set of downstream members. */
export class LineageAttachmentStore {
  readonly #core: CatalogCore;

  constructor(core: CatalogCore) {
    this.#core = core;
  }

  getLineageCandidates(upstreamId: string): LineageCandidates {
    const assets = this.#scanLineageAssets();
    const { version } = this.#lineageUpstream(assets, upstreamId);
    const members: LineageCandidates["members"] = [];
    for (const entry of assets.entries) {
      const paths = locatorPaths(entry.document, upstreamId);
      if (!paths.length) continue;
      const identity = lineageVersion(entry);
      for (const path of paths) {
        const eligible = assets.byId.get(entry.id)?.length === 1 && projectLineageMember(entry.document, upstreamId, path);
        members.push({
          ...lineageLocation(entry.id, path, entry.fileName, upstreamId),
          name: asString(entry.document.display_name) || undefined,
          ...(eligible && identity ? { revision: identity.revision } :
            { problem: "定位重复、已挂载、指向自身、资产身份不唯一或文件不可用。" }),
        });
      }
    }
    return { id: generateUlid(Date.now()), upstreamRevision: version.revision, members };
  }

  previewLineageAttachment(input: unknown): LineagePreview {
    this.#requireLineageRequest(input);
    const prepared = this.#prepareLineage(input, "preview");
    const { members, writes, diagnostics } = this.#inspectLineage(prepared, true);
    if (diagnostics.length) return { members, diagnostics };
    try {
      this.#core.validateProjection(writes, undefined, undefined, this.#lineageProjectionScope(prepared));
      return { members, diagnostics: [] };
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { members, diagnostics: [...error.diagnostics] };
    }
  }

  attachLineage(input: unknown, by: string): LineageRecord {
    this.#requireLineageRequest(input);
    requireText(by, this.#core.directory("change"), "/proposer", "LINEAGE_INPUT");
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(input.id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (!isLineageAttachment(record) || record.proposer !== by || record.document.id !== input.upstreamId ||
            record.lineage_attachment.upstream_revision !== input.upstreamRevision ||
            !isDeepStrictEqual(record.lineage_attachment.members.map(({ id, path, revision }) => ({ id, path, revision })),
              this.#orderedLineageSelection(input))) {
          throw storageError("change", entry.source, "LINEAGE_REQUEST_CONFLICT", "该挂载 ID 已用于其他请求。");
        }
        return this.#settleLineage(record, entry);
      }
      return this.#settleLineage(this.#prepareLineage(input, by));
    });
  }

  getLineageAttachment(id: string): LineageDetail | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    if (!entry) return undefined;
    const record = asChange(entry);
    if (!isLineageAttachment(record)) return undefined;
    return this.lineageDetail(entry, record);
  }

  lineageDetail(entry: CatalogEntry, record: LineageRecord): LineageDetail {
    const { members, writes, diagnostics } = this.#inspectLineage(record);
    if (record.status === "applying" && !diagnostics.length) {
      try {
        this.#core.validateProjection([...writes, this.#core.projection("change", entry.fileName, { ...record, status: "applied" }, knowledgeYaml)],
          undefined, undefined, this.#lineageProjectionScope(record));
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        diagnostics.push(...error.diagnostics);
      }
    }
    return { record, members, diagnostics };
  }

  resumeLineageAttachment(id: string): LineageRecord {
    return this.#core.withCatalogWrite(() => {
      const entry = this.#core.read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isLineageAttachment(record)) {
        throw storageError("change", this.#core.directory("change"), "LINEAGE_NOT_FOUND", `找不到血缘挂载记录 ${id}。`);
      }
      return this.#settleLineage(record, entry);
    });
  }

  #requireLineageRequest(input: unknown): asserts input is LineageRequest {
    if (!isLineageRequest(input)) {
      throw invalidMetadata(this.#core.directory("change"), "/selected", "请选择至少一个下游，并为每个下游提供唯一的定位和预览版本。", "LINEAGE_INPUT");
    }
  }

  #scanLineageAssets() {
    requireDirectory(this.#core.directory("asset"), "asset");
    return scanDocuments(this.#core.root, "asset", this.#core.bundle);
  }

  #lineageUpstream(assets: ReturnType<typeof scanDocuments>, upstreamId: string, revision?: string) {
    const entries = assets.byId.get(upstreamId) ?? [];
    const [entry] = entries;
    const version = lineageVersion(entry);
    const code = revision ? "LINEAGE_STALE_CONFLICT" : "LINEAGE_NOT_FOUND";
    if (entries.length !== 1 || !entry || !version || (revision && version.revision !== revision)) {
      throw new KnowledgeStorageError([lineageDiagnostic(upstreamId, entry?.source ?? this.#core.directory("asset"), "/id",
        code, `上游 ${upstreamId} 的文件不可用、身份不唯一或已变化，请重新读取。`)]);
    }
    return { entry, version };
  }

  #orderedLineageSelection(input: LineageRequest) {
    return input.selected.map(({ id, path, revision }) => ({ id, path, revision })).sort((a, b) => a.id.localeCompare(b.id));
  }

  #prepareLineage(input: LineageRequest, by: string): LineageRecord {
    const { upstreamId, upstreamRevision } = input;
    const assets = this.#scanLineageAssets();
    const upstream = this.#lineageUpstream(assets, upstreamId, upstreamRevision);
    const diagnostics: CatalogDiagnostic[] = [];
    const members: LineageSnapshot[] = [];
    for (const selection of this.#orderedLineageSelection(input)) {
      const { id, path, revision } = selection;
      const entries = assets.byId.get(id) ?? [];
      const [entry] = entries;
      const source = entry?.source ?? this.#core.directory("asset");
      const version = lineageVersion(entry);
      const after = entry && projectLineageMember(entry.document, upstreamId, path);
      if (entries.length > 1 || (entry && locatorPaths(entry.document, upstreamId).includes(path) && !after)) {
        diagnostics.push(lineageDiagnostic(id, source, path, "LINEAGE_AMBIGUOUS", `下游 ${id} 的定位有歧义或已挂载。`));
      } else if (!after || !entry || version?.revision !== revision) {
        diagnostics.push(lineageDiagnostic(id, source, path, "LINEAGE_STALE_CONFLICT", `下游 ${id} 的文件或定位已变化，请重新预览。`));
      } else {
        members.push({ ...selection, file: entry.fileName, digest: version.digest, before: entry.document, after });
      }
    }
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    return {
      schema_version: "1.0", id: input.id, document: { type: "asset", id: upstreamId },
      workflow: "lineage-attachment", origin: "human", operation: "update", status: "applying", proposer: by,
      created_at: new Date(this.#core.nextChangeTime()).toISOString(),
      lineage_attachment: { upstream_file: upstream.entry.fileName, upstream_revision: upstreamRevision,
        upstream_digest: upstream.version.digest, members },
    };
  }

  #inspectLineage(record: LineageRecord, fresh = false, publishedDuringConfirmation?: ReadonlySet<string>) {
    const { document: { id: upstreamId }, lineage_attachment: intent } = record;
    const members: LineagePreview["members"] = [];
    const writes: CatalogWrite[] = [];
    const diagnostics: CatalogDiagnostic[] = [];
    const assets = record.status === "applying" ? this.#scanLineageAssets() : undefined;
    if (assets) {
      const targets = assets.byId.get(upstreamId) ?? [];
      const [target] = targets;
      const version = lineageVersion(target);
      if (targets.length !== 1 || target?.fileName !== intent.upstream_file || version?.digest !== intent.upstream_digest ||
          (fresh && version.revision !== intent.upstream_revision)) {
        diagnostics.push(lineageDiagnostic(upstreamId, target?.source ?? join(this.#core.directory("asset"), intent.upstream_file),
          "/id", "LINEAGE_RECOVERY_CONFLICT", `上游 ${upstreamId} 与首次确认的文件不符。`));
      }
    }
    for (const member of intent.members) {
      const { id, path, file, before, after, digest } = member;
      const location = lineageLocation(id, path, file, upstreamId);
      if (!assets) {
        members.push({ ...location, status: "applied" });
        continue;
      }
      const entries = assets.byId.get(id) ?? [];
      const [entry] = entries;
      const sameFile = entries.length === 1 && entry?.fileName === file;
      const version = sameFile && lineageVersion(entry);
      const trusted = version && lineageMemberMatches(member, upstreamId);
      const published = publishedDuringConfirmation?.has(file) ?? false;
      if (trusted && (!fresh || published) && isDeepStrictEqual(entry?.document, after)) {
        members.push({ ...location, status: "published" });
      } else if (trusted && !published && version.digest === digest && (!fresh || version.revision === member.revision) &&
          isDeepStrictEqual(entry?.document, before)) {
        members.push({ ...location, status: "pending" });
        writes.push(this.#core.projection("asset", file, after, knowledgeYaml));
      } else {
        members.push({ ...location, status: "conflict" });
        const current = entry?.document;
        const expected = Array.isArray(current?.upstream) &&
          current.upstream[Number(path.split("/")[2])]?.asset_id === upstreamId ? after : before;
        const difference = sameFile && current ? firstDifferentPath(expected, current) : "/id";
        diagnostics.push(lineageDiagnostic(id, entry?.source ?? join(this.#core.directory("asset"), file),
          difference || path, "LINEAGE_RECOVERY_CONFLICT", `下游 ${id} 与首次确认的文件或快照不符。`));
      }
    }
    return { members, writes, diagnostics };
  }

  #lineageProjectionScope(record: LineageRecord) {
    const selected = new Map(record.lineage_attachment.members.map(({ file, path }) => [file, path]));
    const assets = this.#scanLineageAssets();
    const unchanged = new Set<string>();
    for (const { id, source, fileName, document, schemaValid } of assets.entries) {
      if (!schemaValid || !Array.isArray(document.upstream)) continue;
      document.upstream.forEach((item: unknown, index: number) => {
        const path = `/upstream/${index}/locator`;
        if (isPlainObject(item) && typeof item.locator === "string" && item.locator !== id && assets.byId.has(item.locator) &&
            selected.get(fileName) !== path) {
          unchanged.add(JSON.stringify([source, path, item.locator]));
        }
      });
    }
    // The ordinary catalog validator still reports these pre-existing paths.
    return (item: CatalogDiagnostic) => item.kind === "asset" && "code" in item && item.code === "CATALOG_LOCATOR_RESOLVED" &&
      unchanged.has(JSON.stringify([item.source, item.path, item.relatedId]));
  }

  #settleLineage(record: LineageRecord, entry?: CatalogEntry): LineageRecord {
    if (record.status === "applied") return record;
    const fresh = !entry;
    const { writes, diagnostics } = this.#inspectLineage(record, fresh);
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    const published = new Set<string>();
    const ignoreDiagnostic = this.#lineageProjectionScope(record);
    const check = (write: CatalogWrite | undefined, settledWrite: CatalogWrite) => {
      const live = this.#inspectLineage(record, fresh, fresh ? published : undefined);
      if (live.diagnostics.length) throw new KnowledgeStorageError(live.diagnostics);
      if (write ? !live.writes.some(({ fileName }) => fileName === write.fileName) : live.writes.length > 0) {
        throw storageError("change", this.#core.directory("change"), "LINEAGE_RECOVERY_CONFLICT", "成员发布状态已变化，请重新读取挂载记录。");
      }
      this.#core.validateProjection([...live.writes, settledWrite], undefined, undefined, ignoreDiagnostic);
      if (write) published.add(write.fileName);
    };
    return this.#core.settleDocumentChange(record, entry, writes, "replace", undefined, { ignoreDiagnostic, check });
  }
}
