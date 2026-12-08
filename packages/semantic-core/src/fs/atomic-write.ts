import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Publish a complete sibling file. A create never replaces an occupied path. */
export function publishText(target: string, text: string, operation: "create" | "replace"): void {
  const temporary = join(dirname(target), ".tmp-" + randomUUID());
  const descriptor = openSync(temporary, "wx");
  try {
    try {
      writeFileSync(descriptor, text, "utf8");
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    if (operation === "create") {
      linkSync(temporary, target);
    } else {
      renameSync(temporary, target);
    }
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Temporary files are hidden from scanners. Preserve the publish result.
    }
  }
}

export { publishText as publishYaml };
