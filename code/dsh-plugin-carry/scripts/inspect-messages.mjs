#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const REPEATED_SECTIONS = [
  '## 面向用户的表达',
  '## 动态工作清单',
  '## 认知确认形成的委托',
  '## 待检视的整体计划',
  '## 计划检视形成的有效计划',
  '## 原认知成果',
  '## 认知检视及实际修订',
  '## 执行轮实际返回正文',
  '## 交付',
  '## 最终输出',
];

const UNRELATED_HOST_TOOLS = new Set([
  'create_goal', 'update_goal', 'get_goal',
  'plugin_manager', 'present', 'create_worktree',
  'send_message', 'list_agents', 'subagent', 'subagent_fork', 'wait_agent', 'workflow',
]);

const CARRY_TOOL_PREFIX = 'carry_';
const CORE_TOOLS = new Set([
  'read', 'read_image', 'edit', 'write', 'glob', 'grep', 'pwsh', 'bash',
  'web_search', 'web_fetch', 'skill', 'working_directory',
]);

function isUnrelatedHostTool(name) {
  return UNRELATED_HOST_TOOLS.has(name) || name.startsWith('schedule_');
}

function parseArgs(argv) {
  let file;
  let turn = 'all';
  let step = 'first';
  let dump;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--turn' && i + 1 < argv.length) {
      turn = argv[++i];
    } else if (arg === '--step' && i + 1 < argv.length) {
      step = argv[++i];
    } else if (arg === '--dump' && i + 1 < argv.length) {
      dump = argv[++i];
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/inspect-messages.mjs <session.jsonl|session.jsonl.zstd> [--turn N|all|last] [--step M|first|last] [--dump out.md|out.json]');
      process.exit(0);
    } else if (!arg.startsWith('-') && !file) {
      file = arg;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!file) {
    throw new Error('Missing required session file path (.jsonl or .jsonl.zstd)');
  }
  if (dump && turn === 'all') {
    turn = 'last';
  }
  return { file: resolve(file), turn, step, dump: dump ? resolve(dump) : undefined };
}

function readAllZstdFrames(buf) {
  const chunks = [];
  let offset = 0;
  while (offset < buf.length) {
    const res = zstdDecompressSync(buf.subarray(offset), { info: true });
    chunks.push(Buffer.from(res.buffer));
    if (!res.engine?.bytesWritten) {
      throw new Error(`zstd frame at offset ${offset} consumed 0 bytes`);
    }
    offset += res.engine.bytesWritten;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function loadEvents(filePath) {
  const raw = readFileSync(filePath);
  const text = filePath.endsWith('.zstd') ? readAllZstdFrames(raw) : raw.toString('utf8');
  const events = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    events.push(JSON.parse(line));
  }
  return events;
}

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter(b => b && b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n\n');
}

function extractSectionsFromMarkdown(text) {
  const sections = [];
  const lines = text.split(/\r?\n/u);
  let current = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (current) sections.push({ heading: current.heading, text: current.lines.join('\n') });
      current = { heading: line.trim(), lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) sections.push({ heading: current.heading, text: current.lines.join('\n') });
  return sections;
}

function classifyTool(name) {
  if (name.startsWith(CARRY_TOOL_PREFIX)) return 'carry';
  if (CORE_TOOLS.has(name)) return 'core';
  if (isUnrelatedHostTool(name)) return 'unrelated-host';
  return 'other-host';
}

function resolveTargetPosition(events, turnOpt, stepOpt) {
  const turns = [];
  const stepsByTurn = new Map();
  for (const ev of events) {
    if (ev.type === 'turn/start' && typeof ev.data?.turn === 'number') {
      if (!turns.includes(ev.data.turn)) turns.push(ev.data.turn);
    }
    if (ev.type === 'step/start' && typeof ev.data?.turn === 'number' && typeof ev.data?.step === 'number') {
      if (!turns.includes(ev.data.turn)) turns.push(ev.data.turn);
      const list = stepsByTurn.get(ev.data.turn) ?? [];
      if (!list.includes(ev.data.step)) list.push(ev.data.step);
      stepsByTurn.set(ev.data.turn, list);
    }
  }
  if (!turns.length) throw new Error('No turns found in session log');

  let targetTurn;
  if (turnOpt === 'all' || turnOpt === 'last') {
    targetTurn = turns[turns.length - 1];
  } else {
    targetTurn = Number(turnOpt);
    if (!Number.isInteger(targetTurn) || !turns.includes(targetTurn)) {
      throw new Error(`Invalid --turn ${turnOpt}; available turns: ${turns.join(', ')}`);
    }
  }

  const availableSteps = stepsByTurn.get(targetTurn) ?? [1];
  let targetStep;
  if (stepOpt === 'first') targetStep = availableSteps[0];
  else if (stepOpt === 'last') targetStep = availableSteps[availableSteps.length - 1];
  else {
    targetStep = Number(stepOpt);
    if (!Number.isInteger(targetStep) || !availableSteps.includes(targetStep)) {
      throw new Error(`Invalid --step ${stepOpt} for turn ${targetTurn}; available steps: ${availableSteps.join(', ')}`);
    }
  }

  // Model input ends right before the assistant/message (or step/end) for (targetTurn, targetStep).
  let cutoffIndex = events.length;
  let inTargetTurn = false;
  let inTargetStep = false;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'turn/start' && ev.data?.turn === targetTurn) inTargetTurn = true;
    if (ev.type === 'step/start' && ev.data?.turn === targetTurn && ev.data?.step === targetStep) inTargetStep = true;
    if (inTargetTurn && inTargetStep) {
      if (
        (ev.type === 'assistant/message' && ev.data?.turn === targetTurn && ev.data?.step === targetStep) ||
        (ev.type === 'step/end' && ev.data?.turn === targetTurn && ev.data?.step === targetStep)
      ) {
        cutoffIndex = i;
        break;
      }
    }
  }
  return { turns, targetTurn, targetStep, cutoffIndex };
}

function reconstructSurface(events, cutoffIndex) {
  const prefix = events.slice(0, cutoffIndex);
  const systemEvents = [];
  let latestHeader = null;
  let latestContextMeta = null;
  let taskOrigin = null;
  let sessionMeta = null;
  const messages = [];

  for (const ev of prefix) {
    switch (ev.type) {
      case 'session':
        sessionMeta = ev;
        break;
      case 'plugin:carry/task-origin':
        taskOrigin = ev.data;
        break;
      case 'request/context':
        latestContextMeta = ev.data;
        break;
      case 'request/header':
        latestHeader = ev.data?.header ?? null;
        break;
      case 'system/message': {
        const text = textFromBlocks(ev.data?.message?.content);
        systemEvents.push({ seq: ev.seq, turn: ev.data?.turn, step: ev.data?.step, text });
        break;
      }
      case 'user/message': {
        const text = textFromBlocks(ev.data?.content);
        messages.push({
          role: 'user',
          seq: ev.seq,
          source: ev.data?.source ?? {},
          text,
        });
        break;
      }
      case 'developer/message': {
        const msg = ev.data?.message ?? ev.data;
        const blocks = msg?.content ?? [];
        const text = textFromBlocks(blocks) || JSON.stringify(blocks);
        messages.push({
          role: 'developer',
          seq: ev.seq,
          turn: ev.data?.turn,
          step: ev.data?.step,
          source: msg?.source ?? {},
          text,
        });
        break;
      }
      case 'assistant/message': {
        const content = ev.data?.message?.content ?? [];
        const reasoning = content
          .filter(b => b?.type === 'reasoning' && typeof b.text === 'string')
          .map(b => b.text)
          .join('\n');
        const text = content
          .filter(b => b?.type === 'text' && typeof b.text === 'string')
          .map(b => b.text)
          .join('\n\n');
        const toolCalls = content
          .filter(b => b?.type === 'tool-call')
          .map(b => ({ id: b.callId ?? b.id, name: b.name, arguments: b.arguments }));
        messages.push({
          role: 'assistant',
          seq: ev.seq,
          turn: ev.data?.turn,
          step: ev.data?.step,
          reasoning,
          text,
          toolCalls,
          usage: ev.data?.usage,
        });
        break;
      }
      case 'tool/result': {
        const msg = ev.data?.message ?? {};
        const text = textFromBlocks(msg.content);
        messages.push({
          role: 'tool',
          seq: ev.seq,
          turn: ev.data?.turn,
          step: ev.data?.step,
          toolCallId: msg.toolCallId ?? msg.source?.callId,
          text,
          isError: Boolean(ev.data?.meta?.isError),
        });
        break;
      }
    }
  }

  const effectiveSystem = systemEvents.length ? systemEvents[systemEvents.length - 1].text : '';
  const tools = latestHeader?.tools ?? [];
  return {
    sessionMeta,
    taskOrigin,
    latestContextMeta,
    systemEvents,
    effectiveSystem,
    tools,
    latestHeader,
    messages,
  };
}

function summarizeTurns(events) {
  const byTurn = new Map();
  const ensure = t => {
    if (!byTurn.has(t)) {
      byTurn.set(t, {
        turn: t,
        carryStep: undefined,
        label: '',
        carryStepChars: 0,
        steps: 0,
        toolCalls: 0,
        toolResultChars: 0,
        assistantTextChars: 0,
        reasoningChars: 0,
        lastUsage: undefined,
        outputTokensSum: 0,
      });
    }
    return byTurn.get(t);
  };

  let activeTurn = 0;
  for (const ev of events) {
    if (ev.type === 'turn/start' && typeof ev.data?.turn === 'number') {
      activeTurn = ev.data.turn;
      ensure(activeTurn);
    } else if (ev.type === 'user/message' && ev.data?.source?.kind === 'carry-step') {
      const t = activeTurn || 1;
      const row = ensure(t);
      const text = textFromBlocks(ev.data.content);
      row.carryStep = ev.data.source.step;
      row.carryStepChars += text.length;
      const firstMeaningful = text
        .split(/\r?\n/u)
        .map(l => l.trim())
        .find(l => l && l !== '<stage_materials>' && l !== '</stage_materials>') ?? '';
      row.label = firstMeaningful.slice(0, 36);
    } else if (ev.type === 'step/start' && typeof ev.data?.turn === 'number') {
      ensure(ev.data.turn).steps++;
    } else if (ev.type === 'tool/call' && typeof ev.data?.turn === 'number') {
      ensure(ev.data.turn).toolCalls++;
    } else if (ev.type === 'tool/result' && typeof ev.data?.turn === 'number') {
      ensure(ev.data.turn).toolResultChars += textFromBlocks(ev.data?.message?.content).length;
    } else if (ev.type === 'assistant/message' && typeof ev.data?.turn === 'number') {
      const row = ensure(ev.data.turn);
      const content = ev.data?.message?.content ?? [];
      for (const b of content) {
        if (b?.type === 'text' && typeof b.text === 'string') row.assistantTextChars += b.text.length;
        if (b?.type === 'reasoning' && typeof b.text === 'string') row.reasoningChars += b.text.length;
      }
      if (ev.data?.usage) {
        row.lastUsage = ev.data.usage;
        row.outputTokensSum += Number(ev.data.usage.outputTokens ?? 0);
      }
    }
  }
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}

function computeBudgetAndDiagnostics(events, surface) {
  const toolsJsonChars = JSON.stringify(surface.tools).length;
  const systemChars = surface.effectiveSystem.length;

  let agentInstructionsChars = 0;
  let runtimeHostChars = 0;
  let carryMemoryChars = 0;
  let skillCatalogChars = 0;
  let carryStepChars = 0;
  let otherUserChars = 0;
  let assistantPublicChars = 0;
  let assistantToolCallChars = 0;
  let toolResultChars = 0;
  let developerChars = 0;

  let runtimeSectionRootAgent = false;
  let latestSkillCatalog = '';

  // For snapshot user messages (`agent-instructions`, `runtime-context`, `skill-catalog`),
  // track both latest effective snapshot and total snapshots emitted in session.
  let latestAgentInst = null;
  let latestRuntimeCtx = null;
  let latestSkillMsg = null;

  for (const m of surface.messages) {
    if (m.role === 'user') {
      const kind = m.source?.kind;
      if (kind === 'agent-instructions') latestAgentInst = m;
      else if (kind === 'runtime-context') latestRuntimeCtx = m;
      else if (kind === 'skill-catalog') latestSkillMsg = m;
      else if (kind === 'carry-step') carryStepChars += m.text.length;
      else otherUserChars += m.text.length;
    } else if (m.role === 'assistant') {
      assistantPublicChars += m.text.length;
      if (m.toolCalls?.length) {
        assistantToolCallChars += JSON.stringify(m.toolCalls).length;
      }
    } else if (m.role === 'tool') {
      toolResultChars += m.text.length;
    } else if (m.role === 'developer') {
      developerChars += m.text.length;
    }
  }

  if (latestAgentInst) agentInstructionsChars = latestAgentInst.text.length;
  if (latestSkillMsg) {
    skillCatalogChars = latestSkillMsg.text.length;
    latestSkillCatalog = latestSkillMsg.text;
  }
  if (latestRuntimeCtx) {
    const sections = latestRuntimeCtx.source?.sections;
    if (Array.isArray(sections)) {
      for (const sec of sections) {
        const len = String(sec.text ?? '').length;
        if (sec.name === 'carry-memory') carryMemoryChars += len;
        else runtimeHostChars += len;
        if (sec.name === 'subagent:identity' && String(sec.text ?? '').includes('You are the root agent')) {
          runtimeSectionRootAgent = true;
        }
      }
    } else {
      runtimeHostChars = latestRuntimeCtx.text.length;
      if (latestRuntimeCtx.text.includes('You are the root agent')) runtimeSectionRootAgent = true;
    }
  }

  const budgetRows = [
    { layer: 'tools (JSON schemas)', chars: toolsJsonChars },
    { layer: 'system/message (effective)', chars: systemChars },
    { layer: 'carry-step user messages (cumul.)', chars: carryStepChars },
    { layer: 'tool/result messages (cumul.)', chars: toolResultChars },
    { layer: 'skill-catalog (effective)', chars: skillCatalogChars },
    { layer: 'agent-instructions (effective)', chars: agentInstructionsChars },
    { layer: 'runtime: carry-memory', chars: carryMemoryChars },
    { layer: 'runtime: host sections', chars: runtimeHostChars },
    { layer: 'assistant prior public text + calls', chars: assistantPublicChars + assistantToolCallChars },
    { layer: 'developer + other user', chars: developerChars + otherUserChars },
  ];
  const totalChars = budgetRows.reduce((acc, r) => acc + r.chars, 0);

  // Repeated section scan across all carry-step user messages up to cutoff
  const repeatCounts = new Map();
  for (const h of REPEATED_SECTIONS) repeatCounts.set(h, { count: 0, chars: 0 });

  for (const m of surface.messages) {
    if (m.role === 'user' && m.source?.kind === 'carry-step') {
      for (const sec of extractSectionsFromMarkdown(m.text)) {
        for (const targetHeading of REPEATED_SECTIONS) {
          if (sec.heading === targetHeading || sec.heading.startsWith(targetHeading + '（')) {
            const entry = repeatCounts.get(targetHeading);
            entry.count++;
            entry.chars += sec.text.length;
          }
        }
      }
    }
  }

  // Tool & conflict hygiene checks
  const toolNames = surface.tools.map(t => t.name);
  const unrelatedTools = toolNames.filter(isUnrelatedHostTool);
  const hasAskUserQuestion = toolNames.includes('ask_user_question');
  const systemMentionsAskUserConflict = surface.effectiveSystem.includes('原生 ask_user_question 不适用于当前委托子会话');
  const isCognition = surface.taskOrigin?.title === '理解和查证委托';
  const cognitionWriteTools = isCognition ? toolNames.filter(n => n === 'write' || n === 'edit') : [];

  const carryReportCalls = events
    .filter(ev => ev.type === 'tool/call' && ev.data?.name === 'skill' && String(ev.data?.arguments ?? '').includes('carry-report'))
    .map(ev => ({ seq: ev.seq, turn: ev.data?.turn }));

  const carryStepMsgs = surface.messages.filter(m => m.role === 'user' && m.source?.kind === 'carry-step');
  const e4HasDeliverAndFinal = carryStepMsgs.some(m => m.text.includes('## 交付') && m.text.includes('## 最终输出'));

  const systemHasPresent = surface.effectiveSystem.includes('Use present to publish') || surface.effectiveSystem.includes('Prefer showing the primary results');

  return {
    totalChars,
    budgetRows: budgetRows.filter(r => r.chars > 0).sort((a, b) => b.chars - a.chars),
    repeatRows: [...repeatCounts.entries()]
      .map(([heading, v]) => ({ heading, ...v }))
      .filter(r => r.count > 0),
    hygiene: {
      systemPromptCount: surface.systemEvents.length,
      totalTools: toolNames.length,
      carryTools: toolNames.filter(n => classifyTool(n) === 'carry'),
      coreTools: toolNames.filter(n => classifyTool(n) === 'core'),
      unrelatedTools,
      otherHostTools: toolNames.filter(n => classifyTool(n) === 'other-host'),
      hasAskUserConflict: hasAskUserQuestion && systemMentionsAskUserConflict,
      cognitionWriteTools,
      runtimeSectionRootAgent,
      skillCount: (latestSkillCatalog.match(/^- `/gmu) ?? []).length,
      outputGuidanceLayers: {
        systemHasHostPresentRule: systemHasPresent,
        userFacingExpressionInjections: repeatCounts.get('## 面向用户的表达')?.count ?? 0,
        carryReportSkillLoaded: carryReportCalls,
        e4DualDeliveryAndFinalSection: e4HasDeliverAndFinal,
      },
    },
  };
}

function formatDumpMarkdown(meta, targetTurn, targetStep, surface, diag) {
  const out = [];
  out.push(`# Carry Wire-Level Prompt Reconstruction`);
  out.push('');
  out.push(`- **Session ID**: \`${surface.sessionMeta?.id ?? 'unknown'}\``);
  out.push(`- **Role / Title**: ${surface.taskOrigin?.title ?? 'unknown'}`);
  out.push(`- **CWD**: \`${surface.sessionMeta?.cwd ?? 'unknown'}\``);
  out.push(`- **Model**: \`${surface.latestContextMeta?.provider ?? '?'} / ${surface.latestContextMeta?.model ?? '?'}\` (contextWindow: ${surface.latestContextMeta?.contextWindow ?? '?'})`);
  out.push(`- **Target Position**: Turn **${targetTurn}**, Step **${targetStep}** (before model call; ${surface.messages.length} messages in wire history)`);
  out.push(`- **Estimated Input Surface Total**: **${diag.totalChars.toLocaleString()}** chars`);
  out.push('');

  out.push(`## 1. Layer Budget Breakdown`);
  out.push('');
  out.push('| Layer | Chars | Share |');
  out.push('|---|---:|---:|');
  for (const r of diag.budgetRows) {
    const pct = diag.totalChars ? ((r.chars / diag.totalChars) * 100).toFixed(1) + '%' : '0%';
    out.push(`| ${r.layer} | ${r.chars.toLocaleString()} | ${pct} |`);
  }
  out.push('');

  out.push(`## 2. Effective System Prompt (${surface.effectiveSystem.length.toLocaleString()} chars; ${surface.systemEvents.length} system/message event(s) up to cutoff)`);
  out.push('');
  out.push('```text');
  out.push(surface.effectiveSystem);
  out.push('```');
  out.push('');

  out.push(`## 3. Effective Tools (${surface.tools.length} tools; ${JSON.stringify(surface.tools).length.toLocaleString()} schema chars)`);
  out.push('');
  out.push(`- **Carry tools (${diag.hygiene.carryTools.length})**: ${diag.hygiene.carryTools.join(', ') || '(none)'}`);
  out.push(`- **Core workspace/web/skill tools (${diag.hygiene.coreTools.length})**: ${diag.hygiene.coreTools.join(', ') || '(none)'}`);
  out.push(`- **Unrelated host tools (${diag.hygiene.unrelatedTools.length})**: ${diag.hygiene.unrelatedTools.join(', ') || '(none)'}`);
  out.push(`- **Other host tools (${diag.hygiene.otherHostTools.length})**: ${diag.hygiene.otherHostTools.join(', ') || '(none)'}`);
  out.push('');
  out.push('<details><summary>Tool Names & Descriptions</summary>');
  out.push('');
  for (const t of surface.tools) {
    const schemaChars = JSON.stringify(t).length;
    const desc = String(t.description ?? '').replace(/\s+/gu, ' ').slice(0, 140);
    out.push(`- \`${t.name}\` (${schemaChars} chars): ${desc}`);
  }
  out.push('');
  out.push('</details>');
  out.push('');

  out.push(`## 4. Ordered Messages Array (${surface.messages.length} items up to Turn ${targetTurn}, Step ${targetStep})`);
  out.push('');
  surface.messages.forEach((m, idx) => {
    const tag = m.role === 'user'
      ? `USER [${m.source?.kind ?? 'user'}${m.source?.step !== undefined ? ` step=${m.source.step}` : ''}]`
      : m.role === 'assistant'
        ? `ASSISTANT [turn=${m.turn} step=${m.step}${m.usage ? ` in=${m.usage.inputTokens}+cache=${m.usage.cacheReadTokens} out=${m.usage.outputTokens}` : ''}]`
        : m.role === 'tool'
          ? `TOOL_RESULT [turn=${m.turn} step=${m.step} call=${m.toolCallId}${m.isError ? ' ERROR' : ''}]`
          : `DEVELOPER [turn=${m.turn} step=${m.step}]`;
    const charLen = m.role === 'assistant'
      ? `text=${m.text.length}, reasoning=${m.reasoning.length}, calls=${m.toolCalls.length}`
      : `${m.text.length} chars`;
    out.push(`### [${idx + 1}] seq=${m.seq} · ${tag} (${charLen})`);
    out.push('');
    if (m.role === 'assistant') {
      if (m.reasoning) out.push(`> *(reasoning omitted in dump body: ${m.reasoning.length.toLocaleString()} chars)*\n`);
      if (m.text) {
        out.push('```markdown');
        out.push(m.text);
        out.push('```');
      }
      if (m.toolCalls.length) {
        out.push('Tool calls: ' + m.toolCalls.map(c => `\`${c.name}\`(${String(c.arguments ?? '').slice(0, 100)})`).join('; '));
      }
    } else {
      out.push('```text');
      out.push(m.text);
      out.push('```');
    }
    out.push('');
  });

  return out.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const events = loadEvents(opts.file);
  const pos = resolveTargetPosition(events, opts.turn, opts.step);
  const surface = reconstructSurface(events, pos.cutoffIndex);
  const turns = summarizeTurns(events);
  const diag = computeBudgetAndDiagnostics(events, surface);

  console.log(`=== CARRY WIRE MESSAGE INSPECTOR ===`);
  console.log(`File      : ${opts.file} (${events.length} events)`);
  console.log(`Session   : ${surface.sessionMeta?.id ?? '?'} | ${surface.taskOrigin?.title ?? 'unknown'}`);
  console.log(`CWD       : ${surface.sessionMeta?.cwd ?? '?'}`);
  console.log(`Model     : ${surface.latestContextMeta?.provider ?? '?'}/${surface.latestContextMeta?.model ?? '?'} (ctx=${surface.latestContextMeta?.contextWindow ?? '?'})`);
  console.log(`Target    : Turn ${pos.targetTurn}, Step ${pos.targetStep} (messages=${surface.messages.length})`);
  console.log('');

  console.log(`--- Per-Turn Summary ---`);
  console.log('Turn | Step | CarryInput | Steps | Tools | ToolResChars | OutTextChars | EndCtxTokens | OutTokens | Label');
  for (const r of turns) {
    const ctxTok = r.lastUsage ? (Number(r.lastUsage.inputTokens ?? 0) + Number(r.lastUsage.cacheReadTokens ?? 0) + Number(r.lastUsage.cacheWriteTokens ?? 0)) : 0;
    console.log(
      `${String(r.turn).padStart(4)} | ${String(r.carryStep ?? '-').padStart(4)} | ${String(r.carryStepChars).padStart(10)} | ${String(r.steps).padStart(5)} | ${String(r.toolCalls).padStart(5)} | ${String(r.toolResultChars).padStart(12)} | ${String(r.assistantTextChars).padStart(12)} | ${String(ctxTok).padStart(12)} | ${String(r.outputTokensSum).padStart(9)} | ${r.label}`
    );
  }
  console.log('');

  console.log(`--- Layer Budget at Turn ${pos.targetTurn}, Step ${pos.targetStep} (Total: ${diag.totalChars.toLocaleString()} chars) ---`);
  for (const r of diag.budgetRows) {
    const pct = diag.totalChars ? ((r.chars / diag.totalChars) * 100).toFixed(1).padStart(5) : '  0.0';
    console.log(`  ${pct}% | ${String(r.chars).padStart(8)} chars | ${r.layer}`);
  }
  console.log('');

  console.log(`--- Repeated Sections Across carry-step Messages (up to Turn ${pos.targetTurn}) ---`);
  if (!diag.repeatRows.length) console.log('  (none)');
  for (const r of diag.repeatRows) {
    console.log(`  x${r.count} (${String(r.chars).padStart(6)} chars) | ${r.heading}`);
  }
  console.log('');

  console.log(`--- Hygiene & Cross-Layer Conflict Diagnostics ---`);
  const h = diag.hygiene;
  console.log(`  Tools total             : ${h.totalTools} (carry=${h.carryTools.length}, core=${h.coreTools.length}, unrelated-host=${h.unrelatedTools.length}, other-host=${h.otherHostTools.length})`);
  console.log(`  Unrelated host tools    : ${h.unrelatedTools.join(', ') || '(none)'}`);
  console.log(`  Skill catalog entries   : ${h.skillCount}`);
  console.log(`  system/message events   : ${h.systemPromptCount}${h.systemPromptCount > 1 ? '  [WARN: mid-session system prompt update]' : ''}`);
  console.log(`  ask_user_question conflict : ${h.hasAskUserConflict ? 'YES (exposed in tools, forbidden in systemPrompt)' : 'no'}`);
  console.log(`  Cognition write/edit tools : ${h.cognitionWriteTools.length ? 'YES (' + h.cognitionWriteTools.join(', ') + ')' : 'no'}`);
  console.log(`  root-agent identity text   : ${h.runtimeSectionRootAgent ? 'YES ("You are the root agent" in worker runtime-context)' : 'no'}`);
  console.log(`  Output guidance overlap    : host-present=${h.outputGuidanceLayers.systemHasHostPresentRule}, userFacingExpression=${h.outputGuidanceLayers.userFacingExpressionInjections}x, carry-report-calls=${h.outputGuidanceLayers.carryReportSkillLoaded.length}, E4-dual-delivery=${h.outputGuidanceLayers.e4DualDeliveryAndFinalSection}`);

  if (opts.dump) {
    mkdirSync(dirname(opts.dump), { recursive: true });
    if (opts.dump.endsWith('.json')) {
      writeFileSync(opts.dump, JSON.stringify({ targetTurn: pos.targetTurn, targetStep: pos.targetStep, surface, diag, turns }, null, 2), 'utf8');
    } else {
      writeFileSync(opts.dump, formatDumpMarkdown(opts, pos.targetTurn, pos.targetStep, surface, diag), 'utf8');
    }
    console.log(`\nDump written to: ${opts.dump}`);
  }
}

main();
