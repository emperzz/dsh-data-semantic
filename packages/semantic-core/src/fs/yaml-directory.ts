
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

interface YamlDirectoryScan {
  files: YamlFile[];
  total: number;
  diagnostics: CatalogRuleDiagnostic[];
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
    return { files, total: 0, diagnostics };
  }

  const projected = new Map(writes.map(({ fileName, text }) => [fileName, text]));
  const names = new Set(entries
    .filter((entry) => entry.name !== removed && entry.isFile() && isYamlFileName(entry.name) && !isHiddenFile(entry.name))
    .map((entry) => entry.name));
  for (const fileName of projected.keys()) names.add(fileName);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const maxBytes = 5 * 1024 * 1024;
  for (const fileName of [...names].sort()) {
    const source = join(directory, fileName);
    let text: string;
    try {
      const proposed = projected.get(fileName);
      if (kind === "metric" && (proposed === undefined ? statSync(source).size : Buffer.byteLength(proposed)) > maxBytes) {
        diagnostics.push({ kind, source, code: "METRIC_FILE_TOO_LARGE", message: "File exceeds the " + maxBytes + "-byte limit" });
        continue;
      }
      text = proposed ?? decoder.decode(readFileSync(source));
    } catch (error) {
      diagnostics.push({ kind, source, code: "CATALOG_READ_FILE", message: messageOf(error) });
      continue;
    }

    try {
      files.push({ source, fileName, document: parse(text, { uniqueKeys: true, strict: true }) });
    } catch (error) {
      diagnostics.push({ kind, source, code: "CATALOG_YAML", ...toYamlError(error) });
    }
  }

  return { files, total: names.size, diagnostics };
}
