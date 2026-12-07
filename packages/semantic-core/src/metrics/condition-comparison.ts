import type { MetricFilterCondition, MetricFilterGroup } from "./metric.ts";

type Predicate = MetricFilterGroup["conditions"][number];

function decimalKey(literal: string): string {
  const [mantissa, exponent = "0"] = literal.trim().toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa!.replace(/^[+-]/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const coefficient = digits.replace(/0+$/, "");
  const scale = BigInt(exponent) + BigInt(digits.length - coefficient.length - fraction.length);
  return `${mantissa!.startsWith("-") ? "-" : ""}${coefficient}e${scale}`;
}

function literalKey(type: NonNullable<MetricFilterCondition["value"]>["type"], literal: string): string {
  return type === "number" ? decimalKey(literal) : literal;
}

function predicateValue(predicate: Predicate): unknown[] {
  if ("conditions" in predicate) {
    return [predicate.conjunction, predicate.conditions.map(predicateValue)];
  }
  const { field_id, operator, value } = predicate;
  if (operator === "IN") {
    const members = new Set(value.literals.map((literal) => literalKey(value.type, literal)));
    return [field_id, operator, value.type, [...members].sort()];
  }
  return [field_id, operator, value?.type, value && literalKey(value.type, value.literal)];
}

function predicateKey(predicate: Predicate): string {
  return JSON.stringify(predicateValue(predicate));
}

function visitConjuncts(predicate: Predicate, path: string, visit: (term: Predicate, path: string) => void): void {
  if ("conditions" in predicate && (predicate.conjunction === "AND" || predicate.conditions.length === 1)) {
    predicate.conditions.forEach((child, index) => visitConjuncts(child, `${path}/conditions/${index}`, visit));
  } else {
    visit(predicate, path);
  }
}

/** Compare complete outer conjuncts without changing the displayed WHERE tree. */
export function metricConditionKeys(
  groups: readonly MetricFilterGroup[],
): string[] {
  const keys = new Set<string>();
  for (const group of groups) {
    visitConjuncts(group, "/where", (term) => keys.add(predicateKey(term)));
  }
  return [...keys].sort();
}

/** Remove only whole conjuncts supplied by the new parent. */
export function removeInheritedConditions(group: MetricFilterGroup, inherited: ReadonlySet<string>): MetricFilterGroup | undefined {
  if (group.conjunction === "OR" && group.conditions.length > 1) {
    return inherited.has(predicateKey(group)) ? undefined : group;
  }
  const conditions = group.conditions.flatMap((term): Predicate[] => {
    if (!("conditions" in term)) return inherited.has(predicateKey(term)) ? [] : [term];
    const remaining = removeInheritedConditions(term, inherited);
    return remaining ? [remaining] : [];
  });
  return conditions.length ? { ...group, conditions } : undefined;
}

interface ConditionLocation {
  group: number;
  path: string;
}

export function metricConditionConflicts(groups: readonly MetricFilterGroup[]): [ConditionLocation, ConditionLocation][] {
  const required = new Map<string, { value: string; location: ConditionLocation }>();
  const conflicts: [ConditionLocation, ConditionLocation][] = [];
  groups.forEach((group, index) => {
    visitConjuncts(group, "/where", (term, path) => {
      if ("conditions" in term || term.operator === "IN") return;
      const { field_id, operator, value } = term;
      const nullCheck = operator === "IS NULL" || operator === "IS NOT NULL";
      if (!nullCheck && (operator !== "=" || !value)) return;
      const key = JSON.stringify([field_id, nullCheck ? "null" : value!.type]);
      const comparison = nullCheck ? operator : literalKey(value!.type, value!.literal);
      const location = { group: index, path };
      const earlier = required.get(key);
      if (!earlier) required.set(key, { value: comparison, location });
      else if (earlier.value !== comparison) conflicts.push([earlier.location, location]);
    });
  });
  return conflicts;
}
