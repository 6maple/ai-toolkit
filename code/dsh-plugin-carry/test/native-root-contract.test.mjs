import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SubagentRuntime } from '@deepseek-ai/dsh-subagent'

// Real published rc.5 runtime, registry/Session/provider fixtures only.
// No model adapter, tools, credentials or live application.
test('ordinary linked work sessions are distinct native roots; drain is root-scoped', async () => {
  const root = new Context()
  const agents = new Map()
  const dependencies = root.plugin(ctx => {
    ctx.reflect.provide('workingDirectory', { ensure: async () => process.cwd() })
    ctx.reflect.provide('sessionProjections', {
      register: async () => ({ stateOf: session => ({ identity: session.identity }) }),
    })
    ctx.reflect.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()] })
  })
  await dependencies
  const runtime = root.plugin(SubagentRuntime)
  await runtime
  try {
    function agent(id, header, identity) {
      const a = { id, ctx: root, status: 'idle', session: { id, header, identity, isOwnSeq: () => true } }
      agents.set(id, a)
      return a
    }
    const assistant = agent('assistant', {})
    const a = agent('work-a', { parentSession: assistant.id })
    const b = agent('work-b', { parentSession: assistant.id })
    const old = agent('old', { parentSession: assistant.id, origin: 'subagent' })
    const descriptorOnly = agent('descriptor-only', { parentSession: assistant.id }, { seq: 1 })
    const s = root.subagents
    assert.equal(s.rootOf(a), a)
    assert.equal(s.rootOf(b), b)
    assert.equal(s.rootOf(assistant), assistant)
    assert.throws(() => s.rootOf(old), /owner/i)
    assert.throws(() => s.rootOf(descriptorOnly), /owner/i)
    assert.throws(() => s.rootOf({ ...a }), /live/i)
    const runs = new Map()
    s.registerProvider({
      name: 'fixture',
      inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      async start({ parent }) {
        const id = 'child-' + parent.id
        let resolve
        const result = new Promise(r => { resolve = r })
        const run = { id, result, stopped: false, async dispose() {
          this.stopped = true
          resolve({ output: [], stopReason: 'aborted' })
        } }
        runs.set(id, run)
        return run
      },
    })
    const start = parent => s.startActivation({ parent, provider: 'fixture', label: 'fixture', prompt: [{ type: 'text', text: 'fixture' }], delivery: 'caller', signal: new AbortController().signal })
    const aa = await start(a)
    const bb = await start(b)
    assert.equal(await s.waitForTreeWork(assistant), false)
    await s.drainDescendants([a])
    assert.equal(runs.get(aa.childId).stopped, true)
    assert.equal(runs.get(bb.childId).stopped, false)
    await assert.rejects(start(a))
    await bb.dispose()
    assert.equal(runs.get(bb.childId).stopped, true)
  } finally {
    await runtime.dispose()
    await dependencies.dispose()
  }
})
