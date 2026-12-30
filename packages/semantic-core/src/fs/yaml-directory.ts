
import { readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { CatalogRuleDiagnostic } from "../catalog/types.ts";
import type { KnowledgeKind } from "../validation/candidate.ts";
import { toYamlError } from "../validation/validate-yaml.ts";
import { isHiddenFile, isYamlFileName } from "./file-names.ts";

export interface YamlFile {
  source: string;
  fileName: string;
  document: unknown;
}

export interface YamlWrite {
  fileName: string;
  text: string;
}

export interface YamlDirectoryScan {
  files: YamlFile[];
  directoryNames: readonly string[];
  total: number;
  diagnostics: CatalogRuleDiagnostic[];
}

/** Apply an in-memory write to a directory already read for this operation. */
export function projectYamlDirectory(directory: string, kind: KnowledgeKind, baseline: YamlDirectoryScan,
  writes: readonly YamlWrite[], removed?: string): YamlDirectoryScan {
  if (!writes.length && !removed) return baseline;
  const projected = new Map(writes.map(({ fileName, text }) => [fileName, text]));
  const sources = new Set([...projected.keys()].map((name) => join(directory, name)));
  if (removed) sources.add(join(directory, removed));
  const diagnostics = baseline.diagnostics.filter(({ source }) => !sources.has(source));
  const files = baseline.files.filter(({ source }) => !sources.has(source));
  const replaced = new Set([
    ...baseline.files.filter(({ source }) => sources.has(source)).map(({ source }) => source),
    ...baseline.diagnostics.filter(({ source }) => sources.has(source)).map(({ source }) => source),
  ]);
  for (const [fileName, text] of projected) {
    readYamlText(kind, fileName, join(directory, fileName), text, files, diagnostics);
  }
  files.sort((left, right) => left.fileName < right.fileName ? -1 : Number(left.fileName > right.fileName));
  return { ...baseline, files, total: baseline.total + projected.size - replaced.size, diagnostics };
}

const maxMetricBytes = 5 * 1024 * 1024;

function readYamlText(kind: KnowledgeKind, fileName: string, source: string, text: string,
  files: YamlFile[], diagnostics: CatalogRuleDiagnostic[]) {
  if (kind === "metric" && Buffer.byteLength(text) > maxMetricBytes) {
    diagnostics.push({ kind, source, code: "METRIC_FILE_TOO_LARGE", message: "File exceeds the " + maxMetricBytes + "-byte limit" });
    return;
  }
  try {
    files.push({ source, fileName, document: parse(text, { uniqueKeys: true, strict: true }) });
  } catch (error) {
    diagnostics.push({ kind, source, code: "CATALOG_YAML", ...toYamlError(error) });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read files in name order and keep scanning after an individual file fails. */
export function readYamlDirectory(directory: string, kind: KnowledgeKind, writes: readonly YamlWrite[] = [], removed?: string): YamlDirectoryScan {
  const files: YamlFile[] = [];
  const diagnostics: CatalogRuleDiagnostic[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      diagnostics.push({ kind, source: directory, code: "CATALOG_READ_DIRECTORY", message: messageOf(error) });
    }
    return { files, directoryNames: [], total: 0, diagnostics };
  }

  const projected = new Map(writes.map(({ fileName, text }) => [fileName, text]));
  const names = new Set(entries
    .filter((entry) => entry.name !== removed && entry.isFile() && isYamlFileName(entry.name) && !isHiddenFile(entry.name))
    .map((entry) => entry.name));
  for (const fileName of projected.keys()) names.add(fileName);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const fileName of [...names].sort()) {
    const source = join(directory, fileName);
    let text: string;
    try {
      const proposed = projected.get(fileName);
      if (kind === "metric" && proposed === undefined && statSync(source).size > maxMetricBytes) {
        diagnostics.push({ kind, source, code: "METRIC_FILE_TOO_LARGE", message: "File exceeds the " + maxMetricBytes + "-byte limit" });
        continue;
      }
      text = proposed ?? decoder.decode(readFileSync(source));
    } catch (error) {
      diagnostics.push({ kind, source, code: "CATALOG_READ_FILE", message: messageOf(error) });
      continue;
    }

    readYamlText(kind, fileName, source, text, files, diagnostics);
  }

  return { files, directoryNames: entries.map(({ name }) => name), total: names.size, diagnostics };
}
