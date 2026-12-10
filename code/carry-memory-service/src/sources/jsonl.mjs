// Read only a bounded page of a frozen JSONL byte range.
// The caller owns the file handle, source identity and durable position.
export async function readJsonlPage(file, { start = 0, end, maxBytes }) {
  if (![start, end, maxBytes].every(Number.isSafeInteger) ||
      start < 0 || end < start || maxBytes < 1) throw new RangeError('Invalid JSONL range');
  if ((await file.stat()).size < end) throw new Error('JSONL source shrank');
  if (start > 0) {
    const before = Buffer.alloc(1);
    if ((await file.read(before, 0, 1, start - 1)).bytesRead !== 1 || before[0] !== 10) {
      throw new Error('JSONL position is not a record boundary');
    }
  }
  const buffer = Buffer.alloc(Math.min(maxBytes, end - start));
  let count = 0;
  while (count < buffer.length) {
    const { bytesRead } = await file.read(buffer, count, buffer.length - count, start + count);
    if (!bytesRead) throw new Error('JSONL source shrank during read');
    count += bytesRead;
  }
  const records = [];
  let offset = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let newline; (newline = buffer.indexOf(10, offset)) !== -1;) {
    records.push({
      start: start + offset, end: start + newline + 1,
      raw: decoder.decode(buffer.subarray(offset, newline)).replace(/\r$/, ''),
    });
    offset = newline + 1;
  }
  const next = start + offset;
  const status = next === end ? 'complete'
    : start + count === end ? 'incomplete-tail'
    : next === start ? 'record-exceeds-page' : 'more';
  return { records, next, status, bytesRead: count };
}

// Read a bounded fragment of one oversized record, without decoding partial UTF-8.
// A caller must retain the record's start and reassemble/interpret its fragments
// before declaring the record complete. A fragment position is not a settled range.
export async function readJsonlFragment(file, { start, end, maxBytes }) {
  if (![start, end, maxBytes].every(Number.isSafeInteger) ||
      start < 0 || end < start || maxBytes < 1) throw new RangeError('Invalid JSONL fragment range');
  if ((await file.stat()).size < end) throw new Error('JSONL source shrank');
  const bytes = Buffer.alloc(Math.min(end - start, maxBytes));
  let count = 0;
  while (count < bytes.length) {
    const { bytesRead } = await file.read(bytes, count, bytes.length - count, start + count);
    if (!bytesRead) throw new Error('JSONL source shrank during read');
    count += bytesRead;
  }
  const newline = bytes.indexOf(10);
  const length = newline < 0 ? count : newline + 1;
  const next = start + length;
  return {
    data: bytes.subarray(0, length), next,
    status: newline >= 0 ? 'record-end' : next === end ? 'incomplete-tail' : 'more',
    bytesRead: count,
  };
}
