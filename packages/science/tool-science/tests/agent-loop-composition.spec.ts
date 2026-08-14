/** Real agent-loop composition for the first model-visible Science request. */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, CallId } from '@deepseek-ai/dsh-llm'
import InvariantRegistry from '@deepseek-ai/dsh-invariants'
import ScienceRuntime from '@deepseek-ai/dsh-science-runtime'
import * as ScienceSession from '@deepseek-ai/dsh-science-session'
import * as ScienceSessionInvariant from '@deepseek-ai/dsh-science-session/invariant'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import * as ToolScience from '../src/index.ts'
import { ControlledSubprocess, DirectSandbox, createFakePythonPrefix } from '../../science-runtime/tests/harness.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Assemble the real loop and Runtime with deterministic host-local execution. */
async function harness(adapter: MockAdapter): Promise<Context> {
  root = await mkdtemp(join(process.cwd(), '.dsh-tool-science-loop-'))
  const prefix = createFakePythonPrefix(root)
  context = new Context()
  await mountAgentLoopTestDependencies(context)
  await context.plugin(ScienceSession)
  await context.plugin(InvariantRegistry, { enabled: true })
  await context.plugin(ScienceSessionInvariant)
  await context.plugin(ControlledSubprocess)
  await context.plugin(DirectSandbox)
  await context.plugin(ScienceRuntime, { dshHome: join(root, 'dsh-home'), timeoutMs: 10_000, profiles: { fake: { pythonPrefix: prefix } } })
  await context.plugin(ToolScience, { profileId: 'fake', modeRevision: 'c3.3-loop' })
  await context.plugin(AgentLoop, { agents: [] })
  context.llm.registerAdapter(['mock'], adapter)
  return context
}

function waitForIdle(ctx: Context, target: import('@deepseek-ai/dsh-agent').Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent, status }) => {
      if (agent === target && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function event<T extends SessionEvent['type']>(events: readonly SessionEvent[], type: T): Extract<SessionEvent, { type: T }> {
  const found = events.find((candidate): candidate is Extract<SessionEvent, { type: T }> => candidate.type === type)
  if (found === undefined) throw new Error(`missing ${type} event`)
  return found
}

describe('tool-science through the real agent loop', () => {
  it('binds durable Science facts and projects the fresh context before the first model request', async () => {
    const adapter = new MockAdapter([textResponse('Science environment is ready.')])
    const ctx = await harness(adapter)
    const handle = await ctx.agents.create({
      sessionId: SessionId('science-first-request'),
      agentOptions: { provider: 'mock', model: 'mock' },
      meta: { agentPreset: 'science' },
    })
    const agent = handle.agent

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'inspect this environment' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const mode = event(agent.session.events, 'science/mode-bound')
    const environment = event(agent.session.events, 'science/environment-bound')
    const snapshot = agent.session.events.find(candidate => candidate.type === 'user/message'
      && candidate.data.source.kind === 'plugin'
      && candidate.data.source.plugin === '@deepseek-ai/dsh-system-prompt')
    const header = event(agent.session.events, 'request/header')
    expect(snapshot).toBeDefined()
    expect(mode.seq).toBeLessThan(environment.seq)
    expect(environment.seq).toBeLessThan(snapshot!.seq)
    expect(snapshot!.seq).toBeLessThan(header.seq)
    expect(adapter.requests).toHaveLength(1)
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Science mode revision: c3.3-loop')
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('Profile: fake')
    expect(adapter.requests[0]?.system).toContain('Science runs use fresh Python or R processes.')
    await handle.dispose()
  })

  it('returns an immediate RUNTIME_BUSY tool error without queuing a second real Runtime run', async () => {
    const ctx = await harness(new MockAdapter([]))
    const session = ctx.sessions.create(SessionId('science-runtime-busy'), { meta: { agentPreset: 'science' } })
    session.append('science/mode-bound', { version: 1, mode: { modeId: 'science', presetId: 'science', modeRevision: 'c3.3-loop' } })
    await ctx.scienceRuntime.bindEnvironment({ session, profileId: ScienceSession.ScienceEnvironmentProfileId('fake'), signal: new AbortController().signal })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const header = session.append('request/header', { header: { config: { provider: 'mock', model: 'mock' } }, reason: 'initial' })
    session.append('tool/call', { turn: 1, step: 1, callId: CallId('first'), name: 'run_python', arguments: '{"code":"print(1)"}' })
    const subprocess = ctx.subprocess as ControlledSubprocess
    const controlled = subprocess.queueRun('immediate')
    const first = ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('first'), name: 'run_python', arguments: { code: 'print(1)' }, agent: { id: session.id, session } as import('@deepseek-ai/dsh-agent').Agent })
    await new Promise<void>((resolve, reject) => {
      const interval = setInterval(() => {
        if (subprocess.runs.length === 1) {
          clearInterval(interval)
          clearTimeout(timeout)
          resolve()
        }
      }, 0)
      const timeout = setTimeout(() => {
        clearInterval(interval)
        reject(new Error('first real Science Runtime run did not start within 500ms'))
      }, 500)
    })
    try {
      const second = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('second'), name: 'run_python', arguments: { code: 'print(2)' }, agent: { id: session.id, session } as import('@deepseek-ai/dsh-agent').Agent })
      if (!second.isError || second.error === undefined) throw new Error('expected the second call to be rejected as busy')
      expect(second.error.info).toEqual({ name: 'ScienceRuntimeError', code: 'RUNTIME_BUSY' })
      expect(subprocess.runs).toHaveLength(1)
    } finally {
      controlled.complete({ exitCode: 0, signal: null })
      controlled.proveQuiescence()
    }
    await expect(first).resolves.toMatchObject({ isError: false })
    expect(header.seq).toBeGreaterThan(0)
  })
})
