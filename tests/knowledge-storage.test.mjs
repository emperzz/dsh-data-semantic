import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as core from "dsh-semantic-core";
import { stringify } from "yaml";

const run = promisify(execFile);
const id = (digit) => "01K0000000000000000000000" + digit;
const field = (digit = 1, name = "order_id") => ({
  schema_version: "4.1", id: id(digit), name, semantic_type: "identifier",
});
const metric = {
  schema_version: "3.0", id: id(2), name: "Order count", type: "atomic",
  calculation: { type: "aggregate", expression: { function_id: "count_distinct", operands: [{ field_id: id(1) }] } },
};
const asset = {
  schema_version: "4.1", id: "analytics.orders", database: "analytics", table_name: "orders",
  kind: "table", source_system: "mysql",
  columns: [
    { name: "id", data_type: "bigint", field_id: id(1) },
    { name: "order_count", data_type: "bigint", metric_id: id(2) },
  ],
};
const card = {
  schema_version: "1.0", id: id(3), title: "Orders", summary: "Order definitions",
  status: "active", body: "## Order definitions",
};

function saveField(store, after, before) {
  return store.editKnowledgeObject({ kind: "field", id: core.generateUlid(Date.now()),
    documentId: before?.id ?? after.id, by: "owner", before, after });
}

function createAsset(store, after) {
  return store.createAsset({ id: core.generateUlid(Date.now()), after, by: "owner" });
}

function storageRoot(t) {
  const parent = mkdtempSync(join(tmpdir(), "semantic-storage-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return join(parent, "catalog");
}

function expectDiagnostic(code, source) {
  return (error) => error instanceof core.KnowledgeStorageError &&
    error.diagnostics.some((item) => item.code === code && (!source || item.source.endsWith(source)));
}

function assetFileName(document) {
  const digest = createHash("sha256").update(document.id).digest("hex");
  return document.kind + "__" + document.id.slice(0, 160) + "__" + digest + ".yaml";
}

test("initializes all directories and reopens linked knowledge with its audits", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  const directories = ["assets", "changes", "domain", "fields", "metrics"];
  assert.deepEqual(readdirSync(root).sort(), directories);
  assert.equal("create" in store || "replace" in store || "core" in store, false);
  const documents = { field: field(), metric, asset, domain: card };
  const changes = Object.entries(documents).map(([kind, after]) => kind === "asset" ? createAsset(store, after) :
    store.editKnowledgeObject({ kind, id: core.generateUlid(Date.now()), documentId: after.id, by: "owner", after }));
  for (const record of changes) {
    assert.equal(record.status, "applied");
    assert.equal(record.proposer, "owner");
    assert.deepEqual(record.apply.after, documents[record.document.type]);
  }

  const repoRoot = fileURLToPath(new URL("../", import.meta.url));
  const script = `
    import assert from "node:assert/strict";
    import { KnowledgeStore, validateCatalog } from "dsh-semantic-core";
    const [root, serialized, audit] = process.argv.slice(1);
    const store = new KnowledgeStore(root);
    for (const [kind, document] of Object.entries(JSON.parse(serialized))) {
      assert.deepEqual(store.get(kind, document.id), document);
      assert.deepEqual(store.list(kind), [document]);
    }
    const changes = JSON.parse(audit);
    assert.equal(store.list("change").length, changes.length);
    for (const change of changes) assert.deepEqual(store.get("change", change.id), change);
    const report = validateCatalog(root);
    assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  `;
  return run(process.execPath, ["--input-type=module", "-e", script, root, JSON.stringify(documents), JSON.stringify(changes)], { cwd: repoRoot });
});

test("uses deterministic portable asset paths and preserves existing file names on replacement", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  const legacy = join(root, "fields", id(1) + ".yml");
  writeFileSync(legacy, stringify(field()), "utf8");
  const replacement = { ...field(), description: "A stable order identifier" };
  const edit = saveField(store, replacement, field());
  assert.deepEqual(edit.apply.before, field());
  assert.deepEqual(edit.apply.after, replacement);
  assert.deepEqual(readdirSync(join(root, "fields")), [id(1) + ".yml"]);
  assert.deepEqual(new core.KnowledgeStore(root).get("field", id(1)), replacement);
  assert.equal(store.get("field", id(9)), undefined);

  for (const name of ["Orders", "orders", "a".repeat(250)]) {
    const document = {
      ...asset, id: "analytics." + name, table_name: name,
      columns: [{ name: "id", data_type: "bigint", field_id: id(1) }],
    };
    createAsset(store, document);
    assert.ok(readdirSync(join(root, "assets")).includes(assetFileName(document)));
    assert.deepEqual(store.get("asset", document.id), document);
  }
});

test("rejects invalid candidates and conflicting identities without changing files", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  saveField(store, field());
  const target = join(root, "fields", id(1) + ".yaml");
  const before = readFileSync(target);
  assert.throws(() => saveField(store, { ...field(), name: 42 }, field()),
    (error) => error instanceof core.KnowledgeStorageError &&
      error.diagnostics.some((item) => item.path === "/name"));
  assert.throws(() => saveField(store, field(5), field()), expectDiagnostic("KNOWLEDGE_IDENTITY"));
  assert.throws(() => saveField(store, field(9, "missing"), field(9)), expectDiagnostic("KNOWLEDGE_BASE_CONFLICT"));
  assert.throws(() => saveField(store, field()), expectDiagnostic("KNOWLEDGE_TARGET_CONFLICT"));
  assert.throws(() => saveField(store, field(5)), expectDiagnostic("FIELD_DUPLICATE_NAME", id(5) + ".yaml"));

  store.editKnowledgeObject({ kind: "metric", id: core.generateUlid(Date.now()), documentId: metric.id, by: "owner", after: metric });
  createAsset(store, asset);
  const [assetName] = readdirSync(join(root, "assets"));
  const assetPath = join(root, "assets", assetName);
  const beforeAsset = readFileSync(assetPath);
  const dangling = { ...asset, columns: [{ name: "id", data_type: "bigint", field_id: id(9) }] };
  assert.throws(() => store.editAsset({ id: id(4), assetId: asset.id, before: asset, after: dangling, by: "owner" }),
    expectDiagnostic("CATALOG_MISSING_FIELD", assetName));
  assert.deepEqual(readFileSync(assetPath), beforeAsset);
  assert.deepEqual(readFileSync(target), before);
  assert.deepEqual(readdirSync(join(root, "fields")), [id(1) + ".yaml"]);
  assert.deepEqual(store.get("asset", asset.id), asset);
});

test("checks existing records and reports an occupied asset filename before validation of the projected state", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  saveField(store, field());
  store.editKnowledgeObject({ kind: "metric", id: core.generateUlid(Date.now()), documentId: metric.id, by: "owner", after: metric });
  const proposed = { ...asset, id: "analytics.next", table_name: "next" };
  store.submitAssetCreation({ asset: proposed, proposer: "sample", rationale: "Register the next asset" });
  assert.throws(() => createAsset(store, proposed), expectDiagnostic("ASSET_CREATION_PENDING"));
  assert.deepEqual(readdirSync(join(root, "assets")), []);

  const reserved = { ...asset, id: "analytics.reserved", table_name: "reserved" };
  const reservedName = assetFileName(reserved);
  const reservedPath = join(root, "assets", reservedName);
  const original = stringify(asset);
  writeFileSync(reservedPath, original);
  createAsset(store, { ...asset, id: "analytics.ref", table_name: "ref", upstream: [{ asset_id: asset.id }] });
  assert.throws(() => createAsset(store, reserved), expectDiagnostic("STORAGE_PATH_OCCUPIED", reservedName));
  assert.equal(readFileSync(reservedPath, "utf8"), original);
});

test("reads report duplicate IDs and YAML errors with file locations", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  saveField(store, field());
  const duplicate = join(root, "fields", id(1) + ".yml");
  writeFileSync(duplicate, stringify(field()), "utf8");
  assert.throws(() => store.get("field", id(1)), expectDiagnostic("STORAGE_DUPLICATE_ID", id(1) + ".yml"));
  assert.throws(() => store.list("field"), expectDiagnostic("STORAGE_DUPLICATE_ID", id(1) + ".yml"));
  writeFileSync(duplicate, "name: [\n", "utf8");
  assert.throws(() => store.list("field"), expectDiagnostic("CATALOG_YAML", id(1) + ".yml"));
});

test("serializes the validated data without invoking custom document conversion", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  saveField(store, field());
  store.editKnowledgeObject({ kind: "metric", id: core.generateUlid(Date.now()), documentId: metric.id, by: "owner", after: metric });
  createAsset(store, asset);
  const updated = { ...asset, display_name: "Orders" };
  Object.defineProperty(updated, "toJSON", {
    value: () => ({ ...asset, id: "analytics.other", table_name: "other" }),
  });

  store.editAsset({ id: id(4), assetId: asset.id, before: asset, after: updated, by: "owner" });
  assert.equal(store.get("asset", "analytics.other"), undefined);
  assert.deepEqual(store.get("asset", asset.id), updated);
});

test("cleans up after a busy directory or occupied path and permits retry", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  const lock = join(root, ".write-lock");
  mkdirSync(lock);
  assert.throws(() => saveField(store, field()), expectDiagnostic("CATALOG_BUSY"));
  assert.deepEqual(readdirSync(join(root, "fields")), []);
  rmdirSync(lock);

  const target = join(root, "fields", id(1) + ".yaml");
  mkdirSync(target);
  writeFileSync(join(target, "marker"), "preserve me", "utf8");
  assert.throws(() => saveField(store, field()), expectDiagnostic("STORAGE_PATH_OCCUPIED"));
  assert.equal(readFileSync(join(target, "marker"), "utf8"), "preserve me");
  assert.deepEqual(readdirSync(join(root, "fields")), [id(1) + ".yaml"]);
  rmSync(target, { recursive: true });

  const blocked = t.mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("cannot link the prepared file"), { code: "EIO" });
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => saveField(store, field()), expectDiagnostic("STORAGE_PUBLISH"));
    for (const dir of ["changes", "fields"]) assert.deepEqual(readdirSync(join(root, dir)), []);
  } finally {
    blocked.mock.restore();
    syncBuiltinESMExports();
  }
  const saved = saveField(store, field());
  assert.deepEqual(store.list("change"), [saved]);
  assert.deepEqual(store.get("field", id(1)), field());
});

test("distinguishes a committed write from a validation failure when lock cleanup fails", (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  const lock = join(fs.realpathSync.native(root), ".write-lock");
  const removeDirectory = rmdirSync;
  const blocked = t.mock.method(fs, "rmdirSync", (path) => {
    if (path === lock) throw Object.assign(new Error("lock directory is busy"), { code: "EBUSY" });
    return removeDirectory(path);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => saveField(store, field()), expectDiagnostic("STORAGE_COMMITTED_LOCK"));
    assert.deepEqual(store.get("field", id(1)), field());
    removeDirectory(lock);

    assert.throws(() => saveField(store, field(2)), (error) =>
      expectDiagnostic("STORAGE_LOCK_RELEASE")(error) && expectDiagnostic("FIELD_DUPLICATE_NAME")(error));
    assert.equal(store.get("field", id(2)), undefined);
    removeDirectory(lock);
  } finally {
    blocked.mock.restore();
    syncBuiltinESMExports();
  }
  saveField(store, field(2, "customer_id"));
  assert.equal(store.list("field").length, 2);
});

test("concurrent writers cannot publish two fields with the same name", async (t) => {
  const root = storageRoot(t);
  const store = new core.KnowledgeStore(root);
  const script = `
    import { generateUlid, KnowledgeStore } from "dsh-semantic-core";
    const [root, serialized] = process.argv.slice(1);
    try {
      const after = JSON.parse(serialized);
      new KnowledgeStore(root).editKnowledgeObject({ kind: "field", id: generateUlid(Date.now()),
        documentId: after.id, by: "writer", after });
      console.log("CREATED");
    } catch (error) {
      console.log(error.diagnostics?.map(item => item.code).join(",") ?? String(error));
    }
  `;
  const options = { cwd: fileURLToPath(new URL("../", import.meta.url)) };
  const results = await Promise.all([field(1), field(2)].map((document) =>
    run(process.execPath, ["--input-type=module", "-e", script, root, JSON.stringify(document)], options)));
  const outcomes = results.map(({ stdout }) => stdout.trim());
  assert.equal(outcomes.filter((value) => value === "CREATED").length, 1, outcomes.join("\n"));
  assert.match(outcomes.find((value) => value !== "CREATED"), /CATALOG_BUSY|FIELD_DUPLICATE_NAME/);
  const fields = store.list("field");
  assert.equal(fields.length, 1);
  assert.deepEqual(store.list("change").map(({ apply }) => apply.after), fields);
  assert.equal(core.validateCatalog(root).ok, true);
});
