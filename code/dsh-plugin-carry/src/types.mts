import type { Scope, Session as WorkflowSession } from './workflow-ports.mts';
import type { CommandInvocation } from '@deepseek-ai/dsh-commands';
import type { ContentBlock, MessageId } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session';

export type { SessionEvent };
export type AssistantEvent = Extract<SessionEvent, { type: 'assistant/message' }>;

export interface OriginSession {
  id: SessionId;
  cwd?: string | null;
  eventAt(seq: SessionSeq): SessionEvent | undefined;
  events(from: number, before: number): readonly SessionEvent[];
}

export interface CommandIdentity {
  sessionId: SessionId;
  commandSeq: SessionSeq;
  commandId: CommandInvocation['commandId'];
  rawInput: string;
  instruction?: string;
  relatedTo?: string;
  sourceCallId?: string;
  attachments?: readonly ContentBlock[];
  taskIds?: Readonly<Record<'worker' | 'reviewer', SessionId>>;
  reusedWorker?: boolean;
}

export interface CarryCommand extends CommandIdentity {
  origin: OriginSession;
  parent: Agent;
  signal: AbortSignal;
  onProgress?(text: string): void;
}

export interface DialogueMessage {
  role: 'user' | 'assistant';
  text: string;
  source: { sessionId: string; seq: number };
}

export interface CarryRequest {
  message: DialogueMessage;
  history: DialogueMessage[];
  window: { fromSeq: number; beforeSeq: number; omitted: boolean };
  workspace: string | null;
}

export interface WorkflowStep {
  prompt: string;
  input: string[];
  output: string;
  promptText: string;
}

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface StepValue {
  text: string;
  source: { childSessionId: string; turn: number; assistantEventSeq: number; correctionSeq?:number };
}

export interface Receipt {
  childId: SessionId;
  messageId: MessageId;
  claimedTurn?: number;
}

export interface PendingStep {
  id: string;
  output: string;
  message: TextBlock[];
  receipt?: Receipt;
}

export type SettledTurn =
  | { status: 'completed'; value: StepValue }
  | { status: 'stopped'; reason: string }
  | { status: 'waiting'; reason: string };

export type CarryResult =
  | ({ status: 'completed'; output: string } & StepValue)
  | { status: 'stopped'; step: string; reason: string }
  | { status: 'waiting'; step: string; reason: string;questionIds?:readonly string[];partial?:StepValue };

export interface CarryRun {
  id: string;
  request: CarryRequest;
  steps: WorkflowStep[];
  parentId: SessionId;
  childId: SessionId;
  next: number;
  pending: PendingStep | null;
  outputs: [string, StepValue][];
  result?: CarryResult;
}

export type SharedValue = CarryRequest | { path: string | null } | StepValue;
export type RunCarry = (command: CarryCommand) => Promise<CarryResult>;

export interface EnqueueStep {
  parent: Agent;
  parentId: SessionId;
  childId: SessionId;
  first: boolean;
  attemptId: string;
  output: string;
  message: TextBlock[];
  signal: AbortSignal;
  workflow?: WorkflowSession & { scope: Scope };
}

export type ObservedTurn =
  | { discarded: true }
  | { discarded?: false; events: readonly SessionEvent[]; claimedTurn?: number };

export interface CarryHost {
  enqueue(step: EnqueueStep): Promise<Receipt>;
  findReceipt(childId: SessionId, attemptId: string, command: CarryCommand): Promise<Receipt | undefined>;
  readSettledEvents(receipt: Receipt, command: CarryCommand): Promise<ObservedTurn>;
  release?(childId: SessionId): Promise<void>;
}
