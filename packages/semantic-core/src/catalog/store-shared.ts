import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ProposalDiagnostic, ProposalWarning } from "../changes/proposal-batch.ts";
import type { ChangeRecord, QueryEvidence } from "../changes/types.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import { assetFileName } from "../fs/file-names.ts";
import type { KnowledgeKind } from "../validation/candidate.ts";
import { catalogDirectories, type CatalogBaseline, type CatalogEntry, type scanDocuments } from "./scan.ts";
import type { ProposalComparison } from "./proposal-comparison.ts";
import type { CatalogDiagnostic } from "./types.ts";
import type { BoundProposal, KnowledgeBinding, KnowledgeNames } from "./knowledge-references.ts";

export const knowledgeKinds = Object.keys(catalogDirectories) as KnowledgeKind[];
// Snapshots can repeat objects from the proposal or baseline.
export const reviewYaml = { aliasDuplicateObjects: false };
// Block scalars can discard indentation from a body made entirely of whitespace.
export const knowledgeYaml = { ...reviewYaml, blockQuote: false } as const;
export const assistant = "dsh-assistant";

export type CandidateResolver = (input: JsonObject) => BoundProposal;

export type QueryEvidenceResolver = (session: string, ref: string) =>
  { query: QueryEvidence } | { code: string; message: string };

export interface ProposalContext {
  names: KnowledgeNames;
  bindings: KnowledgeBinding[];
  evidenceChecks?: { query: QueryEvidenceResolver; canCiteUser?: () => boolean };
  baseline: CatalogBaseline;
  comparison: ProposalComparison;
  warnings: ProposalWarning[];
  beforePublish?: () => void;
  changes: ReturnType<typeof scanDocuments>;
  reservedId?: string;
  preview?: { candidate?: JsonObject };
}

export class KnowledgeStorageError extends Error {
  readonly diagnostics: readonly CatalogDiagnostic[];
  warnings?: ProposalWarning[];
  readonly candidateSource?: string;

  constructor(diagnostics: readonly CatalogDiagnostic[], options?: ErrorOptions, candidateSource?: string) {
    super(diagnostics.map(({ source, message }) => source + ": " + message).join("\n"), options);
    this.name = "KnowledgeStorageError";
    this.diagnostics = diagnostics;
    this.candidateSource = candidateSource;
  }
}

export function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export function storageError(kind: KnowledgeKind | "catalog", source: string, code: string, message: string, cause?: unknown) {
  return new KnowledgeStorageError([{ kind, source, code, message }], { cause });
}

export function requireDirectory(path: string, kind: KnowledgeKind): void {
  try {
    // A resource directory is part of this catalog, including on Windows where
    // a directory junction can otherwise point the scanner at another catalog.
    if (lstatSync(path).isDirectory()) return;
  } catch (error) {
    throw storageError(kind, path, "STORAGE_DIRECTORY", "Cannot access the resource directory", error);
  }
  throw storageError(kind, path, "STORAGE_DIRECTORY", "The resource path must be a directory");
}

export function fileNameFor(kind: KnowledgeKind, id: string, document: JsonObject): string {
  if (kind === "asset") {
    return assetFileName(document.kind, id);
  }
  return id + ".yaml";
}

export function withWriteLock<T>(root: string, write: () => T): T {
  const lock = join(root, ".write-lock");
  try {
    mkdirSync(lock);
  } catch (error) {
    if (codeOf(error) === "EEXIST") {
      throw storageError("catalog", lock, "CATALOG_BUSY", "The catalog is already locked for writing", error);
    }
    throw storageError("catalog", lock, "STORAGE_LOCK", "Cannot acquire the catalog write lock", error);
  }

  let failure: unknown;
  let committed = false;
  try {
    const result = write();
    committed = true;
    return result;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      rmdirSync(lock);
    } catch (error) {
      if (committed) {
        throw storageError("catalog", lock, "STORAGE_COMMITTED_LOCK",
          "The catalog operation completed but the write lock could not be released", error);
      }
      const diagnostics = failure instanceof KnowledgeStorageError ? failure.diagnostics : [];
      throw new KnowledgeStorageError([
        ...diagnostics,
        { kind: "catalog", source: lock, code: "STORAGE_LOCK_RELEASE", message: "Cannot release the catalog write lock" },
      ], { cause: new AggregateError([failure, error]) });
    }
  }
}

export function requireUnoccupiedPath(kind: KnowledgeKind, target: string): void {
  try {
    if (lstatSync(target, { throwIfNoEntry: false }) === undefined) return;
  } catch (error) {
    throw storageError(kind, target, "STORAGE_PATH", "Cannot check the target path", error);
  }
  throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
}

export function asChange(entry: CatalogEntry): ChangeRecord {
  return entry.document as unknown as ChangeRecord;
}

export function openProposalConflict(record: ChangeRecord, source: string, code: string, path?: string) {
  const { type, id } = record.document;
  return new KnowledgeStorageError([{ kind: "change", source, code, relatedId: id, ...(path && { path }),
    message: `${type} ${id} 已有变更 ${record.id}（${record.status}）。请用 get_knowledge_change 回查原变更，勿重复提交。` }]);
}

export function publishedTarget(id: string) {
  return `目标 ${id} 已发布（published）。请用 get_knowledge 回查定义，复用或更新。`;
}

export function fileVersion(path: string): { revision: string; bytes?: Buffer } | undefined {
  const options = { bigint: true, throwIfNoEntry: false } as const;
  const stat = lstatSync(path, options);
  if (!stat) return undefined;
  if (!stat.isFile()) return { revision: "" };
  const identity = [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size];
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd, options);
    if (!opened.isFile() || !isDeepStrictEqual(identity, [opened.dev, opened.ino, opened.birthtimeNs, opened.mtimeNs, opened.size])) {
      return { revision: "" };
    }
    const bytes = readFileSync(fd);
    const current = lstatSync(path, options);
    if (!current?.isFile() ||
        !isDeepStrictEqual(identity, [current.dev, current.ino, current.birthtimeNs, current.mtimeNs, current.size])) return { revision: "" };
    return { revision: createHash("sha256").update(identity.join(":")).update(bytes).digest("hex"), bytes };
  } finally {
    closeSync(fd);
  }
}

export function requireText(value: unknown, source: string, path: string, code?: string): asserts value is string {
  if (typeof value === "string" && value.trim()) return;
  throw invalidMetadata(source, path, "Expected non-blank text", code);
}

export function requireProposalMetadata(
  { proposer, rationale, dshSessionId }: { proposer: unknown; rationale: unknown; dshSessionId: unknown },
  source: string, code?: string,
) {
  requireText(proposer, source, "/proposer", code);
  requireText(rationale, source, "/rationale", code);
  requireText(dshSessionId, source, "/dsh_session_id", code);
}

export function invalidMetadata(source: string, path: string, message: string, code = "ASSET_CREATION_METADATA"): KnowledgeStorageError {
  return new KnowledgeStorageError([{
    kind: "change", source, path, code, message,
  }]);
}

// Compare only the dimensions this patch replaces. The full live document
// remains the approval baseline, including unrelated intervening changes.
export function requireUpdateBefore(source: string, base: JsonObject, proposal: JsonObject, before: unknown) {
  if (!isPlainObject(before)) {
    throw invalidMetadata(source, "/before", "普通更新须按 proposal 的每个顶层键填写读取原值 before，缺省用 JSON null。", "UPDATE_BEFORE_REQUIRED");
  }
  for (const key of new Set([...Object.keys(proposal), ...Object.keys(before)])) {
    const path = "/before/" + key.replace(/~/gu, "~0").replace(/\//gu, "~1");
    if (!Object.hasOwn(before, key) || !Object.hasOwn(proposal, key)) {
      throw invalidMetadata(source, path, "before 须与 proposal 的顶层键完全相同，原值缺省用 JSON null。", "UPDATE_BEFORE_KEYS");
    }
    if (!isDeepStrictEqual(before[key], Object.hasOwn(base, key) ? base[key] : null)) {
      throw invalidMetadata(source, path, "与当前原值不符，请用 get_knowledge 重读目标，保留并发修改并重算补丁。核对 JSON 类型，用新 read_ref，不猜 before。", "UPDATE_BEFORE_CONFLICT");
    }
  }
}

export function proposalDiagnostics(error: unknown): ProposalDiagnostic[] {
  if (!(error instanceof KnowledgeStorageError)) {
    return [{ code: "STORAGE_PROPOSAL", message: "语义服务无法完成此条目。" }];
  }
  return error.diagnostics.map((item) => ({
    ...("relatedId" in item && item.relatedId ? { relatedId: item.relatedId } : {}),
    ...("code" in item ? { code: item.code } : {}), ...(item.path ? { path: item.path } : {}), message: item.message,
  }));
}
