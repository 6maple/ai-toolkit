export type Role = 'carry' | 'cognition' | 'execution';
export type Scope = 'read-only' | 'workspace-write';
export type Review = 'pass' | 'revise' | 'blocked';
export type Materials = Readonly<Record<string, unknown>>;

export interface Request {
  sessionId: string;
  commandId: string;
  messageSeq: number;
  rawInput: string;
  recent: readonly { seq: number; role?: 'user' | 'assistant'; text: string }[];
  workspace: string | null;
}

export interface Session {
  id: string;
  parentId: string;
  role: Role;
}
export interface Receipt {
  sessionId: string;
  messageId: string;
}
export interface Artifact {
  text: string;
  evidence: readonly string[];
  review?: Review;
  requestedScope?: Scope;
  source: Receipt & { turn: number; assistantEventSeq: number };
}
export type ModelOutput = Omit<Artifact, 'source'>;
export type SettledOutput = ModelOutput & { turn: number; assistantEventSeq: number };
export interface Invocation {
  key: string;
  prompt: string;
  input: Materials;
  shared?: Materials;
  writeFor?: string;
}
export interface Host {
  openCarry(session: Session): Promise<void>;
  submit(session: Session, invocation: Invocation & { attempt: string; promptText: string; scope: Scope }, first: boolean): Promise<Receipt>;
  findReceipt(sessionId: string, attempt: string): Promise<Receipt | undefined>;
  readSettled(receipt: Receipt): Promise<SettledOutput | undefined>;
}
export interface Calls {
  openCarry(parentId: string, shared: Materials): Promise<Session>;
  start(parentId: string, role: Role, call: Invocation): Promise<{ session: Session; result: Artifact }>;
  followup(session: Session, call: Invocation): Promise<Artifact>;
}
export interface ApprovedWork {
  scope: Scope;
  approvalId: string;
  planMessageId: string;
}
export interface WorkRecord {
  save(name: 'goal' | 'outcome', artifact: Artifact): Artifact;
}
export interface Control {
  calls: Calls;
  record: WorkRecord;
  approvalFor(plan: Artifact): ApprovedWork | undefined;
  authorizeWork(plan: Artifact): Promise<ApprovedWork>;
}
export interface Waiting {
  status: 'waiting';
  stage: 'cognition' | 'execution';
  reason: 'review' | 'authorization' | 'authorization-declined';
  artifact: Artifact;
}
export type Result = { status: 'delivered'; artifact: Artifact } | Waiting;
