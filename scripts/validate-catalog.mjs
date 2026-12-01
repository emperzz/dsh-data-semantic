
import { validateCatalog } from "dsh-semantic-core";

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0].trim()) {
  console.error("Usage: npm run validate:catalog -- <catalog-root>");
  process.exitCode = 1;
} else {
  try {
    const report = validateCatalog(args[0]);
    console.log("Catalog validation (schema and directory rules): " + report.root);
    for (const diagnostic of report.diagnostics) {
      const line = "line" in diagnostic && diagnostic.line !== undefined
        ? ":" + diagnostic.line + ":" + diagnostic.column
        : "";
      const path = diagnostic.path ? " " + diagnostic.path : "";
      const code = "keyword" in diagnostic ? diagnostic.keyword : diagnostic.code;
      console.error("FAIL  " + diagnostic.kind + " " + diagnostic.source + line + path + " " + code + ": " + diagnostic.message);
    }
    const counts = Object.entries(report.counts).map(([kind, count]) => kind + "=" + count);
    console.log(report.total + " documents (" + counts.join(", ") + "), " + report.diagnostics.length + " diagnostics");
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
