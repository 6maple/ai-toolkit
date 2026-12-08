import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import type { ArchivedCarry } from './carry-view.mts';
import type { ApprovedWork, Artifact, Control, Host, Invocation, Materials, Receipt, Request, Result, Role, Session, Waiting } from './workflow-ports.mts';

interface Snapshot {
  code: string;
  // 旧委托还保存了独立的提示词表。新委托的提示词已经写在 code 中。
  prompts?: Record<string, string>;
}
interface CallRecord {
  sessionId: string;
  signature: string;
  attempt: string;
  receipt?: Receipt;
  artifact?: Artifact;
}
interface Run {
  id: string;
  request: Request;
  snapshot: Snapshot;
  sessions: Partial<Record<Role, Session>>;
  calls: Record<string, CallRecord>;
  material: Partial<Record<'goal' | 'outcome', Artifact>>;
  shared?: Partial<Record<Role, Materials>>;
  approved?: ApprovedWork;
  final?: Extract<Result, { status: 'delivered' }>;
}
type AwaitingCall = { status: 'waiting-call'; call: string; reason: 'receipt' | 'settlement' };
class RunPaused extends Error {
  readonly result: AwaitingCall | Waiting;
  constructor(result: AwaitingCall | Waiting) {
    super('Carry 正等待宿主消息或用户授权');
    this.result = result;
  }
}

export function openJournal(path: string) {
  // 打开委托日志数据库。两张表分别保存完整委托和子会话归属索引。
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS workflow_runs (id TEXT PRIMARY KEY, state TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS workflow_members (id TEXT PRIMARY KEY, run_id TEXT NOT NULL)');
  // 准备写入子会话索引、按子会话或委托查询、更新委托快照的 SQL。
  const indexMember = db.prepare('INSERT OR IGNORE INTO workflow_members VALUES (?, ?)');
  const selectMember = db.prepare('SELECT state FROM workflow_members JOIN workflow_runs ON workflow_runs.id = workflow_members.run_id WHERE workflow_members.id = ?');
  const select = db.prepare('SELECT state FROM workflow_runs WHERE id = ?');
  const upsert = db.prepare('INSERT INTO workflow_runs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state');
  return {
    historyArchive(): Map<string, ArchivedCarry> {
      // 注册投影前取得旧任务地址和已交付成果。折叠会话事件时无需再次查询数据库。
      const rows = db.prepare(`SELECT id, json_extract(state, '$.sessions') AS sessions,
        json_extract(state, '$.final.artifact.text') AS result,
        (SELECT json_group_array(json_extract(value, '$.receipt.sessionId'))
          FROM json_each(workflow_runs.state, '$.calls')
          WHERE json_type(value, '$.receipt.sessionId') = 'text') AS receipts
        FROM workflow_runs`).iterate();
      const archive = new Map<string, ArchivedCarry>();
      for (const row of rows) {
        if (typeof row.id !== 'string' || typeof row.sessions !== 'string' || typeof row.receipts !== 'string') continue;
        const receipts = new Set<string>(JSON.parse(row.receipts));
        const members = Object.values(JSON.parse(row.sessions) as Run['sessions']).filter(member => receipts.has(member.id));
        const text = typeof row.result === 'string' ? row.result : undefined;
        if (members.length || text) archive.set(row.id, { sessions: members, text });
      }
      return archive;
    },
    read(id: string): Run | undefined {
      // 按原聊天和命令组成的 ID 查询委托快照。
      const row = select.get(id);
      return typeof row?.state === 'string' ? JSON.parse(row.state) as Run : undefined;
    },
    byChild(id: string): { run: Run; member: Session } | undefined {
      // 从子会话 ID 反查所属委托，供宿主权限和共享工具核对归属。
      const row = selectMember.get(id);
      if (typeof row?.state !== 'string') return undefined;
      const run = JSON.parse(row.state) as Run;
      const member = Object.values(run.sessions).find(session => session.id === id);
      if (member) return { run, member };
    },
    save(run: Run) {
      // 在同一事务更新委托内容和子会话索引，保证两者同时可见。
      db.exec('BEGIN');
      try {
        upsert.run(run.id, JSON.stringify(run));
        for (const session of Object.values(run.sessions)) indexMember.run(session.id, run.id);
        // 两张表都写成功后提交事务。
        db.exec('COMMIT');
      } catch (error) {
        // 有一步写入失败时回滚整次保存。
        db.exec('ROLLBACK');
        throw error;
      }
    },
    // 关闭当前日志库连接。
    close() { db.close(); },
  };
}

export function bindCarryCommand({
  host, journal, workflowFile,
}: {
  host?: Host;
  journal: ReturnType<typeof openJournal>;
  workflowFile?: string;
}) {
  async function drive(
    request: Request, id: string, transport: Host, approval?: ApprovedWork,
    authorize?: (plan: Artifact) => Promise<ApprovedWork | undefined>,
  ): Promise<Result | AwaitingCall> {
    // 先从数据库读取原委托，已交付的委托可以直接返回存档结果。
    let run = journal.read(id);
    if (run) {
      if (run.request.rawInput !== request.rawInput || run.request.messageSeq !== request.messageSeq) {
        throw new Error('原命令身份不匹配');
      }
      if (run.final) return run.final;
    } else {
      // 新委托读取一次工作流源码，包含提示词，一同保存供中断后续接。
      if (!workflowFile) throw new Error('找不到要恢复的 Carry 流程快照');
      const code = await readFile(workflowFile, 'utf8');
      run = { id, request: structuredClone(request), snapshot: { code }, sessions: {}, calls: {}, material: {} };
      // 先保存请求和流程快照，再进入工作流。
      journal.save(run);
    }
    const state = run;
    function saveApproval(approval: ApprovedWork) {
      const plan = state.calls['work.plan']?.artifact;
      if (!plan || plan.source.messageId !== approval.planMessageId || plan.requestedScope !== approval.scope ||
          !approval.approvalId) throw new Error('授权不属于这份计划');
      state.approved = structuredClone(approval);
      journal.save(state);
    }

    if (approval) saveApproval(approval);

    // 去掉 TypeScript 类型后按快照内容加载，续接使用当时的版本。
    const { handleCarryCommand }: { handleCarryCommand(request: Request, control: Control): Promise<Result> } = await import(
      'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(state.snapshot.code)).toString('base64')
    );

    async function runCall(session: Session, call: Invocation, first: boolean) {
      const { key, prompt, input } = call;
      const prompts = state.snapshot.prompts;
      const promptText = prompts === undefined ? prompt
        : Object.hasOwn(prompts, prompt) ? prompts[prompt] : undefined;
      if (!promptText?.trim()) throw new Error('缺少提示词，轮次：' + key);
      const scope = session.role === 'execution' && call.writeFor && state.approved?.planMessageId === call.writeFor
        ? state.approved.scope : 'read-only';
      const signature = createHash('sha256').update(JSON.stringify([session, prompt, input, first, call.shared, scope])).digest('hex');
      let record = state.calls[key];
      const resuming = record !== undefined;
      if (record && record.signature !== signature) throw new Error('轮次材料或会话与已保存记录不同：' + key);
      if (record?.artifact) return structuredClone(record.artifact);
      if (!record) {
        record = { sessionId: session.id, signature, attempt: randomUUID() };
        state.calls[key] = record;
        if (call.shared) {
          state.shared ??= {};
          state.shared[session.role] = structuredClone(call.shared);
        }
        journal.save(state);
      }
      if (!record.receipt) {
        // 有尝试记录就查回执；只有首次发送时才向 DSH 提交这轮消息。
        const receipt = resuming ? await transport.findReceipt(session.id, record.attempt)
          : await transport.submit(session, { ...call, attempt: record.attempt, promptText, scope }, first);
        if (!receipt) throw new RunPaused({ status: 'waiting-call', call: key, reason: 'receipt' });
        if (receipt.sessionId !== session.id) throw new Error('宿主回执属于另一个会话');
        record.receipt = receipt;
        journal.save(state);
      }
      // 按回执读取已落盘的回复；取不到结果时保留等待状态。
      const settled = await transport.readSettled(record.receipt);
      if (!settled) throw new RunPaused({ status: 'waiting-call', call: key, reason: 'settlement' });
      const { turn, assistantEventSeq, ...result } = structuredClone(settled);
      record.artifact = { ...result, source: { ...record.receipt, turn, assistantEventSeq } };
      journal.save(state);
      return structuredClone(record.artifact);
    }

    function approvalFor(plan: Artifact) {
      const granted = state.approved;
      return granted && granted.planMessageId === plan.source.messageId && granted.scope === plan.requestedScope
        ? structuredClone(granted) : undefined;
    }

    const control: Control = {
      calls: {
        async openCarry(parentId, shared) {
          if (parentId !== state.request.sessionId) throw new Error('Carry 会话所属原聊天不匹配');
          const session = state.sessions.carry ?? { id: randomUUID(), role: 'carry', parentId } as const;
          if (!state.sessions.carry) {
            state.sessions.carry = session;
            state.shared = { ...state.shared, carry: structuredClone(shared) };
            journal.save(state);
          }
          // 会话 ID 和共享原话先存入数据库，再要求 DSH 创建或恢复会话。
          await transport.openCarry(session);
          return session;
        },
        async start(parentId: string, role: Role, call: Invocation) {
          const session = state.sessions[role] ?? { id: randomUUID(), role, parentId };
          if (session.parentId !== parentId) throw new Error('会话所属任务与父级不匹配');
          state.sessions[role] = session;
          const result = await runCall(session, call, true);
          return { session, result };
        },
        followup(session: Session, call: Invocation) {
          if (state.sessions[session.role]?.id !== session.id) throw new Error('续轮目标不在此委托');
          return runCall(session, call, false);
        },
      },
      record: {
        save(name, artifact) {
          state.material[name] = structuredClone(artifact);
          journal.save(state);
          return structuredClone(artifact);
        },
      },
      approvalFor,
      async authorizeWork(plan) {
        const existing = approvalFor(plan);
        if (existing) return existing;
        // 等 DSH 在原聊天收取写入授权，再从当前执行会话继续。
        const grant = await authorize?.(plan);
        if (!grant) throw new RunPaused({
          status: 'waiting', stage: 'execution',
          reason: authorize ? 'authorization-declined' : 'authorization', artifact: plan,
        });
        saveApproval(grant);
        return structuredClone(grant);
      },
    };
    try {
      let result = await handleCarryCommand(state.request, control);
      // 旧工作流快照使用返回值请求授权。
      if (result.status === 'waiting' && result.reason === 'authorization' && authorize) {
        // 把等待状态里的计划交给原聊天审批，仅保存明确批准的计划。
        const grant = await authorize(result.artifact);
        if (!grant) return { ...result, reason: 'authorization-declined' };
        saveApproval(grant);
        // 从同一快照继续，已结算的轮次会直接复用保存结果。
        result = await handleCarryCommand(state.request, control);
      }
      if (result.status === 'delivered') {
        state.final = result;
        journal.save(state);
      }
      return result;
    } catch (error) {
      if (!(error instanceof RunPaused)) throw error;
      return error.result;
    }
  }

  const inFlight = new Map<string, { raw: string; seq: number; approval?: string; pending: Promise<Result | AwaitingCall> }>();
  return (request: Request, approval?: ApprovedWork, invocation?: {
    host: Host;
    authorize?: (plan: Artifact) => Promise<ApprovedWork | undefined>;
    release?: (member: Session) => Promise<void>;
  }): Promise<Result | AwaitingCall> => {
    const id = JSON.stringify([request.sessionId, request.commandId]);
    const current = inFlight.get(id);
    const grant = approval && JSON.stringify(approval);
    if (current) {
      if (current.raw !== request.rawInput || current.seq !== request.messageSeq || current.approval !== grant) {
        return Promise.reject(new Error('同一委托有另一项操作进行中'));
      }
      return current.pending;
    }
    const transport = invocation?.host ?? host;
    if (!transport) return Promise.reject(new Error('Carry 缺少宿主接入'));
    const pending = drive(request, id, transport, approval, invocation?.authorize).finally(async () => {
      try {
        if (invocation?.release) {
          const members = Object.values(journal.read(id)?.sessions ?? {}).reverse();
          const errors: unknown[] = [];
          for (const member of members) {
            // 由宿主依次释放子会话，单个释放失败也继续清理其他会话。
            try { await invocation.release(member); } catch (error) { errors.push(error); }
          }
          if (errors.length) throw new AggregateError(errors, 'Carry 暂未释放全部 DSH 会话');
        }
      } finally {
        inFlight.delete(id);
      }
    });
    inFlight.set(id, { raw: request.rawInput, seq: request.messageSeq, approval: grant, pending });
    return pending;
  };
}
