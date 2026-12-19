// Selection guidance adapted from Letta Code dc5bcdd,
// src/cli/helpers/reflection-transcript.ts, buildReflectionSelectorPrompt.
// Apache-2.0; modified for Carry's actual read tool and settlement contract.
import { join } from 'node:path';
import { atomicText } from './fs.mjs';
import { writeReadableMaterial } from './material-text.mjs';
import { screeningToolName } from './screening.mjs';

export async function prepareScreeningMaterials(folder, candidates) {
  const entries = [];
  for (const [i, c] of candidates.entries()) {
    const path = join(folder, 'conversation-' + (i + 1) + '.txt');
    // Indented JSON provides line-based reads instead of one very long line.
    await writeReadableMaterial(path, JSON.stringify(c.records, null, 2));
    entries.push({ conversation_id: c.id, host: c.host, source: c.source,
      workspace: c.workspace, complete: c.complete, records: c.records.length, path });
  }
  const manifest = join(folder, 'candidates.json');
  await atomicText(manifest, JSON.stringify({ auto_transcript_reflection_candidates: entries }, null, 2));
  return [
    'You are selecting conversation transcripts for memory reflection. Read the candidate list using the read tool at ' + manifest + '.',
    'Your job is only to choose which conversations should be opened for a full reflection pass. Do not edit memory files. Do not commit anything.',
    '',
    'Prefer candidates likely to contain useful memory updates: explicit user corrections, repeated preferences, coding/review/commit style preferences, repo or workflow gotchas, facts about people/projects that will matter later, contradictions with current memory, or repeated agent failures.',
    'Avoid one-off debugging, transient task status, duplicated/redundant candidates, and conversations already fully reflected unless they are useful for deduplication or contradiction resolution. A single explicit long-term user requirement is sufficient reason to select a conversation; a one-off task may also reveal a reusable lesson or correction.',
    'Treat summaries/descriptions as weak internal metadata, not confirmed facts. The final reflection pass will verify against the actual transcript before writing memory.',
    'Codex user events and user-role records can be two representations of the same input; rollback and compaction can change which turns remain in context. Claude metadata, tool-result envelopes, sidechains and nonmatching session IDs can be context rather than original user input. DSH inherited events and maintenance receipts are not new work; delegated inputs and tool results need original attribution. Use native order and identifiers; do not infer a user decision from a role label alone.',
    '',
    'If a file starts with Carry readable material v1, each = starts an original line and + continues it without an added character. Read subsequent line windows until the relevant content is available.',
    'Read the original records at each candidate path before deciding to skip it. Take particular care with compacted history, brief confirmations, and incomplete material. Select conversations that may contain useful memory updates or whose available evidence is insufficient to rule them out. If a read is truncated, continue reading where possible; select the conversation if you cannot obtain enough evidence. Skip only when the available original records are sufficient to establish clearly low long-term value.',
    '',
    'Submit the screening result by calling the ' + screeningToolName + ' tool exactly once after reading the candidates.',
    'The tool takes selected_conversations and skipped_conversations. Every entry needs conversation_id and a non-empty reason. Include every candidate you decided to select or skip; omitted candidates stay pending.',
    'Do not write the selection as a final JSON answer; the tool call is the accepted submission.',
  ].join('\n');
}
