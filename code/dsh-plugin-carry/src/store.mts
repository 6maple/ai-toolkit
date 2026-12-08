import type { CarryRun } from './types.mts';
import { DatabaseSync } from 'node:sqlite';

export function openRunStore(filename: string) {
  // 打开旧单会话流程的 SQLite 存储，建表时保留已有记录。
  const db = new DatabaseSync(filename);
  db.exec('CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, child_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL)');
  // 预编译按委托 ID 和子会话 ID 查询，以及保存旧委托状态的 SQL。
  const byId = db.prepare('SELECT state FROM runs WHERE id = ?');
  const byChild = db.prepare('SELECT state FROM runs WHERE child_id = ?');
  const write = db.prepare(
    'INSERT INTO runs (id, child_id, state) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state',
  );
  const decode = (row: ReturnType<typeof byId.get>): CarryRun | undefined => {
    if (typeof row?.state !== 'string') return undefined;
    return JSON.parse(row.state) as CarryRun;
  };
  return {
    // 用委托 ID 取原快照，供同一命令续接。
    load(id: string) { return decode(byId.get(id)); },
    // 用子会话 ID 查所属委托，供共享工具定位材料。
    loadByChild(childId: string) { return decode(byChild.get(childId)); },
    // 把旧委托的步骤、回执和进度一起写入 SQLite。
    save(run: CarryRun) { write.run(run.id, run.childId, JSON.stringify(run)); },
    // 关闭旧流程存储的连接。
    close() { db.close(); },
  };
}
