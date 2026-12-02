import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify, type CreateNodeOptions } from "yaml";
import {
  isAssetCreation,
  type AssetCreationInput,
  type AssetCreationRecord,
  type AssetCreationReviewInput,
} from "../changes/asset-creation.ts";
import type { ChangeRecord, ChangeReview } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import { getSchemaBundle } from "../validation/load-schema.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { catalogDirectories, scanDocuments, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectCatalog } from "./validate-catalog.ts";

const knowledgeKinds = Object.keys(catalogDirectories) as KnowledgeKind[];
// A proposal and its after snapshot each store a complete document.
const assetCreationYaml = { aliasDuplicateObjects: false };

export class KnowledgeStorageError extends Error {
  readonly diagnostics: readonly CatalogDiagnostic[];

  constructor(diagnostics: readonly CatalogDiagnostic[], options?: ErrorOptions) {
    super(diagnostics.map(({ source, message }) => source + ": " + message).join("\n"), options);
    this.name = "KnowledgeStorageError";
    this.diagnostics = diagnostics;
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function storageError(kind: KnowledgeKind | "catalog", source: string, code: string, message: string, cause?: unknown) {
  return new KnowledgeStorageError([{ kind, source, code, message }], { cause });
}

function requireDirectory(path: string, kind: KnowledgeKind): void {
  try {
    // A resource directory is part of this catalog, including on Windows where
    // a directory junction can otherwise point the scanner at another catalog.
    if (lstatSync(path).isDirectory()) return;
  } catch (error) {
    throw storageError(kind, path, "STORAGE_DIRECTORY", "Cannot access the resource directory", error);
  }
  throw storageError(kind, path, "STORAGE_DIRECTORY", "The resource path must be a directory");
}

function fileNameFor(kind: KnowledgeKind, id: string, document: JsonObject): string {
  if (kind === "asset") {
    const digest = createHash("sha256").update(id).digest("hex");
    return `${document.kind}__${id.slice(0, 160)}__${digest}.yaml`;
  }
  return id + ".yaml";
}

function withWriteLock<T>(root: string, write: () => T): T {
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

function requireUnoccupiedPath(kind: KnowledgeKind, target: string): void {
  try {
    if (lstatSync(target, { throwIfNoEntry: false }) === undefined) return;
  } catch (error) {
    throw storageError(kind, target, "STORAGE_PATH", "Cannot check the target path", error);
  }
  throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
}

function asChange(entry: CatalogEntry): ChangeRecord {
  return entry.document as unknown as ChangeRecord;
}

function requireText(value: unknown, source: string, path: string): asserts value is string {
  if (typeof value === "string" && value.trim()) return;
  throw invalidMetadata(source, path, "Expected non-blank text");
}

function invalidMetadata(source: string, path: string, message: string): KnowledgeStorageError {
  return new KnowledgeStorageError([{
    kind: "change", source, path, code: "ASSET_CREATION_METADATA", message,
  }]);
}

/** File-backed knowledge storage for domain services. */
export class KnowledgeStore {
  readonly #root: string;
  readonly #bundle: SchemaBundle;

  constructor(catalogRoot: string, { bundle = getSchemaBundle() }: { bundle?: SchemaBundle } = {}) {
    if (!catalogRoot.trim()) {
      throw storageError("catalog", catalogRoot, "STORAGE_ROOT", "An explicit catalog directory is required");
    }
    this.#bundle = bundle;
    const root = resolve(catalogRoot);
    try {
      mkdirSync(root, { recursive: true });
      this.#root = realpathSync.native(root);
    } catch (error) {
      throw storageError("catalog", root, "STORAGE_ROOT", "Cannot initialize the catalog directory", error);
    }
    for (const kind of knowledgeKinds) {
      const directory = this.#directory(kind);
      try {
        mkdirSync(directory, { recursive: true });
      } catch (error) {
        throw storageError(kind, directory, "STORAGE_DIRECTORY", "Cannot initialize the resource directory", error);
      }
      requireDirectory(directory, kind);
    }
  }

  list(kind: KnowledgeKind): JsonObject[] {
    return this.#read(kind).entries.map(({ document }) => document);
  }

  get(kind: KnowledgeKind, id: string): JsonObject | undefined {
    return this.#read(kind).byId.get(id)?.[0]?.document;
  }

  create(kind: KnowledgeKind, document: unknown): void {
    this.#write("create", kind, document);
  }

  replace(kind: KnowledgeKind, id: string, document: unknown): void {
    this.#write("replace", kind, document, id);
  }

  listAssetCreations(): AssetCreationRecord[] {
    return this.#read("change").entries.map(asChange).filter(isAssetCreation);
  }

  getAssetCreation(id: string): AssetCreationRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetCreation(record) ? record : undefined;
  }

  submitAssetCreation(input: AssetCreationInput): AssetCreationRecord {
    const source = this.#directory("change");
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request");
    const { asset, proposer, rationale, evidence, dshSessionId } = this.#copy("change", input);
    requireText(proposer, source, "/proposer");
    requireText(rationale, source, "/rationale");
    if (dshSessionId !== undefined) requireText(dshSessionId, source, "/dsh_session_id");
    const candidate = this.#validateDocument("asset", asset);
    const id = asString(candidate.id);
    const assetWrite = this.#projection("asset", fileNameFor("asset", id, candidate), candidate, assetCreationYaml);

    return this.#withCatalogWrite(() => {
      this.#checkAssetTarget(id, assetWrite);
      const changes = this.#read("change");
      if (changes.entries.map(asChange).some((record) =>
        record.operation === "create" && record.status === "pending" &&
        record.document.type === "asset" && record.document.id === id)) {
        throw storageError("change", source, "ASSET_CREATION_PENDING", `Asset "${id}" already has a pending creation proposal`);
      }
      const now = Date.now();
      const record: AssetCreationRecord = {
        schema_version: "1.0",
        id: generateUlid(now),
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
      this.#validateDocument("change", record);
      const changeWrite = this.#projection("change", record.id + ".yaml", record, assetCreationYaml);
      requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#validateProjection(assetWrite);
      this.#validateProjection(changeWrite);
      const persisted = parse(changeWrite.text) as AssetCreationRecord;
      this.#publish(changeWrite, "create");
      return persisted;
    });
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
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetCreation(record)) {
        throw storageError("change", this.#directory("change"), "ASSET_CREATION_NOT_FOUND",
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
      if (!isPlainObject(input)) throw invalidMetadata(entry.source, "/review", "Expected a review request");
      const { by, note } = input;
      requireText(by, entry.source, "/review/by");
      if (note !== undefined) requireText(note, entry.source, "/review/note");
      const review: ChangeReview = { by, at: new Date().toISOString(), outcome, ...(note === undefined ? {} : { note }) };
      if (outcome === "rejected") {
        const rejected: AssetCreationRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, assetCreationYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }

      const applying: AssetCreationRecord = {
        ...record, status: "applying", review, apply: { at: review.at, after: record.proposal },
      };
      return this.#publishApproval(entry, applying);
    });
  }

  #publishApproval(entry: CatalogEntry, applying: AssetCreationRecord): AssetCreationRecord {
    const { apply, document, review } = applying;
    if (!apply || apply.after.id !== document.id || review?.outcome !== "approved" || review.automatic ||
        apply.at !== review.at || !isDeepStrictEqual(apply.after, applying.proposal)) {
      throw storageError("change", entry.source, "ASSET_CREATION_RECOVERY_CONFLICT",
        "The stored approval does not match the asset creation proposal");
    }
    const candidate = this.#validateDocument("asset", apply.after);
    const assetWrite = this.#projection("asset", fileNameFor("asset", document.id, candidate), candidate, assetCreationYaml);
    const continuing = entry.document.status === "applying";
    const existing = this.#checkAssetTarget(document.id, assetWrite, continuing ? candidate : undefined);
    const applied: AssetCreationRecord = { ...applying, status: "applied" };
    const settledWrite = this.#projection("change", entry.fileName, applied, assetCreationYaml);
    this.#validateProjection(...(existing ? [settledWrite] : [assetWrite, settledWrite]));

    if (!continuing) this.#publish(this.#projection("change", entry.fileName, applying, assetCreationYaml), "replace");
    if (!existing) this.#publish(assetWrite, "create");
    this.#publish(settledWrite, "replace");
    return applied;
  }

  #checkAssetTarget(id: string, write: CatalogWrite, recoverySnapshot?: JsonObject): boolean {
    const directory = this.#directory("asset");
    const entries = this.#read("asset").byId.get(id) ?? [];
    const existing = entries[0];
    if (existing) {
      if (!recoverySnapshot) {
        throw storageError("asset", existing.source, "ASSET_CREATION_TARGET_EXISTS", `Asset "${id}" already exists`);
      }
      if (existing.fileName !== write.fileName || !isDeepStrictEqual(existing.document, recoverySnapshot)) {
        throw storageError("asset", existing.source, "ASSET_CREATION_RECOVERY_CONFLICT",
          `Existing asset "${id}" does not match the stored approval snapshot and path`);
      }
      return true;
    }
    requireUnoccupiedPath("asset", join(directory, write.fileName));
    return false;
  }

  #read(kind: KnowledgeKind) {
    requireDirectory(this.#directory(kind), kind);
    const scan = scanDocuments(this.#root, kind, this.#bundle);
    if (scan.diagnostics.length) throw new KnowledgeStorageError(scan.diagnostics);
    for (const [id, matches] of scan.byId) {
      if (matches.length > 1) throw this.#duplicate(kind, id, matches);
    }
    return scan;
  }

  #directory(kind: KnowledgeKind): string {
    return join(this.#root, catalogDirectories[kind]);
  }

  #duplicate(kind: KnowledgeKind, id: string, matches: CatalogEntry[]): KnowledgeStorageError {
    return new KnowledgeStorageError(matches.map(({ source }) => ({
      kind, source, code: "STORAGE_DUPLICATE_ID", path: "/id", message: `Document ID "${id}" already exists`,
    })));
  }

  #copy<T>(kind: KnowledgeKind, document: T): T {
    const directory = this.#directory(kind);
    try {
      // Validate and serialize the same data, independent of caller-side
      // getters and YAML's optional toJSON conversion.
      return structuredClone(document);
    } catch (error) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Cannot copy knowledge document data", error);
    }
  }

  #validateDocument(kind: KnowledgeKind, document: unknown): JsonObject {
    const directory = this.#directory(kind);
    const candidate = validateCandidate(kind, document, { bundle: this.#bundle, source: directory });
    if (!candidate.ok) throw new KnowledgeStorageError(candidate.diagnostics);
    if (!isPlainObject(document)) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Expected a knowledge document");
    }
    return document;
  }

  #projection(
    kind: KnowledgeKind,
    fileName: string,
    document: JsonObject | ChangeRecord,
    options?: CreateNodeOptions,
  ): CatalogWrite {
    return { kind, fileName, text: stringify(document, { lineWidth: 0, indent: 2, ...options }) };
  }

  #validateProjection(...writes: CatalogWrite[]): void {
    const report = inspectCatalog(this.#root, this.#bundle, writes);
    if (!report.ok) throw new KnowledgeStorageError(report.diagnostics);
  }

  #publish({ kind, fileName, text }: CatalogWrite, operation: "create" | "replace"): void {
    const target = join(this.#directory(kind), fileName);
    try {
      publishYaml(target, text, operation);
    } catch (error) {
      if (operation === "create" && codeOf(error) === "EEXIST") {
        throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied", error);
      }
      throw storageError(kind, target, "STORAGE_PUBLISH", "Cannot publish the YAML file", error);
    }
  }

  #withCatalogWrite<T>(write: () => T): T {
    return withWriteLock(this.#root, () => {
      for (const kind of knowledgeKinds) requireDirectory(this.#directory(kind), kind);
      return write();
    });
  }

  #write(operation: "create" | "replace", kind: KnowledgeKind, document: unknown, expectedId?: string): void {
    const directory = this.#directory(kind);
    const snapshot = this.#validateDocument(kind, this.#copy(kind, document));
    const id = asString(snapshot.id);
    if (operation === "replace" && id !== expectedId) {
      throw storageError(kind, directory, "STORAGE_ID_CHANGED", `Cannot replace document "${expectedId}" with ID "${id}"`);
    }

    this.#withCatalogWrite(() => {
      const matches = scanDocuments(this.#root, kind, this.#bundle).byId.get(id) ?? [];
      if (matches.length > (operation === "create" ? 0 : 1)) throw this.#duplicate(kind, id, matches);
      const existing = matches[0];
      if (operation === "replace" && !existing) {
        throw storageError(kind, directory, "STORAGE_NOT_FOUND", `Document "${id}" does not exist`);
      }
      if (kind === "change" && (isAssetCreation(snapshot as unknown as ChangeRecord) ||
          (existing?.schemaValid && isAssetCreation(asChange(existing))))) {
        throw storageError(kind, existing?.source ?? directory, "ASSET_CREATION_WORKFLOW_REQUIRED",
          "Use the asset creation proposal and review workflow to write this record");
      }
      const fileName = existing?.fileName ?? fileNameFor(kind, id, snapshot);
      if (operation === "create") requireUnoccupiedPath(kind, join(directory, fileName));
      const write = this.#projection(kind, fileName, snapshot);
      this.#validateProjection(write);
      this.#publish(write, operation);
    });
  }
}
