import { client, ndJsonStream } from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runMemoryRounds } from '../../dsh-plugin-carry/src/memory-rounds.mts';
import { atomicJson, optionalJson, optionalText, digest } from './fs.mjs';
import { spawnDsh } from './launcher.mjs';

function bounded(promise, ms, label, signal) {
  let timer, listener;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' timed out')), ms);
    if (signal) {
      listener = () => reject(signal.reason ?? new Error('Cancelled'));
      if (signal.aborted) listener();
      else signal.addEventListener('abort', listener, { once: true });
    }
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
    if (listener) signal.removeEventListener('abort', listener);
  });
}
async function waitReceipt(path, predicate, timeout, signal) {
  const limit = Date.now() + timeout;
  while (Date.now() < limit) {
    signal?.throwIfAborted();
    const record = await optionalJson(path);
    if (record && predicate(record)) return record;
    await sleep(40, undefined, { signal });
  }
  throw new Error('Native DSH maintenance receipt timed out');
}
function modelChoices(values) {
  if (!Array.isArray(values)) return [];
  return values.flatMap(v => typeof v?.value === 'string' ? [v] : modelChoices(v?.options));
}
function sameRoute(value, provider, model) {
  try { const a = JSON.parse(value); return Array.isArray(a) && a.length === 2 && a[0] === provider && a[1] === model; }
  catch { return value === provider + '/' + model; }
}
async function terminate(child, exit, exited) {
  if (exited()) return;
  try { child.stdin.end(); } catch {}
  try { await bounded(exit, 5000, 'DSH shutdown'); return; } catch {}
  if (process.platform === 'win32') {
    const { spawn } = await import('node:child_process');
    const kill = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    await new Promise(resolve => { kill.once('exit', resolve); kill.once('error', resolve); });
  } else child.kill('SIGKILL');
  await bounded(exit, 5000, 'DSH forced shutdown');
}

export function createDshRunner(config, { log = () => {}, fixturePatch = [] } = {}) {
  return async function run({ scope, directory, folder, materialsPath, record, signal }) {
    const home = join(directory, 'dsh-home');
    const cwd = record.workspace ?? join(directory, 'empty-workspace');
    await mkdir(home, { recursive: true });
    if (!record.workspace) await mkdir(cwd, { recursive: true });
    const control = join(directory, 'control.json'), receipt = join(directory, 'receipt.json');
    const diagnostics = join(directory, 'diagnostics.jsonl');
    const runId = randomUUID();
    const plugin = join(directory, 'maintenance.mjs'), patch = join(directory, 'patch.json');
    const parameters = { runId, requestId: record.id, scope, folder, cwd, control, receipt, diagnostics, permission: config.permission };
    await writeFile(plugin, 'import { applyMaintenance, inject } from ' + JSON.stringify(new URL('./dsh-plugin.mjs', import.meta.url).href) +
      ';\nexport { inject };\nexport function apply(ctx) { return applyMaintenance(ctx, ' + JSON.stringify(parameters) + '); }\n', 'utf8');
    const patches = [...config.patches, ...fixturePatch];
    if (config.permission === 'auto') patches.push({ insert: [{ id: 'auto-review', name: '@deepseek-ai/dsh-experimental-auto-review' }] });
    patches.push({ insert: [{ id: 'carry-memory-execution', name: plugin }] });
    await atomicJson(patch, patches);
    const child = spawnDsh(config.command, ['--profile', 'acp', '--patch', patch], {
      cwd, env: { ...config.env, DSH_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let ended = false, currentSession, chunks = [], phase = 0, lastUpdate = 'none', stderr = '';
    const exit = new Promise((resolve, reject) => {
      child.once('error', error => { ended = true; reject(error); });
      child.once('exit', (code, signal) => { ended = true; resolve({ code, signal }); });
    });
    exit.catch(() => {});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { stderr = (stderr + text).slice(-3000); });
    let diagnosticOffset = 0, diagnosticBusy = false, pendingCalls = new Map();
    async function drainDiagnostics() {
      if (diagnosticBusy) return;
      diagnosticBusy = true;
      try {
        const content = await optionalText(diagnostics);
        if (!content) return;
        const lines = content.slice(diagnosticOffset).split('\n');
        lines.pop(); // A concurrently appended final line may be incomplete.
        for (const line of lines) {
          diagnosticOffset += line.length + 1;
          const event = JSON.parse(line);
          if (event.event === 'llm-start') pendingCalls.set(event.call, event.purpose);
          if (event.event === 'llm-end') pendingCalls.delete(event.call);
          log('DSH diagnostic ' + JSON.stringify(event));
        }
      } catch { /* Diagnostic failure must not change maintenance outcome. */ }
      finally { diagnosticBusy = false; }
    }
    const diagnosticTimer = setInterval(() => { void drainDiagnostics(); }, 500);
    diagnosticTimer.unref();
    const app = client({ name: 'carry-memory-service', version: '0.1.0' })
      .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }))
      .onNotification('session/update', ({ params: notification }) => {
        if (notification.sessionId !== currentSession) return;
        const update = notification.update;
        lastUpdate = update.sessionUpdate;
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') chunks.push(update.content.text);
      });
    try {
      const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
      const result = await app.connectWith(stream, async cx => {
        const request = (method, params, ms = 15000) => bounded(cx.request(method, params), ms, method, signal);
        const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
        if (init.protocolVersion !== 1 || init.agentCapabilities?.sessionCapabilities?.close === undefined) throw new Error('Required ACP v1 session capabilities unavailable');
        const session = await request('session/new', { cwd, mcpServers: [] });
        currentSession = session.sessionId;
        const modelOption = session.configOptions?.find(o => o.id === 'model' || o.category === 'model');
        const choice = modelChoices(modelOption?.options).find(o => sameRoute(o.value, config.provider, config.model));
        if (!choice) throw new Error('Configured DSH provider/model is not advertised by ACP');
        const changed = await request('session/set_config_option', { sessionId: currentSession, configId: modelOption.id, value: choice.value });
        if (changed.configOptions?.find(o => o.id === modelOption.id)?.currentValue !== choice.value) throw new Error('DSH model selection was not confirmed');
        const ready = await waitReceipt(receipt, r => r.runId === runId && r.phase === 0, 10000, signal);
        if (ready.error || ready.sessionId !== currentSession || ready.permission !== config.permission) throw new Error(ready.error ?? 'Native maintenance plugin not ready');
        log('DSH model selected: ' + config.provider + '/' + config.model + ', permission=' + config.permission);
        const evidenceGuidance = '本批提交的全部可用交流正文在上述材料文件内；没有另行提供原宿主会话事件。不要猜测其文件路径。若现有材料不足，说明影响。';
        async function sendTurn(step, text, attempt, timeoutMs) {
          phase = step; lastUpdate = 'none'; chunks = [];
          const nonce = randomUUID();
          await atomicJson(control, { runId, requestId: record.id, sessionId: currentSession, phase, attempt, nonce, textHash: digest(text) });
          log('M' + phase + (attempt ? ' completion continuation started' : ' started'));
          const stop = await request('session/prompt', { sessionId: currentSession, prompt: [{ type: 'text', text }] }, timeoutMs);
          if (stop.stopReason !== 'end_turn') throw new Error('M' + phase + ' stopped: ' + stop.stopReason);
          const r = await waitReceipt(receipt, item => item.runId === runId && item.phase === phase && item.nonce === nonce, 10000, signal);
          if (r.error) throw new Error(r.error);
          if (r.attempt !== attempt || r.sessionId !== currentSession || r.requestId !== record.id || r.reason?.kind !== 'completed' ||
            !Array.isArray(r.events) || !r.events.some(e => e.type === 'turn/end' && e.data.turn === r.turn)) throw new Error('Unverified native M' + phase + ' receipt');
          return { text: chunks.join(''), events: r.events, submission: r.submission, missingSubmission: r.missingSubmission };
        }
        const outcome = await runMemoryRounds({ scope, folder, materialsPath, evidenceGuidance, async send(step, text) {
          if (step === 3) {
            const reviewPath = join(folder, 'review-materials.txt');
            const review = await optionalJson(reviewPath);
            if (!review || !Array.isArray(review.changed)) throw new Error('Missing actual review manifest');
            const entries = review.changed.map(file => ({
              before: file.before ? join(review.beforeDir, file.path) : null,
              after: file.after ? join(scope.root, file.path) : null,
            }));
            text += '\n\n本轮核查所需的实际文件路径如下。null 表示该版本不存在，无需读取；没有变更时列表为空。\n' + JSON.stringify(entries, null, 2);
          }
          const result = await sendTurn(step, text, 0, config.timeoutMs);
          if (step === 3 && result.missingSubmission) {
            log('M3 ended without a finish call; one completion continuation');
            const repaired = await sendTurn(3, '上一轮已正常结束，但程序未收到 carry_memory_finish 调用。继续本轮检视；根据已核对的实际记忆和仍有影响的未完成事项，必要时修正后单独调用 carry_memory_finish 提交真实状态及报告。', 1, config.timeoutMs);
            if (repaired.missingSubmission) throw new Error('No native maintenance submission after one continuation');
            log('M3 settled');
            return repaired;
          }
          log('M' + step + ' settled');
          return result;
        }});
        await request('session/close', { sessionId: currentSession });
        return { session: currentSession, report: outcome.report };
      });
      try { child.stdin.end(); } catch {}
      const endedResult = await bounded(exit, 10000, 'DSH process exit');
      if (endedResult.code !== 0) throw new Error('DSH process exited without success: ' + endedResult.code);
      return result;
    } catch (error) {
      await drainDiagnostics();
      if (pendingCalls.size) log('DSH pending model calls: ' + JSON.stringify([...pendingCalls.values()]));
      // Do not include arbitrary provider response bodies or credentials in receipts.
      throw new Error('DSH ACP M' + phase + ' (last update: ' + lastUpdate + '): ' + String(error?.message ?? error).replace(/(?:sk-|Bearer )[A-Za-z0-9_.-]+/g, '[redacted]').slice(0, 500));
    } finally {
      clearInterval(diagnosticTimer);
      await terminate(child, exit, () => ended);
      await drainDiagnostics();
    }
  };
}
