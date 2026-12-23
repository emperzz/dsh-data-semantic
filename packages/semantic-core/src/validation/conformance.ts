import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExampleKind, ValidationError } from "../api-types.ts";
import { isYamlFileName } from "../fs/file-names.ts";
import { getSchemaBundle, SchemaLoadError } from "./load-schema.ts";
import type {
  ConformanceFileResult,
  ConformanceSuiteResult,
  SchemaBundle,
} from "./types.ts";
import { validateYaml } from "./validate-yaml.ts";
import type { KnowledgeKind } from "./candidate.ts";

function listFiles(examplesDir: string, kind: ExampleKind): string[] {
  return readdirSync(join(examplesDir, kind))
    .filter((file) => isYamlFileName(file))
    .sort();
}

function readExampleExpectations(examplesDir: string): Record<string, string> {
  const path = join(examplesDir, "invalid", "expectations.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new SchemaLoadError(
      `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SchemaLoadError("expectations.json must be a JSON object");
  }
  const expectations: Record<string, string> = Object.create(null);
  for (const [file, keyword] of Object.entries(parsed)) {
    if (typeof keyword !== "string") {
      throw new SchemaLoadError(
        `expectations.json entry ${file} must be a string keyword`,
      );
    }
    expectations[file] = keyword;
  }
  return expectations;
}

function uniqueKeywords(errors: ValidationError[]): string[] {
  return [...new Set(errors.map((error) => error.keyword))];
}

export function runConformanceSuite(
  kind: KnowledgeKind,
  bundle: SchemaBundle = getSchemaBundle(),
): ConformanceSuiteResult {
  const resource = kind === "asset" ? "" : kind;
  const examplesDir = join(bundle.schemaDir, "examples", resource);
  const validFiles = listFiles(examplesDir, "valid");
  const invalidFiles = listFiles(examplesDir, "invalid");
  const expectations = readExampleExpectations(examplesDir);
  const issues: string[] = [];

  const invalidFileSet = new Set(invalidFiles);
  for (const file of invalidFiles) {
    if (!Object.hasOwn(expectations, file)) {
      issues.push(`${resource ? `${resource}/` : ""}invalid/${file}: no entry in expectations.json`);
    }
  }
  for (const file of Object.keys(expectations).sort()) {
    if (!invalidFileSet.has(file)) {
      issues.push(
        `${resource ? `${resource} ` : ""}expectations.json: entry ${file} has no matching YAML file`,
      );
    }
  }

  function checkExample(file: string, example: ExampleKind): ConformanceFileResult {
    const expectedKeyword = example === "invalid" ? expectations[file] : undefined;
    if (example === "invalid" && !expectedKeyword) {
      return { file, kind: example, ok: false, keywords: [], errors: [], failure: "missing-expectation" };
    }

    const path = join(examplesDir, example, file);
    const { ok, diagnostics, yamlError } = validateYaml(bundle, kind, readFileSync(path, "utf8"), path);
    const result = {
      file, kind: example, keywords: uniqueKeywords(diagnostics), errors: diagnostics,
      ...(expectedKeyword ? { expectedKeyword } : {}),
    };
    if (yamlError) return { ...result, ok: false, yamlError, failure: "yaml-error" };
    if (expectedKeyword) {
      if (ok) return { ...result, ok: false, failure: "expected-fail" };
      if (!result.keywords.includes(expectedKeyword)) return { ...result, ok: false, failure: "keyword-mismatch" };
    } else if (!ok) {
      return { ...result, ok: false, failure: "expected-pass" };
    }
    return { ...result, ok: true };
  }

  const valid = validFiles.map(file => checkExample(file, "valid"));
  const invalid = invalidFiles.map(file => checkExample(file, "invalid"));
  return {
    valid: { total: valid.length, passed: valid.filter(result => result.ok).length },
    invalid: { total: invalid.length, passed: invalid.filter(result => result.ok).length },
    files: [...valid, ...invalid],
    issues,
  };
}
