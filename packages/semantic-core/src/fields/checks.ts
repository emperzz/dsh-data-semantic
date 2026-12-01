import type { CatalogError, FieldDocument } from "../api-types.ts";
import { asString } from "../document.ts";
import { findDuplicateEntry, type EntryIndex } from "../fs/entry-index.ts";
import { isTolerantIdFileName } from "../fs/file-names.ts";
import type { CatalogEntry } from "../catalog/scan.ts";

export interface FieldCheckOptions {
  byId: EntryIndex<CatalogEntry>;
  byName: EntryIndex<CatalogEntry>;
  fileName: string;
}

/**
 * Catalog-level checks for a field document. Schema validation is expected to
 * run first; these checks add cross-file uniqueness integrity.
 */
export function checkFieldDocument(
  document: FieldDocument,
  options: FieldCheckOptions,
): CatalogError[] {
  const errors: CatalogError[] = [];
  const id = asString(document.id);
  const name = asString(document.name);

  if (!isTolerantIdFileName(options.fileName, id)) {
    errors.push({
      code: "FIELD_ID_MISMATCH",
      path: "/id",
      message: 'Field file name must be "' + id + '.yaml" or "' + id + '.yml"',
    });
  }

  const duplicateId = findDuplicateEntry(options.byId, id, options.fileName);
  if (duplicateId) {
    errors.push({
      code: "FIELD_DUPLICATE_ID",
      path: "/id",
      message: `字段 id "${id}" 已存在于 ${duplicateId.fileName}`,
      relatedId: duplicateId.id,
    });
  }

  if (name) {
    const duplicateName = findDuplicateEntry(options.byName, name, options.fileName);
    if (duplicateName) {
      errors.push({
        code: "FIELD_DUPLICATE_NAME",
        path: "/name",
        message: `字段名 "${name}" 已存在于 ${duplicateName.fileName}`,
        relatedId: duplicateName.id,
      });
    }
  }

  if (document.semantic_type === "enum" && Array.isArray(document.enum_values)) {
    const firstIndex = new Map<string, number>();
    document.enum_values.forEach((entry, index) => {
      if (typeof entry !== "object" || entry === null) {
        return;
      }
      const value = (entry as Record<string, unknown>).value;
      if (typeof value !== "string" || !value) {
        return;
      }
      const first = firstIndex.get(value);
      if (first === undefined) {
        firstIndex.set(value, index);
        return;
      }
      errors.push({
        code: "FIELD_ENUM_DUPLICATE_VALUE",
        path: `/enum_values/${index}/value`,
        message: `枚举取值 "${value}" 重复（首次出现在 /enum_values/${first}）`,
      });
    });
  }

  return errors;
}
