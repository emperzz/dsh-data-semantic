import { readFileSync } from "node:fs";
import { MODEL_SCHEMA_VERSION } from "./contract.ts";

export const SEMANTIC_TYPE_IDS = [
  "identifier",
  "measure",
  "dimension",
  "enum",
  "temporal",
  "text",
  "other",
] as const;

export type SemanticTypeId = (typeof SEMANTIC_TYPE_IDS)[number];

export interface ModelManifestField {
  path: string;
  label: string;
  description: string;
}

export interface ModelManifestGroup {
  id: string;
  label: string;
  label_en: string;
  description: string;
  fields: ModelManifestField[];
}

export interface ModelManifest {
  schema_version: string;
  groups: ModelManifestGroup[];
}

export interface SemanticTypeManifest {
  id: SemanticTypeId;
  label: string;
  description: string;
  examples: string[];
  data_type_hints: string[];
}

export interface FieldModelManifest extends ModelManifest {
  semantic_types: SemanticTypeManifest[];
}

class ModelManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelManifestError";
  }
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ModelManifestError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function readNonEmptyString(
  object: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = object[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ModelManifestError(`${label}.${key} must be a non-empty string`);
  }
  return value;
}

function parseGroup(raw: unknown, index: number): ModelManifestGroup {
  const label = `groups[${index}]`;
  const group = asObject(raw, label);
  const id = readNonEmptyString(group, "id", label);
  const groupLabel = readNonEmptyString(group, "label", label);
  const labelEn = readNonEmptyString(group, "label_en", label);
  const description = readNonEmptyString(group, "description", label);

  if (!Array.isArray(group.fields) || group.fields.length === 0) {
    throw new ModelManifestError(
      `${label}.fields must be a non-empty array`,
    );
  }

  const fields = group.fields.map((rawField, fieldIndex) => {
    const fieldLabel = `${label}.fields[${fieldIndex}]`;
    const field = asObject(rawField, fieldLabel);
    return {
      path: readNonEmptyString(field, "path", fieldLabel),
      label: readNonEmptyString(field, "label", fieldLabel),
      description: readNonEmptyString(field, "description", fieldLabel),
    };
  });

  return {
    id,
    label: groupLabel,
    label_en: labelEn,
    description,
    fields,
  };
}

function parseGroups(root: Record<string, unknown>, label: string): ModelManifestGroup[] {
  if (!Array.isArray(root.groups) || root.groups.length === 0) {
    throw new ModelManifestError(`${label}.groups must be a non-empty array`);
  }

  const groups = root.groups.map(parseGroup);

  const groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id)) {
      throw new ModelManifestError(`Duplicate group id "${group.id}"`);
    }
    groupIds.add(group.id);
  }

  const fieldPaths = new Set<string>();
  for (const group of groups) {
    for (const field of group.fields) {
      if (fieldPaths.has(field.path)) {
        throw new ModelManifestError(`Duplicate field path "${field.path}"`);
      }
      fieldPaths.add(field.path);
    }
  }

  return groups;
}

function assertVersion(root: Record<string, unknown>, label: string): void {
  if (root.schema_version !== MODEL_SCHEMA_VERSION) {
    throw new ModelManifestError(
      `Unsupported ${label} schema_version ${JSON.stringify(root.schema_version)}; expected "${MODEL_SCHEMA_VERSION}"`,
    );
  }
}

export function parseModelManifest(value: unknown): ModelManifest {
  const root = asObject(value, "model manifest");
  assertVersion(root, "model manifest");
  return {
    schema_version: MODEL_SCHEMA_VERSION,
    groups: parseGroups(root, "model manifest"),
  };
}

function readStringArray(
  object: Record<string, unknown>,
  key: string,
  label: string,
  allowEmpty: boolean,
): string[] {
  const value = object[key];
  if (!Array.isArray(value)) {
    throw new ModelManifestError(`${label}.${key} must be an array`);
  }
  if (!allowEmpty && value.length === 0) {
    throw new ModelManifestError(`${label}.${key} must not be empty`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      throw new ModelManifestError(
        `${label}.${key}[${index}] must be a non-empty string`,
      );
    }
    return entry;
  });
}

function parseSemanticType(raw: unknown, index: number): SemanticTypeManifest {
  const label = `semantic_types[${index}]`;
  const entry = asObject(raw, label);
  const id = readNonEmptyString(entry, "id", label);
  if (!(SEMANTIC_TYPE_IDS as readonly string[]).includes(id)) {
    throw new ModelManifestError(`${label}.id "${id}" is not a supported semantic type`);
  }
  return {
    id: id as SemanticTypeId,
    label: readNonEmptyString(entry, "label", label),
    description: readNonEmptyString(entry, "description", label),
    examples: readStringArray(entry, "examples", label, false),
    data_type_hints: readStringArray(entry, "data_type_hints", label, true),
  };
}

export function parseFieldModelManifest(value: unknown): FieldModelManifest {
  const root = asObject(value, "field model manifest");
  assertVersion(root, "field model manifest");

  if (!Array.isArray(root.semantic_types)) {
    throw new ModelManifestError(
      "field model manifest semantic_types must be an array",
    );
  }
  const semanticTypes = root.semantic_types.map(parseSemanticType);
  const ids = semanticTypes.map((entry) => entry.id);
  if (
    ids.length !== SEMANTIC_TYPE_IDS.length ||
    ids.some((id, index) => id !== SEMANTIC_TYPE_IDS[index])
  ) {
    throw new ModelManifestError(
      `field model semantic_types must be exactly ${SEMANTIC_TYPE_IDS.join(", ")} in order`,
    );
  }

  return {
    schema_version: MODEL_SCHEMA_VERSION,
    groups: parseGroups(root, "field model manifest"),
    semantic_types: semanticTypes,
  };
}

function loadJson(path: string, label: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new ModelManifestError(
      `Cannot read ${label} ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ModelManifestError(
      `Invalid JSON in ${label} ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function loadModelManifest(path: string): ModelManifest {
  return parseModelManifest(loadJson(path, "model manifest"));
}

export function loadFieldModelManifest(path: string): FieldModelManifest {
  return parseFieldModelManifest(loadJson(path, "field model manifest"));
}
