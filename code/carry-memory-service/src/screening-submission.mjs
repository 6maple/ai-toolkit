import { screeningDecisions, screeningToolName } from './screening.mjs';

const entrySchema = {
  type: 'object',
  properties: {
    conversation_id: { type: 'string', description: 'Candidate conversation_id from candidates.json.' },
    reason: { type: 'string', description: 'Short reason for selecting or skipping this conversation.' },
  },
  required: ['conversation_id', 'reason'],
  additionalProperties: false,
};
const selectionSchema = {
  type: 'object',
  properties: {
    selected_conversations: { type: 'array', items: entrySchema },
    skipped_conversations: { type: 'array', items: entrySchema },
  },
  required: ['selected_conversations', 'skipped_conversations'],
  additionalProperties: false,
};

function parseSelection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid screening submission');
  if (Object.keys(value).length !== 2 || !Array.isArray(value.selected_conversations) ||
    !Array.isArray(value.skipped_conversations)) throw Error('Invalid screening submission');
  for (const list of [value.selected_conversations, value.skipped_conversations]) {
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== 'conversation_id' && key !== 'reason') ||
        typeof entry.conversation_id !== 'string' || !entry.conversation_id.trim() ||
        typeof entry.reason !== 'string' || !entry.reason.trim()) throw Error('Invalid screening selection entry');
    }
  }
  return value;
}

export function registerScreeningSubmission(ctx, agent, { candidates, available }) {
  let submitted, dispose;
  dispose = ctx.tools.register({
    name: screeningToolName,
    description: 'Submit the screening decision for this batch after reading the candidate conversations. Include selected_conversations and skipped_conversations; every entry needs a conversation_id and a non-empty reason. Candidate conversations you leave out remain pending. Call this tool once. Do not write the selection as a final JSON answer.',
    parameters: selectionSchema,
    output: {
      schema: selectionSchema,
      render() { return [{ type: 'text', text: 'Screening submission accepted.' }]; },
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted();
      if (!available() || exec.agent !== agent || exec.parent || submitted)
        throw Error('Screening submission is not available now');
      const selection = parseSelection(args);
      screeningDecisions(candidates, selection);
      if (!available() || submitted) throw Error('Screening turn is no longer active');
      submitted = { selection, callId: exec.callId };
      exec.concludeTurn();
      return selection;
    },
  }, { when: ({ agent: current }) => current === agent && available() && !submitted });
  return {
    result(events, turn) {
      if (!submitted) return undefined;
      const { selection, callId } = submitted;
      const calls = events.filter(e => e.type === 'tool/call' && e.data.turn === turn && e.data.name === screeningToolName);
      const call = calls.find(e => e.data.callId === callId);
      if (!call) throw Error('Screening submission call is missing from the turn');
      const outcome = events.find(e => e.type === 'tool/result' && e.data.turn === turn && e.data.message.toolCallId === callId);
      if (!outcome || outcome.data.message.isError || outcome.seq <= call.seq)
        throw Error('Screening submission did not produce a successful tool result');
      if (calls.some(e => e.seq > call.seq) || events.some(e => e.seq > outcome.seq &&
        ((e.type === 'tool/result' && e.data.turn === turn) || (e.type === 'step/start' && e.data.turn === turn))))
        throw Error('Screening submission must be the final action of the turn');
      const end = events.find(e => e.type === 'turn/end' && e.data.turn === turn);
      if (!end || end.seq <= outcome.seq || end.data.reason.kind !== 'completed')
        throw Error('Screening turn was not completed after submission');
      return selection;
    },
    dispose() { submitted = undefined; dispose?.(); },
  };
}
