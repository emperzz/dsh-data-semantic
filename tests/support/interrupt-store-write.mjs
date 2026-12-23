import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

// Stop before the first link or the numbered rename, leaving the write lock for the caller.
export function interruptStoreWrite(root, stage, method, ...args) {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, stage, method, args] = process.argv.slice(1);
    const operation = stage === "link" ? "linkSync" : "renameSync";
    const original = fs[operation];
    let remaining = stage === "link" ? 1 : Number(stage);
    fs[operation] = (source, target) => {
      if (--remaining === 0) process.exit(42);
      return original(source, target);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root)[method](...JSON.parse(args));
  `;
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script, root, String(stage), method, JSON.stringify(args)],
    { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
}
