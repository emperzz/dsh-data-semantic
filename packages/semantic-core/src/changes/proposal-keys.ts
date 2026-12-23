import { IDENTITY_KEYS, PROPOSAL_KEYS } from "./keys.ts";
import type {
  ChangeDocumentType,
  ChangeOperation,
  ProposalMap,
} from "./types.ts";

const IDENTITY_KEY_SETS: Record<ChangeDocumentType, ReadonlySet<string>> = {
  asset: new Set(IDENTITY_KEYS.asset),
  field: new Set(IDENTITY_KEYS.field),
  domain: new Set(IDENTITY_KEYS.domain),
  metric: new Set(IDENTITY_KEYS.metric),
};

const PROPOSAL_KEY_SETS: Record<ChangeDocumentType, ReadonlySet<string>> = {
  asset: new Set(PROPOSAL_KEYS.asset),
  field: new Set(PROPOSAL_KEYS.field),
  domain: new Set(PROPOSAL_KEYS.domain),
  metric: new Set(PROPOSAL_KEYS.metric),
};

export const TYPE_LABELS: Record<ChangeDocumentType, string> = {
  asset: "资产",
  field: "字段",
  domain: "领域卡片",
  metric: "指标",
};

interface ProposalKeyIssue {
  code: "PROPOSAL_IDENTITY_FIELD" | "CHANGE_PROPOSAL_UNKNOWN_FIELD";
  key: string;
  message: string;
}

export function checkProposalKeys(
  type: ChangeDocumentType,
  proposal: ProposalMap,
  operation: ChangeOperation = "update",
): ProposalKeyIssue[] {
  if (operation === "create") {
    // A create proposal is a complete document; the document schema, not the
    // update-dimension whitelist, decides which keys are legal.
    return [];
  }
  const issues: ProposalKeyIssue[] = [];
  for (const key of Object.keys(proposal)) {
    if (IDENTITY_KEY_SETS[type].has(key)) {
      issues.push({
        code: "PROPOSAL_IDENTITY_FIELD",
        key,
        message: `提案不得修改身份字段 ${key}`,
      });
      continue;
    }
    if (!PROPOSAL_KEY_SETS[type].has(key)) {
      issues.push({
        code: "CHANGE_PROPOSAL_UNKNOWN_FIELD",
        key,
        message: `提案键 ${key} 不是有效的${TYPE_LABELS[type]}维度`,
      });
    }
  }
  return issues;
}

export function applyDimensionPatch(base: ProposalMap, proposal: ProposalMap): ProposalMap {
  return Object.fromEntries(Object.entries({ ...base, ...proposal }).filter(([, value]) => value !== null));
}
