// Selection output is untrusted. Omitted IDs are still pending, and a partial
// conversation must not be permanently discarded on the basis of a selection.
export const screeningToolName = 'carry_memory_screen';

export function screeningDecisions(candidates, result) {
  const value = result;
  if (!value || !Array.isArray(value.selected_conversations) || !Array.isArray(value.skipped_conversations)) {
    throw Error('Invalid screening response');
  }
  const known = new Map(candidates.map(c => [c.id,c]));
  const decisions = new Map();
  for (const [decision, entries] of [['select',value.selected_conversations],['skip',value.skipped_conversations]]) {
    for (const entry of entries) {
      const id=entry?.conversation_id;
      if (!known.has(id) || decisions.has(id) || typeof entry.reason !== 'string' || !entry.reason.trim()) {
        throw Error('Invalid or duplicate screening ID/reason');
      }
      decisions.set(id, { action: decision === 'skip' && !known.get(id).complete ? 'select' : decision, reason: entry.reason });
    }
  }
  return decisions;
}
