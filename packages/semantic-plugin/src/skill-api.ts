export const managedSkillsPath = 'api/semantic-workbench.skills';
export const skillInvocationPrefix = 'semantic-';
export const skillLimits = { id: 64, name: 64, description: 300, body: 20_000 };

export type SkillDraft = { name: string; description: string; body: string; enabled: boolean };
type SkillIdentity = { id: string; version: string };
export type SkillSummary = SkillIdentity & (
  { status: 'valid'; name: string; description: string; enabled: boolean; chars: number; invocationName: string } |
  { status: 'invalid'; error: string }
);
export type SkillDetail = Extract<SkillSummary, { status: 'valid' }> & { body: string };
export type SkillMutation =
  { operation: 'create'; id: string; draft: SkillDraft } |
  { operation: 'update'; id: string; version: string; draft: SkillDraft } |
  { operation: 'delete'; id: string; version: string };

export function isSkillId(value: unknown): value is string {
  return typeof value === 'string' && !value.startsWith(skillInvocationPrefix) && /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(value) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/u.test(value);
}

export function invalidSkillIdMessage(id: string): string {
  return id.startsWith(skillInvocationPrefix)
    ? '技能 ID 不能以 ' + skillInvocationPrefix + ' 开头。调用时会自动添加此前缀。'
    : '技能 ID 格式无效。';
}

export function skillDraftError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' ||
      Object.keys(value).some((key) => !['name', 'description', 'body', 'enabled'].includes(key))) return '技能表单无效。';
  const { name, description, body, enabled } = value as Partial<SkillDraft>;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > skillLimits.name || /[\r\n]/u.test(name)) {
    return '名称必须为 1 至 64 个字符，且只能占一行。';
  }
  if (typeof description !== 'string' || description.trim().length === 0 ||
      description.length > skillLimits.description || /[\r\n]/u.test(description)) {
    return '描述必须为 1 至 300 个字符，且只能占一行。';
  }
  if (typeof enabled !== 'boolean') return '启用状态无效。';
  if (typeof body !== 'string' || body.length > skillLimits.body) return '正文最多 20000 个字符。';
}
