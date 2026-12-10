import { createHash } from 'node:crypto';
import { readJsonlPage } from './jsonl.mjs';

// Preserve the original record and its native identifiers. A user-role
// envelope is only a candidate for human authorship, not proof of it.
export function parseClaudeRow(row) {
  let record;
  try { record = JSON.parse(row.raw); }
  catch (cause) { throw new Error('Invalid Claude JSONL record at byte ' + row.start, { cause }); }
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Invalid Claude JSONL object at byte ' + row.start);
  }
  const message = record.message;
  const content = message?.content;
  const blocks = Array.isArray(content) ? content : [];
  const toolResult = blocks.some(block => block?.type === 'tool_result');
  const compact = record.isCompactSummary === true ||
    (record.type === 'system' && /compact/i.test(record.subtype ?? ''));
  let origin = 'other-record';
  if (compact) origin = 'compaction';
  else if (record.isMeta === true) origin = 'metadata-context';
  else if (record.isSidechain === true) origin = 'sidechain';
  else if (record.type === 'user' && message?.role === 'user') {
    origin = toolResult ? 'user-envelope-with-tool-result' : 'user-candidate';
  } else if (record.type === 'assistant' && message?.role === 'assistant') {
    origin = 'assistant';
  }
  return {
    sessionId: record.sessionId ?? null,
    id: record.uuid ?? null,
    parentId: record.parentUuid ?? null,
    cwd: record.cwd ?? null,
    time: record.timestamp ?? null,
    origin,
    sidechain: record.isSidechain === true,
    range: { start: row.start, end: row.end },
    contentHash: createHash('sha256').update(row.raw, 'utf8').digest('hex'),
    record,
  };
}

// The caller owns the source identity and the frozen range. Do not silently
// skip malformed records or assign a durable session identity from a path.
export async function readClaudePage(file, options) {
  const page = await readJsonlPage(file, options);
  return { ...page, records: page.records.map(parseClaudeRow) };
}
