
import { loadKnowledgeModels, loadSchemaBundle } from "dsh-semantic-core";
import { runConformanceSuite } from "../packages/semantic-core/src/validation/conformance.ts";

function validateSchema() {
  const bundle = loadSchemaBundle();
  const models = loadKnowledgeModels(bundle);
  let ok = true;
  for (const [kind, { coverage }] of Object.entries(models)) {
    console.log(kind + " model: " + coverage.mapped + "/" + coverage.total + " paths mapped");
    if (coverage.unmapped.length || coverage.stale.length) {
      ok = false;
      for (const path of coverage.unmapped) console.error("FAIL  " + kind + " model unmapped: " + path);
      for (const path of coverage.stale) console.error("FAIL  " + kind + " model stale: " + path);
    }
  }

  const minimums = { asset: [8, 19], field: [1, 1], domain: [2, 5], metric: [3, 3], change: [1, 1] };
  for (const [kind, [minValid, minInvalid]] of Object.entries(minimums)) {
    const { valid, invalid, issues, files } = runConformanceSuite(kind, bundle);
    console.log(kind + " examples: " + valid.passed + "/" + valid.total + " valid, " +
      invalid.passed + "/" + invalid.total + " invalid matched");
    if (valid.total < minValid || invalid.total < minInvalid) {
      ok = false;
      console.error("FAIL  " + kind + " examples: expected at least " + minValid + " valid and " + minInvalid + " invalid");
    }
    for (const issue of issues) {
      ok = false;
      console.error("FAIL  " + kind + " " + issue);
    }
    for (const file of files) {
      if (file.ok) continue;
      ok = false;
      const location = [kind, file.kind, file.file].join("/");
      const expected = file.expectedKeyword ? ", expected " + file.expectedKeyword : "";
      console.error("FAIL  " + location + ": " + file.failure + expected);
      if (file.yamlError) {
        const { line, column, message } = file.yamlError;
        console.error("  " + line + ":" + column + " " + message);
      }
      for (const error of file.errors) {
        console.error("  " + (error.path || error.instancePath || "/") + " " + error.keyword + ": " + error.message);
      }
    }
  }
  return ok;
}

try {
  console.log("Schema validation (contracts, models and examples)");
  process.exitCode = validateSchema() ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
