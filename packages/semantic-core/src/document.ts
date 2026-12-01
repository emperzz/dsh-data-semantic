export type JsonObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a document value as a string; anything else becomes the empty string. */
export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
