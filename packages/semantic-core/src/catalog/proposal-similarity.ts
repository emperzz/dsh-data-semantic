import type { ChangeDocumentType } from "../changes/types.ts";
import type { JsonObject } from "../document.ts";

const minimumCharacters = 30;
const minimumPercent = 90;
const textFields = {
  asset: ["display_name", "description", "grain"],
  field: ["name", "description"],
  metric: ["name", "description"],
  domain: ["title", "summary", "body"],
};

export function proposalText(kind: ChangeDocumentType, document: JsonObject) {
  const text = textFields[kind].map(key => document[key]).join(" ").normalize("NFC").replace(/\s+/gu, " ").trim();
  const characters = Array.from(text);
  return characters.length < minimumCharacters ? [] : characters;
}

// Track the furthest row reached on each diagonal at a given edit cost.
// Equal runs are free, so widely separated small edits do not require a full matrix.
function boundedDistance(a: string[], b: string[], limit: number): number | undefined {
  let endA = a.length;
  let endB = b.length;
  while (endA && endB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  let start = 0;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  const delta = endA - endB;
  if (start === endA || start === endB) return Math.abs(delta);

  // Each edit can account for at most one unmatched character on each side.
  // For long dissimilar texts this linear lower bound avoids exploring the entire band.
  if (limit >= 256) {
    const counts = new Map<string, number>();
    for (let i = start; i < endA; i++) counts.set(a[i], (counts.get(a[i]) ?? 0) + 1);
    let unmatched = Math.max(endA, endB) - start;
    for (let i = start; i < endB; i++) {
      const count = counts.get(b[i]);
      if (count) {
        counts.set(b[i], count - 1);
        unmatched--;
      }
    }
    if (unmatched > limit) return;
  }

  const offset = limit + 1;
  let last = new Int32Array(2 * limit + 3).fill(-1);
  let next = last.slice();
  last[offset] = start;
  for (let cost = 1; cost <= limit; cost++) {
    const remaining = limit - cost;
    const low = Math.max(-cost, delta - remaining);
    const high = Math.min(cost, delta + remaining);
    for (let diagonal = low; diagonal <= high; diagonal++) {
      const k = offset + diagonal;
      // Delete from a, substitute, or insert from b.
      let row = Math.max(last[k - 1] + 1, last[k] + 1, last[k + 1]);
      let column = row - diagonal;
      while (row < endA && column < endB && a[row] === b[column]) {
        row++;
        column++;
      }
      if (diagonal === delta && row >= endA) return cost;
      next[k] = row;
    }
    [last, next] = [next, last];
  }
}

export function proposalSimilarity(a: string[], b: string[]) {
  if (Math.min(a.length, b.length) < minimumCharacters) return;
  const length = Math.max(a.length, b.length);
  const limit = Math.floor(length * (100 - minimumPercent) / 100);
  if (Math.abs(a.length - b.length) > limit) return;
  const distance = boundedDistance(a, b, limit);
  if (distance !== undefined) return 1 - distance / length;
}
