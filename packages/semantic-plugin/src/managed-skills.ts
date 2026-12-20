import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { SkillRegistry } from '@deepseek-ai/dsh-skill';
import { parse, stringify } from 'yaml';
import { publishYaml } from '../../semantic-core/src/fs/atomic-write.ts';
import {
  isSkillId, skillDraftError, type SkillDetail, type SkillDraft, type SkillMutation, type SkillSummary,
} from './skill-api.ts';

const deletionMarker = '# Deleted bundled skill\n';
// Only the original defaults predate the custom invocation namespace.
const legacyNames = new Set(['asset-maintenance', 'domain-knowledge', 'source-library', 'proposal-tools']);
export const defaultSkillIds = [
  ...legacyNames, 'source-profiling', 'field-modeling', 'semantic-maintenance', 'metric-modeling', 'semantic-build', 'semantic-review',
];
const invocationPrefix = 'semantic-';
const encodedIdPrefix = 'id-';
const provider = 'semantic-workbench-managed-skills';

type InvalidSkill = Extract<SkillSummary, { status: 'invalid' }>;
type SkillRecord = SkillDetail | InvalidSkill;
type SkillErrorCode = 'SKILL_INVALID' | 'SKILL_EXISTS' | 'SKILL_NOT_FOUND' | 'SKILL_STALE';

class SkillError extends Error {
  readonly code: SkillErrorCode;

  constructor(code: SkillErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function skillFileId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && !/^[.]|[<>:"/\\|?*\u0000-\u001f]/u.test(id);
}

function decodeSkill(id: string, text: string, bundled: boolean): SkillRecord {
  const version = hash(text);
  const invalid = (error: string): InvalidSkill => ({ id, version, status: 'invalid', error });
  if (!isSkillId(id)) return invalid('技能文件名不符合 ID 格式。');
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (!frontmatter) return invalid('缺少 YAML frontmatter。');
  let metadata: unknown;
  try {
    metadata = parse(frontmatter[1], { maxAliasCount: 0 });
  } catch {
    return invalid('无法解析 YAML frontmatter。');
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) ||
      Object.keys(metadata).some((key) => !['name', 'description', 'enabled'].includes(key))) {
    return invalid('frontmatter 只接受 name、description 和 enabled。');
  }
  const draft = { enabled: true, ...metadata, body: text.slice(frontmatter[0].length) };
  const error = skillDraftError(draft);
  if (error) return invalid(error);
  const { name, description, body, enabled } = draft as SkillDraft;
  const nativeId = !id.startsWith(encodedIdPrefix) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)
    ? id : encodedIdPrefix + Buffer.from(id).toString('hex');
  const invocationName = bundled && legacyNames.has(id) ? id : invocationPrefix + nativeId;
  return { id, version, name, description, body, enabled, chars: body.length, invocationName, status: 'valid' };
}

export class ManagedSkills {
  private readonly root: string;
  private readonly defaults: ReadonlyMap<string, string>;

  constructor(root: string, defaults: ReadonlyMap<string, string>) {
    this.root = root;
    this.defaults = defaults;
  }

  private path(id: string) {
    if (!skillFileId(id)) throw new SkillError('SKILL_INVALID', '技能 ID 无效。');
    return join(this.root, id + '.md');
  }

  list(): SkillSummary[] {
    const ids = new Set(this.defaults.keys());
    try {
      for (const file of readdirSync(this.root, { withFileTypes: true })) {
        const id = file.name.slice(0, -3);
        if ((file.isFile() || file.isSymbolicLink()) && file.name.endsWith('.md') && skillFileId(id)) ids.add(id);
      }
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
    return [...ids].sort().flatMap<SkillSummary>((id) => {
      const skill = this.get(id);
      if (!skill) return [];
      if (skill.status === 'invalid') return [skill];
      const { body, ...summary } = skill;
      return [summary];
    });
  }

  get(id: string): SkillRecord | undefined {
    const path = this.path(id);
    let text: string | undefined;
    try {
      // Do not let a noncanonical name resolve to a different file on case-insensitive disks.
      if (!isSkillId(id) && !readdirSync(this.root).includes(id + '.md')) return undefined;
      const info = lstatSync(path);
      if (!info.isFile()) return {
        id, version: hash(String(info.ino) + ':' + info.mtimeMs), status: 'invalid', error: '技能文件必须是普通 Markdown 文件。',
      };
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      text = this.defaults.get(id);
    }
    return text === undefined || (this.defaults.has(id) && text === deletionMarker) ? undefined : decodeSkill(id, text, this.defaults.has(id));
  }

  private save(id: string, draft: SkillDraft, operation: 'create' | 'replace') {
    const error = skillDraftError(draft);
    if (error) throw new SkillError('SKILL_INVALID', error);
    const path = this.path(id);
    const { name, description, enabled, body } = draft;
    const text = '---\n' + stringify({ name: name.trim(), description: description.trim(), enabled }) + '---\n' + body;
    mkdirSync(this.root, { recursive: true });
    // A removed default has a marker at this path. Published custom files are
    // created exclusively so concurrent duplicate creates cannot overwrite one.
    try {
      publishYaml(path, text, operation);
    } catch (error) {
      if (hasCode(error, 'EEXIST')) throw new SkillError('SKILL_EXISTS', '该技能 ID 已存在。');
      throw error;
    }
    return decodeSkill(id, text, this.defaults.has(id));
  }

  create(id: string, draft: SkillDraft) {
    if (!isSkillId(id)) throw new SkillError('SKILL_INVALID', '技能 ID 无效。');
    if (this.get(id)) throw new SkillError('SKILL_EXISTS', '该技能 ID 已存在。');
    return this.save(id, draft, this.defaults.has(id) ? 'replace' : 'create');
  }

  private current(id: string, version: string) {
    const record = this.get(id);
    if (!record) throw new SkillError('SKILL_NOT_FOUND', '找不到该技能。');
    if (record.version !== version) throw new SkillError('SKILL_STALE', '技能已更新，请重新打开后再操作。');
    return record;
  }

  update(id: string, version: string, draft: SkillDraft) {
    const record = this.current(id, version);
    if (record.status === 'invalid') throw new SkillError('SKILL_INVALID', '非法技能只能删除。');
    return this.save(id, draft, 'replace');
  }

  remove(id: string, version: string) {
    this.current(id, version);
    const path = this.path(id);
    if (this.defaults.has(id)) {
      mkdirSync(this.root, { recursive: true });
      publishYaml(path, deletionMarker, 'replace');
    } else {
      unlinkSync(path);
    }
  }
}

function candidateFields(skill: Extract<SkillSummary, { status: 'valid' }>) {
  return {
    name: skill.invocationName, description: skill.name + ' — ' + skill.description,
    invocation: { modelInvocable: true, userInvocable: true }, source: 'custom', provider,
  };
}

export function registerManagedSkills(service: Pick<SkillRegistry, 'registerProvider'>, store: ManagedSkills) {
  let invalidate = () => {};
  service.registerProvider((control) => {
    invalidate = control.invalidate;
    return {
      name: provider,
      async list() {
        return store.list().flatMap((skill) => skill.status === 'valid' && skill.enabled
          ? [{ ...candidateFields(skill), rank: 300, locator: skill.id }] : []);
      },
      async get(candidate) {
        if (!isSkillId(candidate.locator)) return undefined;
        const skill = store.get(candidate.locator);
        if (skill?.status !== 'valid' || !skill.enabled || skill.invocationName !== candidate.name) return undefined;
        return { ...candidateFields(skill), content: skill.body };
      },
    };
  });
  return () => invalidate();
}

export async function managedSkillsRequest(request: Request, store: ManagedSkills, invalidate: () => void): Promise<Response> {
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (id === null) return json(store.list());
      const skill = store.get(id);
      return skill ? json(skill) : json({ code: 'SKILL_NOT_FOUND', message: '找不到该技能。' }, 404);
    }
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return json({ message: '请求必须使用 JSON。' }, 415);
    }
    const data = await request.json().catch(() => undefined) as Partial<SkillMutation> | undefined;
    if (!data || !skillFileId(data.id)) throw new SkillError('SKILL_INVALID', '技能 ID 无效。');
    let result: unknown;
    if (data.operation === 'create' && data.draft) {
      result = store.create(data.id, data.draft);
    } else if (data.operation === 'update' && data.draft && typeof data.version === 'string') {
      result = store.update(data.id, data.version, data.draft);
    } else if (data.operation === 'delete' && typeof data.version === 'string') {
      store.remove(data.id, data.version);
      result = { id: data.id };
    } else {
      throw new SkillError('SKILL_INVALID', '技能操作无效。');
    }
    invalidate();
    return json(result, data.operation === 'create' ? 201 : 200);
  } catch (error) {
    if (!(error instanceof SkillError)) return json({ message: '无法读取或保存技能。' }, 500);
    const status = { SKILL_INVALID: 422, SKILL_NOT_FOUND: 404, SKILL_STALE: 409, SKILL_EXISTS: 409 }[error.code];
    return json({ code: error.code, message: error.message }, status);
  }
}
