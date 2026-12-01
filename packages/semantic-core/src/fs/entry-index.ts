/**
 * Shared "group by id" index for catalog scanners and duplicate checks.
 * `buildEntryIndex` preserves input order inside each group so callers can
 * keep reporting the same "first duplicate" as before.
 */
export type EntryIndex<T> = ReadonlyMap<string, readonly T[]>;

export function buildEntryIndex<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
): Map<string, T[]> {
  const index = new Map<string, T[]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const bucket = index.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      index.set(key, [entry]);
    }
  }
  return index;
}

/** First entry for `id`, ignoring the file currently being edited. */
export function findDuplicateEntry<T extends { fileName: string }>(
  index: EntryIndex<T>,
  id: string,
  editingFileName?: string,
): T | undefined {
  return index
    .get(id)
    ?.find((entry) => entry.fileName !== editingFileName);
}
