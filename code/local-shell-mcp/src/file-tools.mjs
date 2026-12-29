import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as z from 'zod/v4';

const DEFAULT_READ_MAX_CHARS = 50_000;
const MAX_READ_LIMIT = 1_000_000;
const MAX_INPUT_IMAGE_BYTES = 100 * 1024 * 1024;
const MAX_TRANSMITTED_IMAGE_BYTES = 20 * 1024 * 1024;
const AUTO_COMPRESS_THRESHOLD_BYTES = 1 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2048;
const WEBP_QUALITY = 85;

let sharpPromise = null;
const fileQueues = new Map();

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

function toolError(message) {
  return textResult({ error: message }, true);
}

function defaultFileBase() {
  return path.resolve(process.env.LOCAL_SHELL_MCP_CWD || os.homedir());
}

function expandHomePath(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  if (value.startsWith('~')) throw new Error('Unsupported use of ~ in path');
  return value;
}

function resolveFilePath(input) {
  if (typeof input !== 'string' || input.trim().length === 0) throw new Error('path must be a non-empty string');
  const expanded = expandHomePath(input);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(defaultFileBase(), expanded);
}

function positiveLimit(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  if (value > MAX_READ_LIMIT) throw new Error(`${name} must not exceed ${MAX_READ_LIMIT}`);
  return value;
}

function withFileQueue(filePath, action) {
  const previous = fileQueues.get(filePath) || Promise.resolve();
  const current = previous.then(action, action);
  const settled = current.catch(() => {});
  fileQueues.set(filePath, settled);
  return current.finally(() => {
    if (fileQueues.get(filePath) === settled) fileQueues.delete(filePath);
  });
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff
    ? { bom: '\uFEFF', text: text.slice(1) }
    : { bom: '', text };
}

function detectLineEnding(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, '\n');
}

function restoreLineEndings(text, lineEnding) {
  return lineEnding === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
}

function countOccurrences(text, search) {
  let count = 0;
  let first = -1;
  let cursor = 0;
  while (true) {
    const index = text.indexOf(search, cursor);
    if (index === -1) break;
    if (count === 0) first = index;
    count += 1;
    if (count > 1) return { count, first };
    cursor = index + 1;
  }
  return { count, first };
}

async function readTextFile(input) {
  const filePath = resolveFilePath(input.path);
  const metadata = await fsp.stat(filePath);
  if (!metadata.isFile()) throw new Error(`Not a file: ${filePath}`);
  const source = await fsp.readFile(filePath, 'utf8');
  const lines = source.split('\n');
  const totalLines = lines.length;
  const startLine = input.start_line === undefined ? 1 : input.start_line;
  if (!Number.isInteger(startLine) || startLine <= 0) throw new Error('start_line must be a positive integer');
  if (startLine > totalLines) throw new Error(`start_line ${startLine} exceeds total_lines ${totalLines}`);
  const lineCount = input.line_count === undefined
    ? totalLines - startLine + 1
    : input.line_count;
  if (!Number.isInteger(lineCount) || lineCount <= 0) throw new Error('line_count must be a positive integer');
  const maxChars = positiveLimit(input.max_chars, DEFAULT_READ_MAX_CHARS, 'max_chars');
  const endLine = Math.min(startLine + lineCount - 1, totalLines);
  const selected = lines.slice(startLine - 1, endLine).join('\n');
  const content = selected.slice(0, maxChars);
  const endedByCharacterLimit = content.length < selected.length;
  const actualEndLine = content.length === 0
    ? Math.min(startLine - 1, totalLines)
    : Math.min(startLine + (content.match(/\n/g)?.length ?? 0), endLine);
  return {
    path: filePath,
    content,
    start_line: startLine,
    end_line: actualEndLine,
    total_lines: totalLines,
    truncated: startLine > 1 || endLine < totalLines || endedByCharacterLimit,
  };
}

async function writeTextFile(input) {
  const filePath = resolveFilePath(input.path);
  if (typeof input.content !== 'string') throw new Error('content must be a string');
  return withFileQueue(filePath, async () => {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await fsp.writeFile(filePath, input.content, 'utf8');
    return { path: filePath, bytes: Buffer.byteLength(input.content, 'utf8') };
  });
}

async function editTextFile(input) {
  const filePath = resolveFilePath(input.path);
  if (typeof input.old_string !== 'string') throw new Error('old_string must be a string');
  if (typeof input.new_string !== 'string') throw new Error('new_string must be a string');
  if (input.old_string.length === 0) throw new Error('old_string must not be empty');
  return withFileQueue(filePath, async () => {
    const metadata = await fsp.stat(filePath);
    if (!metadata.isFile()) throw new Error(`Not a file: ${filePath}`);
    const raw = await fsp.readFile(filePath, 'utf8');
    const { bom, text } = stripBom(raw);
    const lineEnding = detectLineEnding(text);
    const content = normalizeLineEndings(text);
    const oldText = normalizeLineEndings(input.old_string);
    const newText = normalizeLineEndings(input.new_string);
    const { count, first } = countOccurrences(content, oldText);
    if (count === 0) throw new Error('old_string was not found in the file');
    if (count > 1) throw new Error('old_string matched more than once; include more context to make it unique');
    const updated = `${content.slice(0, first)}${newText}${content.slice(first + oldText.length)}`;
    await fsp.writeFile(filePath, `${bom}${restoreLineEndings(updated, lineEnding)}`, 'utf8');
    return { path: filePath, matches: 1 };
  });
}

function detectImageMimeType(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) {
    return 'image/gif';
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return undefined;
}

function roundMs(value) {
  return Math.round(value * 100) / 100;
}

async function loadSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((module) => module.default ?? module)
      .catch((error) => {
        sharpPromise = null;
        throw new Error(`read_image requires the 'sharp' package in node_modules: ${error.message}`);
      });
  }
  return sharpPromise;
}

async function readImageFile(input) {
  const startedAt = performance.now();
  const resolveStartedAt = performance.now();
  const filePath = resolveFilePath(input.path);
  const metadata = await fsp.stat(filePath);
  if (!metadata.isFile()) throw new Error('read_image: path must reference a file');
  if (metadata.size > MAX_INPUT_IMAGE_BYTES) {
    throw new Error(`read_image: input exceeds the 100 MiB safety limit (${metadata.size} bytes)`);
  }
  const resolveMs = performance.now() - resolveStartedAt;

  const readStartedAt = performance.now();
  const originalBytes = await fsp.readFile(filePath);
  const readMs = performance.now() - readStartedAt;
  const originalMimeType = detectImageMimeType(originalBytes);
  if (!originalMimeType) {
    throw new Error('read_image: unsupported or unrecognized image format; expected PNG, JPEG, GIF, or WebP');
  }

  const sharp = await loadSharp();
  const inspectStartedAt = performance.now();
  let imageMetadata;
  try {
    imageMetadata = await sharp(originalBytes, { pages: 1 }).metadata();
  } catch (error) {
    throw new Error(`read_image: failed to decode image: ${error instanceof Error ? error.message : String(error)}`);
  }
  const inspectMs = performance.now() - inspectStartedAt;
  const originalWidth = imageMetadata.width;
  const originalHeight = imageMetadata.height;
  const requiresResize = (originalWidth ?? 0) > MAX_IMAGE_DIMENSION || (originalHeight ?? 0) > MAX_IMAGE_DIMENSION;
  const shouldCompress = requiresResize || originalBytes.length > AUTO_COMPRESS_THRESHOLD_BYTES;
  let outputBytes = originalBytes;
  let outputMimeType = originalMimeType;
  let width = originalWidth;
  let height = originalHeight;
  let compressed = false;
  let transformMs = 0;
  if (shouldCompress) {
    const transformStartedAt = performance.now();
    let pipeline = sharp(originalBytes, { pages: 1 }).rotate();
    if (requiresResize) {
      pipeline = pipeline.resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const transformed = await pipeline.webp({ quality: WEBP_QUALITY, effort: 2 }).toBuffer({ resolveWithObject: true });
    transformMs = performance.now() - transformStartedAt;
    if (requiresResize || transformed.data.length < originalBytes.length) {
      outputBytes = transformed.data;
      outputMimeType = 'image/webp';
      width = transformed.info.width;
      height = transformed.info.height;
      compressed = true;
    }
  }
  if (outputBytes.length > MAX_TRANSMITTED_IMAGE_BYTES) {
    throw new Error(`read_image: optimized image still exceeds the 20 MiB transmission limit (${outputBytes.length} bytes)`);
  }
  const base64StartedAt = performance.now();
  const data = outputBytes.toString('base64');
  const base64Ms = performance.now() - base64StartedAt;
  return {
    path: filePath,
    data,
    mimeType: outputMimeType,
    bytes: outputBytes.length,
    originalBytes: originalBytes.length,
    originalWidth,
    originalHeight,
    width,
    height,
    compressed,
    metrics: {
      resolveMs: roundMs(resolveMs),
      readMs: roundMs(readMs),
      inspectMs: roundMs(inspectMs),
      transformMs: roundMs(transformMs),
      base64Ms: roundMs(base64Ms),
      totalMs: roundMs(performance.now() - startedAt),
    },
  };
}

function registerFileTools(server) {
  server.registerTool(
    'read',
    {
      title: 'Read file',
      description:
        'Read a UTF-8 text file. Paths may be absolute or relative to the default working directory. Use start_line (1-based), line_count, and max_chars to page or limit the returned text. Returns JSON with path, content, line range, total lines, and truncation state.',
      inputSchema: {
        path: z.string().describe('Path to the text file.'),
        start_line: z.number().int().positive().optional().describe('1-based first line to return.'),
        line_count: z.number().int().positive().max(MAX_READ_LIMIT).optional().describe('Maximum number of lines to return.'),
        max_chars: z.number().int().positive().max(MAX_READ_LIMIT).optional().describe(`Maximum number of characters to return (default ${DEFAULT_READ_MAX_CHARS}).`),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return textResult(await readTextFile(args));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  server.registerTool(
    'write',
    {
      title: 'Write file',
      description:
        'Create or overwrite a UTF-8 text file. Parent directories are created automatically. Paths may be absolute or relative to the default working directory.',
      inputSchema: {
        path: z.string().describe('Path to the file to create or overwrite.'),
        content: z.string().describe('Full UTF-8 content to write.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return textResult(await writeTextFile(args));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  server.registerTool(
    'edit',
    {
      title: 'Edit file',
      description:
        'Replace exactly one occurrence of old_string with new_string in a UTF-8 text file. old_string must occur exactly once. Preserves the original BOM and line-ending style. Paths may be absolute or relative to the default working directory.',
      inputSchema: {
        path: z.string().describe('Path to the text file to edit.'),
        old_string: z.string().describe('Exact text to find; it must occur exactly once in the file.'),
        new_string: z.string().describe('Replacement text.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return textResult(await editTextFile(args));
      } catch (error) {
        return toolError(error.message);
      }
    },
  );

  server.registerTool(
    'read_image',
    {
      title: 'Read image',
      description:
        'Read a PNG, JPEG, GIF, or WebP image. Large or high-resolution images are resized and compressed to WebP before transmission. Returns the image and JSON metadata. Paths may be absolute or relative to the default working directory.',
      inputSchema: {
        path: z.string().describe('Path to the image file.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const image = await readImageFile(args);
        const { data, ...metadata } = image;
        return {
          content: [
            { type: 'image', data, mimeType: image.mimeType },
            { type: 'text', text: JSON.stringify(metadata) },
          ],
        };
      } catch (error) {
        return toolError(error.message);
      }
    },
  );
}

export { registerFileTools };
