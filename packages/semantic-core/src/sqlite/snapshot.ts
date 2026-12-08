import { lstatSync, realpathSync } from 'node:fs';
import { SQLiteSourceError } from './types.ts';

export function snapshotIdentity(path: string): string {
  const unavailable = new SQLiteSourceError(409, 'SQLite 快照不可用。请选择读取期间保持稳定的数据库文件。');
  let file;
  try {
    file = lstatSync(path, { bigint: true });
    if (!file.isFile() || realpathSync.native(path) !== path) throw unavailable;
  } catch {
    throw unavailable;
  }
  for (const suffix of ['-wal', '-journal']) {
    const journal = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (journal && (!journal.isFile() || journal.size > 0)) {
      throw new SQLiteSourceError(409, 'SQLite 快照带有 WAL 或回滚日志。请使用已完成检查点和恢复的稳定快照。');
    }
  }
  return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
}
