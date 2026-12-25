import { seedDocument } from "./seed-document.mjs";

export const id = (number) => "01K".padEnd(23, "0") + String(number).padStart(3, "0");
export const brand = { id: id(1), name: "brand", semantic_type: "dimension" };
export const city = { ...brand, id: id(2), name: "city" };
export const atomic = { id: id(10), name: "成交量", type: "atomic",
  calculation: { type: "aggregate", expression: { function_id: "count_rows", operands: [] } } };
export const netAmount = { id: id(13), name: "net_amount", semantic_type: "measure" };
export const grossThousands = (factor) => ({ name: "含税金额（千元）", type: "atomic", calculation: { type: "row", expression: {
  function_id: "divide", operands: [
    { function_id: "multiply", operands: [{ field_id: netAmount.id }, { kind: "number", value: factor }] },
    { kind: "number", value: "1000" },
  ],
} } });
export const condition = (field, literal) => ({ field_id: field.id, operator: "=", value: { type: "text", literal } });
export const group = (...conditions) => ({ conjunction: "AND", conditions });
export const derived = (number, name, parents, where) => ({
  id: id(number), name, type: "derived", parent_metric_ids: parents.map(({ id }) => id),
  ...(where && { where }),
});
export const branded = derived(11, "星河成交量", [atomic], group(condition(brand, "星河")));
export const urban = derived(12, "上海成交量", [atomic], group(condition(city, "上海")));
export const combined = derived(13, "星河上海成交量", [branded, urban]);
export const ratio = { id: id(14), name: "星河占比", type: "composite",
  formula: { kind: "binary", operator: "/", left: { kind: "metric", metric_id: branded.id },
    right: { kind: "metric", metric_id: atomic.id } } };
export const resultAsset = { id: "analytics.sales", table_name: "sales", database: "analytics",
  kind: "table", source_system: "mysql", columns: [{ name: "brand_share", data_type: "double", metric_id: ratio.id }] };

export function seedMetrics(root, metrics = [atomic, branded, urban]) {
  for (const field of [brand, city]) seedDocument(root, "field", field);
  for (const metric of metrics) seedDocument(root, "metric", metric);
}
