import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { MemoryBatch, Positions } from './memory-materials.mts';

export type MemoryRequest = { id: string; owner: string; kind: 'incremental' | 'explicit'; sourceKey: string | null;
  sourceHash: string | null; state: 'pending' | 'running' | 'failed' | 'completed' | 'superseded'; batch: string | null; report: string | null; ranges: string | null; maintenanceSession: string | null };
export type MemoryOutcome = { session: string; report: string; positions?: Positions; remaining: boolean };

export function openMemoryQueue(directory: string,{independent=false}:{independent?:boolean}={}) {
  mkdirSync(resolve(directory), { recursive: true });
  const root = realpathSync(directory);
  const db = new DatabaseSync(join(root, 'maintenance.sqlite'), { timeout: 0 });
  // One local memory owner, including other profiles using the same canonical root.
  // The exclusive lock is released by SQLite when the connection/process closes.
  try {
    db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS requests (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL,
        kind TEXT NOT NULL, sourceKey TEXT UNIQUE, sourceHash TEXT,
        state TEXT NOT NULL, batch TEXT, ranges TEXT, report TEXT, maintenanceSession TEXT, finishedAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS enabled (owner TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS progress (
        owner TEXT PRIMARY KEY, positions TEXT NOT NULL, finishedAt INTEGER NOT NULL
      );
    `);
    if(independent){
      const legacy=db.prepare("SELECT kind,state,count(*) AS count FROM requests WHERE owner NOT LIKE 'carry-cli:%' AND owner NOT LIKE 'carry-auto:%' AND state IN ('pending','running','failed') GROUP BY kind,state").all();
      if(legacy.length)throw Error('Legacy native memory requests are still unfinished; settle or explicitly migrate them before changing queue owner: '+JSON.stringify(legacy));
      const old=Number(db.prepare("SELECT count(*) AS n FROM progress WHERE owner NOT LIKE 'carry-auto:%'").get()?.n??0);
      if(old)throw Error('Legacy progress requires explicit reconciliation before switching queue owner');
    }
    db.exec("UPDATE requests SET state='pending' WHERE state='running'; COMMIT;");
  } catch (error) { db.close(); throw error; }
  const byId = db.prepare('SELECT * FROM requests WHERE id=?');
  const bySource = db.prepare('SELECT * FROM requests WHERE sourceKey=?');
  const asRequest = (row: ReturnType<typeof byId.get>) => row as unknown as MemoryRequest | undefined;
  function get(id: string) { return asRequest(byId.get(id)); }
  function enqueue(owner: string, explicit?: { key: string; text: string }, batch?: MemoryBatch) {
    if (explicit && batch) throw new Error('明确请求不能携带增量批次');
    if (explicit && (!explicit.key.trim() || !explicit.text.trim())) throw new Error('明确记忆请求缺少原始来源或正文');
    const hash = explicit ? createHash('sha256').update(explicit.text).digest('hex') : null;
    const existing = explicit ? asRequest(bySource.get(explicit.key)) : unfinished(owner);
    if (existing) {
      if (existing.owner !== owner || (explicit && existing.sourceHash !== hash)) throw new Error('记忆请求来源与已保存内容不一致');
      return existing;
    }
    const id=randomUUID();
    db.prepare("INSERT INTO requests(id,owner,kind,sourceKey,sourceHash,state,batch,ranges) VALUES(?,?,?,?,?,'pending',?,?)")
      .run(id, owner, explicit ? 'explicit' : 'incremental', explicit?.key ?? null, hash,
        batch ? JSON.stringify(batch) : null, batch ? JSON.stringify(batch.ranges) : null);
    return get(id)!;
  }
  function enable(owner:string) { db.prepare('INSERT OR IGNORE INTO enabled(owner) VALUES(?)').run(owner); }
  function owners():string[] { return db.prepare('SELECT owner FROM enabled ORDER BY rowid').all().map(row=>String(row.owner)); }
  function counts(){const result:{pending:number;running:number;failed:number;completed:number;superseded?:number}={pending:0,running:0,failed:0,completed:0};if(independent)result.superseded=0;for(const row of db.prepare('SELECT state,count(*) AS count FROM requests GROUP BY state').all()){const state=String(row.state);if(Object.hasOwn(result,state))result[state as keyof typeof result]=Number(row.count);}return result;}
  function recent(limit=100) { return db.prepare('SELECT id,owner,kind,state,report,maintenanceSession,finishedAt FROM requests ORDER BY seq DESC LIMIT ?').all(limit); }
  function enabled(owner:string) { return !!db.prepare('SELECT owner FROM enabled WHERE owner=?').get(owner); }
  function retryOwner(owner: string) {
    db.prepare("UPDATE requests SET state='pending' WHERE owner=? AND state='failed'").run(owner);
  }
  function pending() {
    return db.prepare("SELECT q.* FROM requests q WHERE q.state='pending' AND (q.kind='explicit' OR NOT EXISTS (SELECT 1 FROM requests older WHERE older.owner=q.owner AND older.kind='incremental' AND older.seq<q.seq AND older.state IN ('failed','running'))) ORDER BY q.seq").all() as unknown as MemoryRequest[];
  }
  function unfinished(owner: string) {
    return asRequest(db.prepare(
      "SELECT * FROM requests WHERE owner=? AND kind='incremental' AND state IN ('pending','failed') ORDER BY seq LIMIT 1"
    ).get(owner));
  }
  function retryAutomatic() {
    db.prepare("UPDATE requests SET state='pending' WHERE owner LIKE 'carry-auto:%' AND kind='incremental' AND state='failed'").run();
  }
  function supersedeAutomatic(source:string,id:string,reason:string){
    if(db.prepare("UPDATE requests SET state='superseded',report=?,finishedAt=?,batch=NULL WHERE id=? AND owner=? AND kind='incremental' AND state IN ('pending','failed')")
      .run(reason,Date.now(),id,'carry-auto:'+source).changes!==1)throw Error('Automatic frozen range cannot be superseded');
  }
  function automaticStates() {
    const result = new Map<string, { position: unknown; unfinished: boolean; settled: boolean; frozenPosition?:unknown; requestId?:string }>();
    for (const row of db.prepare("SELECT owner,positions FROM progress WHERE owner LIKE 'carry-auto:%'").all()) {
      const source = String(row.owner).slice('carry-auto:'.length);
      result.set(source, { position: JSON.parse(String(row.positions))[source], unfinished: false, settled: true });
    }
    for (const row of db.prepare("SELECT id,owner,json_extract(batch,'$.positions') AS positions FROM requests WHERE owner LIKE 'carry-auto:%' AND state IN ('pending','failed','running')").all()) {
      const source = String(row.owner).slice('carry-auto:'.length);
      const position = result.get(source)?.position;
      const frozenPosition=row.positions?JSON.parse(String(row.positions))[source]:null;
      result.set(source, { position: position ?? frozenPosition, unfinished: true, settled: !!position,frozenPosition,requestId:String(row.id) });
    }
    return result;
  }
  function automaticScanned(day: string): number {
    const row = db.prepare(`SELECT COALESCE(SUM(json_extract(r.value,'$.scannedBytes')),0) AS n
      FROM requests q, json_each(q.ranges) r
      WHERE q.owner LIKE 'carry-auto:%' AND json_extract(r.value,'$.scanDay')=?`).get(day);
    return Number(row?.n ?? 0);
  }
  function manualScanned(id: string): number {
    const row = db.prepare("SELECT COALESCE(SUM(json_extract(r.value,'$.scannedBytes')),0) AS n FROM requests q, json_each(q.ranges) r WHERE q.owner LIKE 'carry-auto:%' AND json_extract(r.value,'$.manualScanId')=?").get(id);
    return Number(row?.n ?? 0);
  }
  function manualScanResult(id:string){
    const result={bytes:manualScanned(id),pending:0,running:0,failed:0,completed:0,superseded:0};
    for(const row of db.prepare("SELECT q.state,count(*) AS n FROM requests q,json_each(q.ranges) r WHERE q.owner LIKE 'carry-auto:%' AND json_extract(r.value,'$.manualScanId')=? GROUP BY q.state").all(id)){
      const state=String(row.state);if(state!=='bytes'&&Object.hasOwn(result,state))result[state as keyof typeof result]=Number(row.n);
    }
    return result;
  }
  function prior(owner: string): { positions: Positions; finishedAt: number } {
    const row=db.prepare('SELECT positions,finishedAt FROM progress WHERE owner=?').get(owner);
    return row ? { positions: JSON.parse(String(row.positions)), finishedAt: Number(row.finishedAt) } : { positions: {}, finishedAt: 0 };
  }
  function start(id: string) {
    if (db.prepare("UPDATE requests SET state='running' WHERE id=? AND state='pending'").run(id).changes !== 1) throw new Error('记忆请求无法开始');
  }
  function freeze(id: string, batch: MemoryBatch) {
    if (db.prepare("UPDATE requests SET batch=?,ranges=? WHERE id=? AND state='running' AND batch IS NULL").run(JSON.stringify(batch),JSON.stringify(batch.ranges),id).changes !== 1) throw new Error('记忆批次无法保存');
  }
  function complete(request: MemoryRequest, result: MemoryOutcome) {
    completeMany([{request,result}]);
  }
  function completeMany(items: {request:MemoryRequest; result:MemoryOutcome}[]) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const {request,result} of items) {
        if(request.kind==='incremental') {
          if(!result.positions)throw new Error('增量维护缺少实际范围');
          for(const [id,position] of Object.entries(prior(request.owner).positions)) {
            const next=result.positions[id];
            if(!next||next.seq<position.seq||(next.seq===position.seq&&next.offset<position.offset)) {
              // Only a frozen automatic rescan can replace a previous position.
              const frozen = request.owner==='carry-auto:'+id && request.batch ? JSON.parse(request.batch) : null;
              const range = frozen?.ranges?.[0];
              if(!next || !range?.rescan || range.sessionId!==id || range.fromSeq!==0 ||
                range.beforeSeq!==next.offset || JSON.stringify(frozen.positions[id])!==JSON.stringify(next))
                throw new Error('记忆处理位置不能倒退');
            }
          }
        }
        if (db.prepare("UPDATE requests SET state='completed',report=?,finishedAt=?,maintenanceSession=?,batch=NULL WHERE id=? AND state='running'")
            .run(result.report,Date.now(),result.session,request.id).changes !== 1) throw new Error('记忆完成记录保存失败');
        if (request.kind==='incremental' && result.positions) db.prepare(
          'INSERT INTO progress(owner,positions,finishedAt) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET positions=excluded.positions,finishedAt=excluded.finishedAt'
        ).run(request.owner,JSON.stringify(result.positions),Date.now());
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function fail(id:string,error:unknown) {
    db.prepare("UPDATE requests SET state='failed',report=? WHERE id=? AND state='running'").run(String(error),id);
  }
  return { root, get, explicitRequest:(key:string)=>asRequest(bySource.get(key)), enqueue, enable, enabled, owners, recent, counts, retryOwner, pending, unfinished, retryAutomatic, automaticStates,supersedeAutomatic, automaticScanned, manualScanned, manualScanResult, prior, start, freeze, complete, completeMany, fail, close:()=>db.close() };
}

export class MemoryWorkerUnsettled extends Error {}

export function createMemoryWorker(queue: ReturnType<typeof openMemoryQueue>, options:{
  available(owner:string):boolean;
  run(request:MemoryRequest, prior:Positions, freeze:(batch:MemoryBatch)=>void):Promise<MemoryOutcome>;
  onResult?(request:MemoryRequest,result:MemoryOutcome):void|Promise<void>;
  onError?(error:unknown,request:MemoryRequest,stage:'run'|'publish'):void;
}) {
  let active:Promise<void>|undefined, stopped=false, unsafe=false, wakeRequested=false;
  function kick():Promise<void> {
    if (stopped) return Promise.resolve();
    if (active) {wakeRequested=true;return active;}
    wakeRequested=false;
    active=Promise.resolve().then(async()=>{
      while(!stopped) {
        const next=queue.pending().find(row=>options.available(row.owner));
        if(!next) break;
        queue.start(next.id);
        let result:MemoryOutcome;
        try {
          result=await options.run(next,queue.prior(next.owner).positions,batch=>queue.freeze(next.id,batch));
          queue.complete(next,result);
        } catch(error) {
          queue.fail(next.id,error);
          options.onError?.(error,next,'run');
          if(error instanceof MemoryWorkerUnsettled){unsafe=true;stopped=true;}
          continue;
        }
        try { await options.onResult?.(next,result); }
        catch(error) { options.onError?.(error,next,'publish'); } // UI projection is not the canonical cursor.
      }
    }).finally(()=>{active=undefined;if(wakeRequested&&!stopped)return kick();});
    return active;
  }
  return { kick, async stop() { stopped=true; await active; if(unsafe) throw new Error('维护Agent尚未确认停止，保留唯一执行者锁'); queue.close(); } };
}
