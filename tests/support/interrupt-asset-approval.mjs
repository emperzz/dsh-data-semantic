import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export function interruptAssetApproval(root, id, stage, review) {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, id, stage, review] = process.argv.slice(1);
    const link = fs.linkSync;
    fs.linkSync = (source, target) => {
      if (stage === "before-asset") process.exit(42);
      return link(source, target);
    };
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (source, target) => {
      if (stage === "before-settlement" && ++replacements === 2) process.exit(42);
      return rename(source, target);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).approveAssetCreation(id, JSON.parse(review));
  `;
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script, root, id, stage, JSON.stringify(review)],
    { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
}
