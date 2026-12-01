import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMAIN_SCHEMA_VERSION, MODEL_SCHEMA_VERSION } from "../contract.ts";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { FormatsPlugin } from "ajv-formats";
import { LEGACY_METRIC_SCHEMA_VERSION, METRIC_SCHEMA_VERSION, PREVIOUS_METRIC_SCHEMA_VERSION } from "../metrics/metric.ts";
import type { SchemaBundle } from "./types.ts";

export class SchemaLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaLoadError";
  }
}

function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new SchemaLoadError(
      `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new SchemaLoadError(
      `Invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function asSchemaObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SchemaLoadError(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function readSchemaVersion(
  schema: Record<string, unknown>,
  label: string,
): string {
  const properties = schema.properties;
  if (typeof properties !== "object" || properties === null) {
    throw new SchemaLoadError(`${label} has no properties object`);
  }
  const schemaVersion = (properties as Record<string, unknown>).schema_version;
  if (typeof schemaVersion !== "object" || schemaVersion === null) {
    throw new SchemaLoadError(`${label} has no schema_version property`);
  }
  const constant = (schemaVersion as Record<string, unknown>).const;
  if (typeof constant !== "string") {
    throw new SchemaLoadError(`${label} schema_version.const must be a string`);
  }
  return constant;
}

/**
 * Load and compile the JSON Schema bundle. Common MUST be registered before
 * the asset schema because of the cross-file `$ref`s.
 */
export function loadSchemaBundle(
  resourceDir = fileURLToPath(new URL("../../schema/", import.meta.url)),
): SchemaBundle {
  const schemaDir = resolve(resourceDir);
  const commonSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "common.schema.json")),
    "common.schema.json",
  );
  const assetSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "data-asset.schema.json")),
    "data-asset.schema.json",
  );
  const fieldSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "field.schema.json")),
    "field.schema.json",
  );
  const domainSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "domain.schema.json")),
    "domain.schema.json",
  );
  const changeSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "change.schema.json")),
    "change.schema.json",
  );
  const metricSchema = asSchemaObject(
    readJsonFile(join(schemaDir, "metric.schema.json")),
    "metric.schema.json",
  );

  const schemaVersion = readSchemaVersion(assetSchema, "data-asset schema");
  const fieldSchemaVersion = readSchemaVersion(fieldSchema, "field schema");
  const domainSchemaVersion = readSchemaVersion(domainSchema, "domain schema");
  const changeSchemaVersion = readSchemaVersion(changeSchema, "change schema");
  for (const [resource, actual, expected] of [
    ["data-asset", schemaVersion, MODEL_SCHEMA_VERSION],
    ["field", fieldSchemaVersion, MODEL_SCHEMA_VERSION],
    ["domain", domainSchemaVersion, DOMAIN_SCHEMA_VERSION],
    ["change", changeSchemaVersion, "1.0"],
  ]) {
    if (actual !== expected) {
      throw new SchemaLoadError(
        resource + '.schema.json schema_version must be "' + expected + '", got "' + actual + '"',
      );
    }
  }
  const metricProperties = asSchemaObject(metricSchema.properties, "metric schema properties");
  const metricVersions = asSchemaObject(metricProperties.schema_version, "metric schema version").enum;
  const supportedMetricVersions = [LEGACY_METRIC_SCHEMA_VERSION, PREVIOUS_METRIC_SCHEMA_VERSION, METRIC_SCHEMA_VERSION];
  if (!Array.isArray(metricVersions) || metricVersions.length !== supportedMetricVersions.length ||
    !supportedMetricVersions.every((version) => metricVersions.includes(version))) {
    throw new SchemaLoadError(
      `metric schema_version must accept ${supportedMetricVersions.map((version) => `"${version}"`).join(", ")}`,
    );
  }

  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    // Conditional `required` lives in allOf branches; the properties are
    // declared at the root of change.schema.json.
    strictRequired: false,
  });
  const addFormats = addFormatsModule as unknown as FormatsPlugin;
  addFormats(ajv);

  function compileResource<T>(resource: string, operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SchemaLoadError("Schema compilation failed for " + join(schemaDir, resource) + ": " + message);
    }
  }

  // Register all resources before resolving the change schema's cross-file references.
  const resources = [
    ["common.schema.json", commonSchema],
    ["data-asset.schema.json", assetSchema],
    ["field.schema.json", fieldSchema],
    ["domain.schema.json", domainSchema],
    ["metric.schema.json", metricSchema],
    ["change.schema.json", changeSchema],
  ] as const;
  for (const [name, schema] of resources) {
    compileResource(name, () => ajv.addSchema(schema));
  }
  function validator(name: string, schema: Record<string, unknown>): SchemaBundle["validate"] {
    return compileResource(name, () => ajv.getSchema(String(schema.$id)) ?? ajv.compile(schema));
  }

  return {
    schemaDir,
    schemaVersion,
    metricSchemaVersion: METRIC_SCHEMA_VERSION,
    assetSchema,
    fieldSchema,
    domainSchema,
    changeSchema,
    metricSchema,
    commonSchema,
    validate: validator("data-asset.schema.json", assetSchema),
    validateField: validator("field.schema.json", fieldSchema),
    validateDomain: validator("domain.schema.json", domainSchema),
    validateChange: validator("change.schema.json", changeSchema),
    validateMetric: validator("metric.schema.json", metricSchema),
  };
}

let defaultBundle: SchemaBundle | undefined;

export function getSchemaBundle(): SchemaBundle {
  return defaultBundle ??= loadSchemaBundle();
}
