import { basename } from "node:path";
import type { CatalogDiagnostic } from "./types.ts";

const clip = (text: string, limit: number) => text.length <= limit ? text : text.slice(0, limit - 1) + "…";
const queryFormat = (d: CatalogDiagnostic) => d.kind === "change" && d.path?.endsWith("/query_ref") &&
  "keyword" in d && (d.keyword === "pattern" || d.keyword === "maxLength");

// Use only when a shared directory cannot be read. Candidate projections,
// per-object conflicts and the full catalog validator retain every issue.
export function readDiagnostics(items: readonly CatalogDiagnostic[]): readonly CatalogDiagnostic[] {
  if (items.length <= 6 && items.every(d => !queryFormat(d) &&
      d.message.length + (d.path?.length ?? 0) + basename(d.source).length < 500)) return items;

  const records = new Set<string>();
  const issues = new Set<string>();
  const groups = new Map<string, { sample: string; count: number }>();
  for (const item of items) {
    const { source, kind, path = "/" } = item;
    const format = queryFormat(item);
    const code = format ? "QUERY_REF_FORMAT" : "keyword" in item ? item.keyword : item.code;
    // A length and a pattern failure on the same reference are one problem.
    const issue = JSON.stringify([source, code, path]);
    if (issues.has(issue)) continue;
    issues.add(issue);
    records.add(source);
    const key = JSON.stringify([kind, code, path.replace(/\/[0-9]+(?=\/|$)/gu, "/*")]);
    const group = groups.get(key);
    if (group) { group.count++; continue; }
    const location = "line" in item && item.line ? " 第 " + item.line + " 行" : "";
    const reason = format ? "query_log 的 query_ref 须为 q_ 加 12 位十进制数字。" : item.message;
    const sample = [kind, clip(code, 72), clip(basename(source), 160) + location, clip(path, 140), clip(reason, 200)].join(" ");
    groups.set(key, { sample, count: 1 });
  }
  const examples = [...groups.values()].slice(0, 6);
  const message = [
    "知识目录未核实。" + records.size + " 条异常记录，" + issues.size + " 个问题，分 " + groups.size + " 类。",
    ...examples.map(({ count, sample }) => count + " 处，示例 " + sample),
    ...(issues.size > examples.length ? ["仅列代表样例，省略 " + (issues.size - examples.length) + " 处。"] : []),
    "请所有者按文件和路径核对现行契约及原始证据，运行完整目录校验，确认修复后重查。" +
      (items.some(queryFormat) ? "勿猜测或截短引用。" : ""),
  ].join("\n");
  return [{ kind: "catalog", source: "catalog", code: "CATALOG_UNVERIFIED", message }];
}
