import type { CatalogError } from "../api-types.ts";

export const METRIC_SCHEMA_VERSION = "3.0";
export const PREVIOUS_METRIC_SCHEMA_VERSION = "2.0";
export const LEGACY_METRIC_SCHEMA_VERSION = "1.0";
export const METRIC_TREE_DEPTH = 128;

export const METRIC_TYPES = {
  atomic: "原子指标",
  derived: "派生指标",
  composite: "复合指标",
};

export type MetricType = keyof typeof METRIC_TYPES;

export const CALCULATION_TYPES = {
  row: "行级计算",
  aggregate: "聚合计算",
  window: "窗口计算",
};

export type CalculationType = keyof typeof CALCULATION_TYPES;

export const METRIC_FILTER_OPERATORS = {
  "=": "等于 (=)",
  "<>": "不等于 (≠)",
  ">": "大于 (>)",
  ">=": "大于等于 (≥)",
  "<": "小于 (<)",
  "<=": "小于等于 (≤)",
  "IS NULL": "为空 (IS NULL)",
  "IS NOT NULL": "不为空 (IS NOT NULL)",
};

export type MetricFilterOperator = keyof typeof METRIC_FILTER_OPERATORS;

export interface MetricFunction {
  id: string;
  label: string;
  sql: string;
  parameters: readonly string[];
  operator?: string;
  distinct?: boolean;
  requiresOrder?: boolean;
}

export const METRIC_FUNCTIONS: Record<CalculationType, readonly MetricFunction[]> = {
  row: [
    { id: "add", label: "加法 · ADD (+)", sql: "", parameters: ["左值", "右值"], operator: "+" },
    { id: "subtract", label: "减法 · SUBTRACT (−)", sql: "", parameters: ["被减数", "减数"], operator: "-" },
    { id: "multiply", label: "乘法 · MULTIPLY (×)", sql: "", parameters: ["左值", "右值"], operator: "*" },
    { id: "divide", label: "除法 · DIVIDE (÷)", sql: "", parameters: ["分子", "分母"], operator: "/" },
    { id: "abs", label: "绝对值 · ABS", sql: "ABS", parameters: ["计算字段"] },
  ],
  aggregate: [
    { id: "sum", label: "求和 · SUM", sql: "SUM", parameters: ["求和字段"] },
    { id: "avg", label: "平均值 · AVG", sql: "AVG", parameters: ["平均值字段"] },
    { id: "min", label: "最小值 · MIN", sql: "MIN", parameters: ["计算字段"] },
    { id: "max", label: "最大值 · MAX", sql: "MAX", parameters: ["计算字段"] },
    { id: "count_rows", label: "行数 · COUNT(*)", sql: "COUNT(*)", parameters: [] },
    { id: "count", label: "非空计数 · COUNT", sql: "COUNT", parameters: ["计数字段"] },
    { id: "count_distinct", label: "去重计数 · COUNT DISTINCT", sql: "COUNT", parameters: ["去重字段"], distinct: true },
  ],
  window: [
    { id: "row_number", label: "行号 · ROW_NUMBER", sql: "ROW_NUMBER", parameters: [], requiresOrder: true },
    { id: "rank", label: "排名 · RANK", sql: "RANK", parameters: [], requiresOrder: true },
    { id: "dense_rank", label: "密集排名 · DENSE_RANK", sql: "DENSE_RANK", parameters: [], requiresOrder: true },
    { id: "lag", label: "上一行取值 · LAG", sql: "LAG", parameters: ["取值字段"], requiresOrder: true },
    { id: "lead", label: "下一行取值 · LEAD", sql: "LEAD", parameters: ["取值字段"], requiresOrder: true },
    { id: "sum", label: "窗口求和 · SUM", sql: "SUM", parameters: ["求和字段"] },
    { id: "avg", label: "窗口平均 · AVG", sql: "AVG", parameters: ["平均值字段"] },
    { id: "count", label: "窗口非空计数 · COUNT", sql: "COUNT", parameters: ["计数字段"] },
  ],
};

export interface MetricExpression {
  function_id: string;
  operands: MetricExpressionOperand[];
}

export type MetricExpressionOperand = { field_id: string } | MetricExpression;

export interface MetricFilterCondition {
  field_id: string;
  operator: MetricFilterOperator;
  value?: { type: "text" | "number"; literal: string };
}

export interface MetricFilterGroup {
  conjunction: "AND" | "OR";
  conditions: (MetricFilterCondition | MetricFilterGroup)[];
}

export interface MetricWindow {
  partition_by?: string[];
  order_by?: { field_id: string; direction: "ASC" | "DESC" };
}

interface MetricIdentity {
  name: string;
  aliases?: string[];
  description?: string;
}

export interface MetricCalculation {
  type: CalculationType;
  expression: MetricExpression;
  window?: MetricWindow;
}

export interface LegacyMetricDefinition extends MetricIdentity {
  type: "base" | "derived" | "composite";
  calculation: MetricCalculation;
  where?: MetricFilterGroup;
}

export interface BaseMetricDefinition extends LegacyMetricDefinition {
  type: "base";
}

export interface AtomicMetricDefinition extends MetricIdentity {
  type: "atomic";
  calculation: MetricCalculation;
}

export interface PreviousDerivedMetricDefinition extends MetricIdentity {
  type: "derived";
  parent_metric_id: string;
  where: MetricFilterGroup;
}

export interface DerivedMetricDefinition extends MetricIdentity {
  type: "derived";
  parent_metric_ids: string[];
  where?: MetricFilterGroup;
}

export const METRIC_FORMULA_OPERATORS = ["+", "-", "*", "/"] as const;
export type MetricFormulaOperator = (typeof METRIC_FORMULA_OPERATORS)[number];
export type MetricFormula =
  | { kind: "metric"; metric_id: string }
  | { kind: "number"; value: string }
  | { kind: "binary"; operator: MetricFormulaOperator; left: MetricFormula; right: MetricFormula };

export interface CompositeMetricDefinition extends MetricIdentity {
  type: "composite";
  formula: MetricFormula;
}

export type MetricDefinition = AtomicMetricDefinition | DerivedMetricDefinition | CompositeMetricDefinition;
export type ReadableMetricDefinition = MetricDefinition | LegacyMetricDefinition | PreviousDerivedMetricDefinition;

export interface LegacyMetricDocument extends LegacyMetricDefinition {
  id: string;
  schema_version: typeof LEGACY_METRIC_SCHEMA_VERSION;
}

export type MetricDocument = LegacyMetricDocument
  | ((BaseMetricDefinition | PreviousDerivedMetricDefinition | CompositeMetricDefinition) & {
      id: string;
      schema_version: typeof PREVIOUS_METRIC_SCHEMA_VERSION;
    })
  | (MetricDefinition & { id: string; schema_version: typeof METRIC_SCHEMA_VERSION });

export function isLegacyMetricPending(metric: MetricDocument): boolean {
  return metric.schema_version === LEGACY_METRIC_SCHEMA_VERSION && metric.type !== "base";
}

export interface MetricReference {
  metricId: string;
  path: string;
}

function visitFormulaLeaves(
  formula: MetricFormula,
  path: string,
  visit: (leaf: Exclude<MetricFormula, { kind: "binary" }>, path: string) => void,
): void {
  if (formula.kind === "binary") {
    visitFormulaLeaves(formula.left, `${path}/left`, visit);
    visitFormulaLeaves(formula.right, `${path}/right`, visit);
  } else {
    visit(formula, path);
  }
}

export function collectMetricParents(metric: ReadableMetricDefinition): MetricReference[] {
  if ("parent_metric_ids" in metric) {
    return metric.parent_metric_ids.map((metricId, index) => ({ metricId, path: `/parent_metric_ids/${index}` }));
  }
  if ("parent_metric_id" in metric) {
    return [{ metricId: metric.parent_metric_id, path: "/parent_metric_id" }];
  }
  return [];
}

export function collectMetricReferences(metric: ReadableMetricDefinition): MetricReference[] {
  const references = collectMetricParents(metric);
  if ("formula" in metric) {
    visitFormulaLeaves(metric.formula, "/formula", (leaf, path) => {
      if (leaf.kind === "metric") references.push({ metricId: leaf.metric_id, path: `${path}/metric_id` });
    });
  }
  return references;
}

export function metricFunction(type: CalculationType, id: string): MetricFunction | undefined {
  return METRIC_FUNCTIONS[type].find((entry) => entry.id === id);
}

export function conditionNeedsValue(operator: MetricFilterOperator): boolean {
  return operator !== "IS NULL" && operator !== "IS NOT NULL";
}

export function isNumericLiteral(value: string): boolean {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
    Number.isFinite(Number(value));
}

export function normalizeMetricName(name: string): string {
  // NFC keeps visually identical composed/decomposed names in one bucket.
  return name.trim().normalize("NFC").toLowerCase();
}

export function metricOperandCountError(
  definition: MetricFunction,
  operands: readonly unknown[],
): string | undefined {
  if (definition.distinct) {
    return operands.length < 1
      ? "请至少选择一个去重字段。"
      : undefined;
  }
  return operands.length === definition.parameters.length
    ? undefined
    : `此函数需要 ${definition.parameters.length} 个参数。`;
}

export interface MetricFieldReference {
  fieldId: string;
  path: string;
}

function visitFilterConditions(
  group: MetricFilterGroup,
  path: string,
  visit: (condition: MetricFilterCondition, path: string) => void,
): void {
  for (const [index, condition] of group.conditions.entries()) {
    const conditionPath = `${path}/conditions/${index}`;
    if ("conditions" in condition) visitFilterConditions(condition, conditionPath, visit);
    else visit(condition, conditionPath);
  }
}

export function collectMetricFieldReferences(metric: ReadableMetricDefinition): MetricFieldReference[] {
  const references: MetricFieldReference[] = [];
  function collectOperands(expression: MetricExpression, path: string) {
    for (const [index, operand] of expression.operands.entries()) {
      const operandPath = `${path}/operands/${index}`;
      if ("field_id" in operand) {
        references.push({ fieldId: operand.field_id, path: `${operandPath}/field_id` });
      } else {
        collectOperands(operand, operandPath);
      }
    }
  }

  if ("calculation" in metric) {
    const { expression, window } = metric.calculation;
    collectOperands(expression, "/calculation/expression");
    for (const [index, fieldId] of (window?.partition_by ?? []).entries()) {
      references.push({ fieldId, path: `/calculation/window/partition_by/${index}` });
    }
    if (window?.order_by) {
      references.push({ fieldId: window.order_by.field_id, path: "/calculation/window/order_by/field_id" });
    }
  }
  if ("where" in metric && metric.where) {
    visitFilterConditions(metric.where, "/where", (condition, path) => {
      references.push({ fieldId: condition.field_id, path: `${path}/field_id` });
    });
  }
  return references;
}

/** Run after schema validation to check function, condition and reference rules. */
export function validateMetricSemantics(
  metric: ReadableMetricDefinition,
  validFieldIds?: ReadonlySet<string>,
): CatalogError[] {
  const errors: CatalogError[] = [];
  const report = (code: string, path: string, message: string, relatedId?: string) => {
    errors.push({ code, path, message, ...(relatedId && { relatedId }) });
  };

  function checkExpression(
    expression: MetricExpression,
    type: CalculationType,
    path: string,
  ): void {
    const definition = metricFunction(type, expression.function_id);
    if (!definition) {
      report("METRIC_INVALID_FUNCTION", `${path}/function_id`, "函数不适用于当前计算类型。");
      return;
    }

    const operandsPath = `${path}/operands`;
    const operandCountError = metricOperandCountError(definition, expression.operands);
    if (operandCountError) {
      report("METRIC_OPERAND_COUNT", operandsPath, operandCountError);
    }

    const seen = new Set<string>();
    for (const [index, operand] of expression.operands.entries()) {
      const operandPath = `${operandsPath}/${index}`;
      if ("field_id" in operand) {
        if (!definition.distinct) continue;
        if (seen.has(operand.field_id)) {
          report("METRIC_DUPLICATE_OPERAND", `${operandPath}/field_id`, "去重字段不能重复。");
        }
        seen.add(operand.field_id);
      } else if (type === "row") {
        checkExpression(operand, "row", operandPath);
      } else {
        report("METRIC_INVALID_OPERAND", operandPath, "此函数的参数必须是逻辑字段。");
      }
    }
  }

  function checkCalculation({ expression, type, window }: MetricCalculation): void {
    checkExpression(expression, type, "/calculation/expression");
    if (type !== "window") {
      if (window) report("METRIC_UNEXPECTED_WINDOW", "/calculation/window", "窗口配置只适用于窗口计算。");
      return;
    }

    const seen = new Set<string>();
    for (const [index, fieldId] of (window?.partition_by ?? []).entries()) {
      if (seen.has(fieldId)) {
        report("METRIC_DUPLICATE_PARTITION", `/calculation/window/partition_by/${index}`, "分区字段不能重复。");
      }
      seen.add(fieldId);
    }
    if (metricFunction(type, expression.function_id)?.requiresOrder && !window?.order_by) {
      report("METRIC_ORDER_REQUIRED", "/calculation/window/order_by", "此窗口函数需要排序字段。");
    }
  }

  if ("calculation" in metric) checkCalculation(metric.calculation);
  if ("formula" in metric) {
    const inputs = new Set(collectMetricReferences(metric).map(({ metricId }) => metricId));
    if (inputs.size < 2) {
      report("METRIC_FORMULA_INPUT_COUNT", "/formula", "复合指标至少需要引用 2 个不同的指标。");
    }
    visitFormulaLeaves(metric.formula, "/formula", (leaf, path) => {
      if (leaf.kind === "number" && !isNumericLiteral(leaf.value)) {
        report("METRIC_INVALID_NUMBER", `${path}/value`, "请输入有效数值。");
      }
    });
  }
  if ("where" in metric && metric.where) {
    visitFilterConditions(metric.where, "/where", ({ operator, value }, path) => {
      if (!conditionNeedsValue(operator)) {
        if (value) report("METRIC_UNEXPECTED_VALUE", `${path}/value`, "空值操作不需要比较值。");
      } else if (!value) {
        report("METRIC_VALUE_REQUIRED", `${path}/value`, "请输入比较值。");
      } else if (!value.literal.trim()) {
        report("METRIC_VALUE_REQUIRED", `${path}/value/literal`, "请输入比较值。");
      } else if (value.type === "number" && !isNumericLiteral(value.literal.trim())) {
        report("METRIC_INVALID_NUMBER", `${path}/value/literal`, "请输入有效数值。");
      }
    });
  }

  if (validFieldIds) {
    for (const { fieldId, path } of collectMetricFieldReferences(metric)) {
      if (!validFieldIds.has(fieldId)) {
        report("METRIC_UNKNOWN_FIELD", path, `逻辑字段 "${fieldId}" 不存在或无效。`, fieldId);
      }
    }
  }

  return errors;
}
