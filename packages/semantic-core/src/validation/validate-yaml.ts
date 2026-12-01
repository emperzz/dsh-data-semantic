import { parse, YAMLParseError } from "yaml";
import type { YamlError } from "../api-types.ts";
import type { SchemaBundle } from "./types.ts";
import { validateCandidate, type CandidateValidation, type KnowledgeKind } from "./candidate.ts";

export interface YamlValidationResult extends CandidateValidation {
  yamlError?: YamlError;
}

function firstLine(message: string): string {
  return message.split("\n")[0]!.trim();
}

export function toYamlError(error: unknown): YamlError {
  if (error instanceof YAMLParseError) {
    const position = error.linePos?.[0];
    return {
      line: position?.line ?? 1,
      column: position?.col ?? 1,
      message: firstLine(error.message).replace(
        /\s+at line \d+, column \d+:?$/,
        "",
      ),
    };
  }
  return {
    line: 1,
    column: 1,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Parse YAML then validate the document. A YAML syntax error short-circuits
 * Ajv and is reported through `yamlError` with line/column information.
 */
export function validateYaml(
  bundle: SchemaBundle,
  kind: KnowledgeKind,
  text: string,
  source: string,
): YamlValidationResult {
  let data: unknown;
  try {
    data = parse(text, { uniqueKeys: true, strict: true });
  } catch (error) {
    return { ok: false, diagnostics: [], yamlError: toYamlError(error) };
  }
  return validateCandidate(kind, data, { bundle, source });
}
