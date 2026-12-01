import type { CatalogError, DomainDocument } from "../api-types.ts";
import { asString } from "../document.ts";
import { findDuplicateEntry, type EntryIndex } from "../fs/entry-index.ts";
import { isTolerantIdFileName } from "../fs/file-names.ts";
import type { CatalogEntry } from "../catalog/scan.ts";

export interface DomainCheckOptions {
  entriesById: EntryIndex<CatalogEntry>;
  validIds: ReadonlySet<string>;
  fileName: string;
}

/**
 * Catalog-level checks for a domain card. Schema validation is expected to run
 * first; these checks add file-name and cross-card integrity rules.
 */
export function checkDomainDocument(
  document: DomainDocument,
  options: DomainCheckOptions,
): CatalogError[] {
  const errors: CatalogError[] = [];
  const id = asString(document.id);

  if (!isTolerantIdFileName(options.fileName, id)) {
    errors.push({
      code: "DOMAIN_ID_MISMATCH",
      path: "/id",
      message: `领域卡片文件名必须是 "${id}.yaml" 或 "${id}.yml"`,
    });
  }

  const duplicate = findDuplicateEntry(
    options.entriesById,
    id,
    options.fileName,
  );
  if (duplicate) {
    errors.push({
      code: "DOMAIN_DUPLICATE_ID",
      path: "/id",
      message: `领域卡片 id "${id}" 已存在于 ${duplicate.fileName}`,
      relatedId: duplicate.id,
    });
  }

  const related = Array.isArray(document.related_cards)
    ? document.related_cards
    : [];
  const seen = new Set<string>();
  related.forEach((value, index) => {
    if (typeof value !== "string") {
      return;
    }
    if (value === id) {
      errors.push({
        code: "DOMAIN_SELF_REFERENCE",
        path: `/related_cards/${index}`,
        message: "related_cards 不得引用卡片自身",
        relatedId: id,
      });
    } else if (seen.has(value)) {
      errors.push({
        code: "DOMAIN_DUPLICATE_RELATED_CARD",
        path: `/related_cards/${index}`,
        message: `related_cards 重复引用 ${value}`,
        relatedId: value,
      });
    } else if (!options.validIds.has(value)) {
      errors.push({
        code: "DOMAIN_UNKNOWN_RELATED_CARD",
        path: `/related_cards/${index}`,
        message: `related_cards 引用的卡片 ${value} 不存在`,
        relatedId: value,
      });
    }
    seen.add(value);
  });

  return errors;
}
