import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';

/*
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Adapted from DeepSeek Harness scanZstdFrames, b150a551b8,
// packages/session/session-persistence-jsonl/src/zstd.ts (MIT).
// Read frame headers at their file positions rather than loading the entire file.
// Frame structure follows RFC 8878. Payload/checksum validation is the decoder's job.
const ZSTD_MAGIC = 0xFD2FB528;

export async function scanZstdFrame(file, { start = 0, end }) {
  if (![start, end].every(Number.isSafeInteger) || start < 0 || end < start) {
    throw new RangeError('Invalid Zstandard range');
  }
  if ((await file.stat()).size < end) throw new Error('Zstandard source shrank');
  if (start === end) return { status: 'end', next: start };
  let offset = start;
  async function take(length) {
    if (end - offset < length) return null;
    const b = Buffer.alloc(length);
    let count = 0;
    while (count < length) {
      const { bytesRead } = await file.read(b, count, length - count, offset + count);
      if (!bytesRead) throw new Error('Zstandard source shrank during scan');
      count += bytesRead;
    }
    offset += length;
    return b;
  }
  const torn = { status: 'incomplete-frame', next: start };
  const magicBytes = await take(4);
  if (!magicBytes) return torn;
  const magic = magicBytes.readUInt32LE();
  if (magic >= 0x184D2A50 && magic <= 0x184D2A5F) {
    const size = await take(4);
    if (!size || end - offset < size.readUInt32LE()) return torn;
    return { status: 'skippable', start, next: offset + size.readUInt32LE() };
  }
  if (magic !== ZSTD_MAGIC) throw new Error('Invalid Zstandard frame magic at ' + start);
  const descriptorBytes = await take(1);
  if (!descriptorBytes) return torn;
  const descriptor = descriptorBytes[0];
  if ((descriptor & 0x08) !== 0) throw new Error('Reserved Zstandard frame-header bit');
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 0x20) !== 0;
  const checksum = (descriptor & 0x04) !== 0;
  const dictionaryFlag = descriptor & 0x03;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeBytes = contentSizeFlag === 0
    ? (singleSegment ? 1 : 0)
    : 1 << contentSizeFlag;
  const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  if (end - offset < remainingHeaderBytes) return torn;
  offset += remainingHeaderBytes;
  for (;;) {
    const header = await take(3);
    if (!header) return torn;
    const blockHeader = header.readUIntLE(0, 3);
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = (blockHeader >>> 1) & 0x03;
    const blockSize = blockHeader >>> 3;
    if (blockType === 0x03) throw new Error('Reserved Zstandard block type at ' + (offset - 3));
    const payloadBytes = blockType === 0x01 ? 1 : blockSize;
    if (end - offset < payloadBytes) return torn;
    offset += payloadBytes;
    if (lastBlock) break;
  }
  if (checksum) {
    if (end - offset < 4) return torn;
    offset += 4;
  }
  return { status: 'frame', start, next: offset };
}

// Decode exactly one structurally complete frame and keep only the requested
// decoded window. Drain through the end so decoder errors (including checksum
// failures) cannot turn a partial result into a successful page.
async function decodeWindow(file, frame, decodedOffset, output) {
  let decoded = 0, kept = 0;
  async function* input() {
    let position = frame.start;
    while (position < frame.next) {
      const bytes = Buffer.alloc(Math.min(64 * 1024, frame.next - position));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, position);
      if (!bytesRead) throw new Error('Zstandard source shrank during decode');
      position += bytesRead;
      yield bytes.subarray(0, bytesRead);
    }
  }
  const decoder = createZstdDecompress();
  await pipeline(Readable.from(input(), { objectMode: false }), decoder,
    new Writable({
      write(chunk, encoding, callback) {
        const from = Math.max(0, decodedOffset - decoded);
        const length = Math.max(0, Math.min(chunk.length - from, output.length - kept));
        if (length) {
          chunk.copy(output, kept, from, from + length);
          kept += length;
        }
        decoded += chunk.length;
        callback();
      },
    }));
  if (decoder.bytesWritten !== frame.next - frame.start) {
    throw new Error('Zstandard decoder did not consume the entire frame');
  }
  if (decodedOffset > decoded) throw new Error('Zstandard decoded position exceeds frame');
  return { kept, decoded };
}

// The cursor locates a compressed frame and a logical byte inside it. Frames
// can contain partial JSONL records. Return bytes, not independently decoded
// strings, so the caller can assemble records across page/frame boundaries.
// For a single large frame, resumption replays that frame without retaining
// its full plaintext. The actual replayed byte count is reported separately.
export async function readZstdPage(file, {
  start = 0, decodedOffset = 0, end, maxBytes,
}) {
  if (![start, decodedOffset, end, maxBytes].every(Number.isSafeInteger) ||
      start < 0 || decodedOffset < 0 || end < start || maxBytes < 1) {
    throw new RangeError('Invalid Zstandard page');
  }
  const output = Buffer.alloc(maxBytes);
  let used = 0, decodedBytes = 0, compressedBytes = 0;
  const result = status => ({
    data: output.subarray(0, used), next: { start, decodedOffset },
    status, decodedBytes, compressedBytes,
  });
  while (used < output.length) {
    const frame = await scanZstdFrame(file, { start, end });
    if (frame.status === 'end' || frame.status === 'incomplete-frame') {
      if (decodedOffset && frame.status === 'end') throw new Error('Zstandard position past end');
      return result(frame.status === 'end' ? 'complete' : frame.status);
    }
    if (frame.status === 'skippable') {
      if (decodedOffset) throw new Error('Zstandard position inside skippable frame');
      start = frame.next;
      continue;
    }
    const { kept, decoded } = await decodeWindow(file, frame, decodedOffset, output.subarray(used));
    used += kept;
    decodedBytes += decoded;
    compressedBytes += frame.next - frame.start;
    decodedOffset += kept;
    if (decodedOffset < decoded) return result('more');
    start = frame.next;
    decodedOffset = 0;
  }
  return result(start === end ? 'complete' : 'more');
}
