import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { stringify } from "yaml";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import { getSchemaBundle } from "../validation/load-schema.ts";
import { catalogDirectories, scanDocuments, type CatalogEntry } from "./scan.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectCatalog } from "./validate-catalog.ts";

const knowledgeKinds = Object.keys(catalogDirectories) as KnowledgeKind[];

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

function withWriteLock(root: string, write: () => void): void {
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
    write();
    committed = true;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      rmdirSync(lock);
    } catch (error) {
      if (committed) {
        throw storageError("catalog", lock, "STORAGE_COMMITTED_LOCK",
          "The YAML was published but the catalog write lock could not be released", error);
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
  let occupied: boolean;
  try {
    occupied = lstatSync(target, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    throw storageError(kind, target, "STORAGE_PATH", "Cannot check the target path", error);
  }
  if (occupied) throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
}

/** File-backed knowledge storage for domain services. */
export class KnowledgeStore {
  readonly #root: string;
  readonly #bundle = getSchemaBundle();

  constructor(catalogRoot: string) {
    if (!catalogRoot.trim()) {
      throw storageError("catalog", catalogRoot, "STORAGE_ROOT", "An explicit catalog directory is required");
    }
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

  #write(operation: "create" | "replace", kind: KnowledgeKind, document: unknown, expectedId?: string): void {
    const directory = this.#directory(kind);
    let snapshot: unknown;
    try {
      // Validate and serialize the same data, independent of caller-side
      // getters and YAML's optional toJSON conversion.
      snapshot = structuredClone(document);
    } catch (error) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Cannot copy knowledge document data", error);
    }
    const candidate = validateCandidate(kind, snapshot, { bundle: this.#bundle, source: directory });
    if (!candidate.ok) throw new KnowledgeStorageError(candidate.diagnostics);
    if (!isPlainObject(snapshot)) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Expected a knowledge document");
    }
    const id = asString(snapshot.id);
    if (operation === "replace" && id !== expectedId) {
      throw storageError(kind, directory, "STORAGE_ID_CHANGED", `Cannot replace document "${expectedId}" with ID "${id}"`);
    }
    const text = stringify(snapshot, { lineWidth: 0, indent: 2 });

    withWriteLock(this.#root, () => {
      for (const resourceKind of knowledgeKinds) {
        requireDirectory(this.#directory(resourceKind), resourceKind);
      }
      const matches = scanDocuments(this.#root, kind, this.#bundle).byId.get(id) ?? [];
      if (matches.length > (operation === "create" ? 0 : 1)) throw this.#duplicate(kind, id, matches);
      const existing = matches[0];
      if (operation === "replace" && !existing) {
        throw storageError(kind, directory, "STORAGE_NOT_FOUND", `Document "${id}" does not exist`);
      }
      const fileName = existing?.fileName ?? fileNameFor(kind, id, snapshot);
      const target = join(directory, fileName);
      if (operation === "create") requireUnoccupiedPath(kind, target);
      const report = inspectCatalog(this.#root, this.#bundle, { kind, fileName, text });
      if (!report.ok) throw new KnowledgeStorageError(report.diagnostics);

      try {
        publishYaml(target, text, operation);
      } catch (error) {
        if (operation === "create" && codeOf(error) === "EEXIST") {
          throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied", error);
        }
        throw storageError(kind, target, "STORAGE_PUBLISH", "Cannot publish the YAML file", error);
      }
    });
  }
}
