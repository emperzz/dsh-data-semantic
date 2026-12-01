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
  const files: ConformanceFileResult[] = [];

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

  let validPassed = 0;
  for (const file of validFiles) {
    const path = join(examplesDir, "valid", file);
    const result = validateYaml(bundle, kind, readFileSync(path, "utf8"), path);

    if (result.yamlError) {
      files.push({
        file,
        kind: "valid",
        ok: false,
        keywords: [],
        errors: [],
        yamlError: result.yamlError,
        failure: "yaml-error",
      });
      continue;
    }
    if (result.ok) {
      validPassed += 1;
      files.push({ file, kind: "valid", ok: true, keywords: [], errors: [] });
      continue;
    }
    files.push({
      file,
      kind: "valid",
      ok: false,
      keywords: uniqueKeywords(result.diagnostics),
      errors: result.diagnostics,
      failure: "expected-pass",
    });
  }

  let invalidPassed = 0;
  for (const file of invalidFiles) {
    const expectedKeyword = expectations[file];
    if (!expectedKeyword) {
      files.push({
        file,
        kind: "invalid",
        ok: false,
        keywords: [],
        errors: [],
        failure: "missing-expectation",
      });
      continue;
    }

    const path = join(examplesDir, "invalid", file);
    const result = validateYaml(bundle, kind, readFileSync(path, "utf8"), path);

    if (result.yamlError) {
      files.push({
        file,
        kind: "invalid",
        ok: false,
        expectedKeyword,
        keywords: [],
        errors: [],
        yamlError: result.yamlError,
        failure: "yaml-error",
      });
      continue;
    }
    if (result.ok) {
      files.push({
        file,
        kind: "invalid",
        ok: false,
        expectedKeyword,
        keywords: [],
        errors: [],
        failure: "expected-fail",
      });
      continue;
    }

    const keywords = uniqueKeywords(result.diagnostics);
    if (!keywords.includes(expectedKeyword)) {
      files.push({
        file,
        kind: "invalid",
        ok: false,
        expectedKeyword,
        keywords,
        errors: result.diagnostics,
        failure: "keyword-mismatch",
      });
      continue;
    }

    invalidPassed += 1;
    files.push({
      file,
      kind: "invalid",
      ok: true,
      expectedKeyword,
      keywords,
      errors: result.diagnostics,
    });
  }

  return {
    valid: { total: validFiles.length, passed: validPassed },
    invalid: { total: invalidFiles.length, passed: invalidPassed },
    files,
    issues,
  };
}
