import { createHash } from "node:crypto";

/**
 * Single source of truth for file-name predicates. Scanning stays tolerant
 * (`.yml` participates and surfaces as a naming issue), while writes and
 * canonical identity checks accept only `<id>.yaml`.
 */
const YAML_FILE = /\.ya?ml$/i;

export function isYamlFileName(fileName: string): boolean {
  return YAML_FILE.test(fileName);
}

export function isHiddenFile(fileName: string): boolean {
  return fileName.startsWith(".");
}

export function isTolerantIdFileName(
  fileName: string,
  id: string,
): boolean {
  return id !== "" && (fileName === `${id}.yaml` || fileName === `${id}.yml`);
}

export function isCanonicalIdFileName(
  fileName: string,
  id: string,
): boolean {
  return id !== "" && fileName === `${id}.yaml`;
}

export function assetFileName(kind: unknown, id: string, extension = ".yaml"): string {
  const digest = createHash("sha256").update(id).digest("hex");
  return `${kind}__${id.slice(0, 160)}__${digest}${extension}`;
}
