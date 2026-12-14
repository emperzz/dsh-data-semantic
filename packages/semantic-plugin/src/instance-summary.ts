import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeStore, SQLiteSources } from 'dsh-semantic-core';
import { isHiddenFile, isYamlFileName } from '../../semantic-core/src/fs/file-names.ts';

const directories = { assets: '资产', fields: '字段', metrics: '指标', domain: '领域卡' };

function read(value: () => string) {
  try { return value(); } catch { return '未知（读取失败）'; }
}

export function instanceSummary(root: string, store: Pick<KnowledgeStore, 'getAutoReviewPolicy'>,
  sqlite: Pick<SQLiteSources, 'discoverySummary'>) {
  const counts = new Map<string, { stamp: string; count: number }>();
  function count(directory: string) {
    const path = join(root, directory);
    const info = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (!info) {
      counts.delete(directory);
      return '目录缺失';
    }
    const stamp = [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join('/');
    const cached = counts.get(directory);
    if (cached?.stamp === stamp) return String(cached.count);
    const count = readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !isHiddenFile(entry.name) && isYamlFileName(entry.name)).length;
    counts.set(directory, { stamp, count });
    return String(count);
  }
  return () => {
    const files = Object.entries(directories).map(([path, label]) => label + '=' + read(() => count(path)));
    const policy = read(() => store.getAutoReviewPolicy().enabled ? '开启' : '关闭');
    return 'SQLite ' + read(() => sqlite.discoverySummary()) + '，自动审批=' + policy +
      '。发布目录 YAML 文件数（未校验）' + files.join('，') + '。以工具实时查询为准。';
  };
}
