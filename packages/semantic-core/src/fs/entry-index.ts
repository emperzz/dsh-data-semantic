export type EntryIndex<T> = ReadonlyMap<string, readonly T[]>;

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
