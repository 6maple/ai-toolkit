#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "poll-ms": { type: "string", default: "1000" },
    "debounce-ms": { type: "string", default: "600" },
    "stale-sec": { type: "string", default: "90" },
  },
});
if (positionals.length !== 1) throw Error("Usage: node watch-record.mjs <work-dir>");
const [dir] = positionals;
const poll = Number(values["poll-ms"]);
const settle = Number(values["debounce-ms"]);
const timeout = Number(values["stale-sec"]) * 1000;
if (![poll, settle, timeout].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 2147483647))
  throw Error("Invalid interval");

function read(name) {
  try { return readFileSync(join(dir, name), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const names = ["cognition.md", "overall.md"];
const state = "monitor-state.json";
const transientCodes = new Set(["EBUSY", "EACCES", "EPERM"]);
function snapshot() {
  const files = {};
  for (const name of names) {
    const lines = (read(name) ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
    // Preserve the first physical line. An example in the body is not a status.
    files[name] = lines.map(line => line.trimEnd())
      .filter((line, i) => i === 0 || line).join("\n");
  }
  return files;
}

// Report the changed span between the common prefix and suffix.
function excerpt(before, after) {
  const a = before.split("\n"), b = after.split("\n");
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const old = a.slice(start, endA).join("\n"), current = b.slice(start, endB).join("\n");
  return {
    before: old.slice(0, 350), after: current.slice(0, 1100),
    truncated: old.length > 350 || current.length > 1100,
  };
}

async function withRetry(fn, deadline) {
  for (let attempt = 0; ; attempt++) {
    try { return fn(); }
    catch (error) {
      if (transientCodes.has(error?.code) && attempt < 3) {
        await wait(Math.min(poll, settle, Math.max(1, deadline - performance.now())));
        continue;
      }
      throw error;
    }
  }
}

async function next() {
  const deadline = performance.now() + timeout;
  if (await withRetry(() => read("monitor.done"), deadline) !== null) return { event: "done" };
  const saved = await withRetry(() => read(state), deadline);
  const previous = saved === null ? { "cognition.md": "", "overall.md": "" } : JSON.parse(saved);
  if (!names.every(name => typeof previous?.[name] === "string")) throw Error("Invalid monitor state");

  let pending, since;
  for (;;) {
    if (await withRetry(() => read("monitor.done"), deadline) !== null) return { event: "done" };
    const files = await withRetry(snapshot, deadline);
    const now = performance.now();
    const stageMatch = files["overall.md"].split("\n", 1)[0]
      .match(/^(?:#+\s*)?阶段状态\s*[:：]\s*(C[1-4])\s+(进行中|等待答复|完成)$/);
    const stage = stageMatch ? `${stageMatch[1]} ${stageMatch[2]}` : null;
    const changed = names.filter(name => files[name] !== previous[name]);
    if (changed.length) {
      if (!pending || names.some(name => files[name] !== pending[name])) {
        pending = files;
        since = now;
      }
      if (now - since >= settle || now >= deadline) {
        const diff = Object.fromEntries(changed.map(name => [name, excerpt(previous[name], files[name])]));
        const ready = stage?.endsWith(" 完成") && changed.includes("overall.md");
        await withRetry(() => writeFileSync(join(dir, state), JSON.stringify(files)), deadline);
        return { event: ready ? "stage_ready" : "changed", stage, diff };
      }
    } else {
      pending = undefined;
      if (now >= deadline) return { event: "stale", stage };
    }
    await wait(Math.min(poll, pending ? settle : poll, Math.max(1, deadline - now)));
  }
}

console.log(JSON.stringify(await next()));
