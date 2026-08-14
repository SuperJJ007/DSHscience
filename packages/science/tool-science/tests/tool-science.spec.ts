import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import InvariantRegistry from '@deepseek-ai/dsh-invariants'
import SessionStore from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import { CallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ScienceSession from '@deepseek-ai/dsh-science-session'
import { ScienceEnvironmentProfileId, ScienceRunId, ScienceScratchKey } from '@deepseek-ai/dsh-science-session'
import { ScienceRuntimeError } from '@deepseek-ai/dsh-science-runtime'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as ToolScience from '../src/index.ts'
import * as ToolScienceInvariant from '../src/invariant.ts'
import { resolveConfig } from '../src/config.ts'
import { renderScienceEnvironment, summarizeRun } from '../src/render.ts'

const DIGEST = 'a'.repeat(64)

async function harness(options: { readonly removeEnvironmentContext?: boolean } = {}): Promise<{ readonly ctx: Context; readonly toolFiber: Awaited<ReturnType<Context['plugin']>> }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ScienceSession)
  if (options.removeEnvironmentContext === true) {
    ctx.on('system-prompt/assemble', (assembly, _context, next) => {
      assembly.contexts.splice(assembly.contexts.findIndex(entry => entry.name === 'science:environment'), 1)
      return next()
    })
  }
  const toolFiber = await ctx.plugin(ToolScience, { profileId: 'local', modeRevision: 'v1' })
  return { ctx, toolFiber }
}

function scienceAgent(ctx: Context, id = 'tool-science'): Agent {
  const session = ctx.sessions.create(SessionId(id), { meta: { agentPreset: 'science' } })
  return { id: session.id, session } as Agent
}

function environment() {
  return {
    revision: 1,
    profileId: ScienceEnvironmentProfileId('local'),
    configuredAt: 10,
    validatedAt: 10,
    status: 'applied' as const,
    python: { language: 'python' as const, configuredPrefix: '/prefix', canonicalPrefix: '/prefix', executable: '/prefix/bin/python', executableIdentity: 'inode', languageVersion: '3.13', condaHistorySha256: DIGEST, bindingFingerprint: DIGEST, capability: 'available' as const },
  }
}

function bindMode(agent: Agent, revision = 'v1'): void {
  agent.session.append('science/mode-bound', { version: 1, mode: { modeId: 'science', presetId: 'science', modeRevision: revision } })
}

function appendRequestHeader(agent: Agent) {
  return agent.session.append('request/header', { header: { config: { provider: 'test', model: 'test' } }, reason: 'initial' })
}

function runtimeDouble(
  ctx: Context,
  terminalStatus: 'success' | 'failed' | 'timed-out' | 'cancelled' = 'success',
  failureMessage = 'safe failure',
  startError?: ScienceRuntimeError,
) {
  const bound: unknown[] = []
  const runs: unknown[] = []
  ctx.provide('scienceRuntime', {
    async bindEnvironment(request: { session: Agent['session'] }) {
      bound.push(request)
      const value = environment()
      request.session.append('science/environment-bound', { version: 1, environment: value })
      return value
    },
    async startRun(request: { session: Agent['session']; language: 'python' | 'r'; toolCallId: string; requestHeaderSeq: number }) {
      runs.push(request)
      if (startError !== undefined) throw startError
      const run = {
        runId: ScienceRunId('run-1'), language: request.language, toolCallId: CallId(request.toolCallId), requestHeaderSeq: request.requestHeaderSeq,
        environmentRevision: 1, environmentFingerprint: DIGEST, startedAt: 20, codeSha256: DIGEST, scratchKey: ScienceScratchKey(DIGEST), runDirectoryRef: 'run-1',
        status: terminalStatus, finishedAt: 21, stdoutBytes: 2, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false,
        ...(terminalStatus === 'success' ? {} : { failureCode: 'RUN_FAILED', ...(failureMessage === '' ? {} : { failureMessage }) }),
      }
      return { runId: run.runId, cancel() {}, done: Promise.resolve({ terminal: run, stdout: { text: 'ok', bytes: 2, truncated: false }, stderr: { text: '', bytes: 0, truncated: false } }) }
    },
  } as never)
  return { bound, runs }
}

describe('tool-science', () => {
  it('requires explicit durable-safe configuration values', () => {
    expect(resolveConfig({ profileId: 'profile.1', modeRevision: ' revision ' })).toEqual({ profileId: 'profile.1', modeRevision: 'revision' })
    expect(() => resolveConfig({ profileId: 'bad id', modeRevision: 'v1' })).toThrow(/profileId/)
    expect(() => resolveConfig({ profileId: 'local', modeRevision: ' ' })).toThrow(/modeRevision/)
    expect(() => resolveConfig({ profileId: 'x'.repeat(129), modeRevision: 'v1' })).toThrow(/profileId/)
    expect(() => resolveConfig({ profileId: 'local', modeRevision: 'x'.repeat(129) })).toThrow(/modeRevision/)
  })

  it('registers only the declared tools and leaves diagnostic assembly free of Host I/O', async () => {
    const { ctx } = await harness()
    expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['get_science_state', 'run_python', 'run_r'])
    const assembly = await ctx.systemPrompt.assemble()
    expect(assembly.contexts).toEqual([{ name: 'science:environment', text: '' }])
  })

  it('renders an unbound Science context without Host details', () => {
    expect(renderScienceEnvironment(null)).toBe('Science mode has not been bound for this session.')
  })

  it('renders unavailable interpreters, bounded failure reasons, and each durable latest-run form', () => {
    const unavailable = {
      revision: 2,
      profileId: ScienceEnvironmentProfileId('broken'),
      configuredAt: 1,
      validatedAt: 2,
      status: 'invalid' as const,
      python: { language: 'python' as const, configuredPrefix: '/p', capability: 'unavailable' as const, reason: 'x'.repeat(170) },
      r: { language: 'r' as const, configuredPrefix: '/r', capability: 'drifted' as const, reason: 'R moved' },
      failureReason: 'y'.repeat(170),
    }
    const base = { mode: { modeId: 'science' as const, presetId: 'science' as const, modeRevision: 'v1' }, environment: unavailable, runs: [], charts: [], outcome: null, metrics: { runCount: 0, successfulRunCount: 0, chartCount: 0, chartVersionCount: 0, outcomeRevision: 0 }, lastScienceEventSeq: 1 }
    expect(renderScienceEnvironment(base)).toContain('Python: unavailable (' + 'x'.repeat(159) + '…')
    expect(renderScienceEnvironment(base)).toContain('Environment reason: ' + 'y'.repeat(159) + '…')
    const started = { runId: ScienceRunId('running'), language: 'python' as const, toolCallId: CallId('call'), requestHeaderSeq: 1, environmentRevision: 2, environmentFingerprint: DIGEST, startedAt: 3, codeSha256: DIGEST, scratchKey: ScienceScratchKey(DIGEST), runDirectoryRef: 'run', status: 'running' as const }
    expect(renderScienceEnvironment({ ...base, runs: [started] })).toContain('Latest run: python running')
    expect(renderScienceEnvironment({ ...base, runs: [{ ...started, status: 'interrupted' as const, finishedAt: 4, interruptedAtSeq: 2 }] })).toContain('Latest run: python interrupted')
    expect(renderScienceEnvironment({ ...base, runs: [{ ...started, status: 'success' as const, finishedAt: 4, stdoutBytes: 0, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false }] })).toContain('Latest run: python success;')
    expect(renderScienceEnvironment({ ...base, runs: [{ ...started, status: 'failed' as const, finishedAt: 4, exitCode: 1, signal: 'SIGTERM', stdoutBytes: 0, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false }] })).toContain('Latest run: python failed (exit 1) (SIGTERM)')
    expect(renderScienceEnvironment({ ...base, environment: null })).toContain('Environment: not bound')
    const terminal = { ...started, status: 'failed' as const, finishedAt: 4, exitCode: 1, signal: 'SIGTERM', stdoutBytes: 0, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false, failureCode: 'RUN_FAILED', failureMessage: 'safe' }
    expect(summarizeRun(started)).not.toHaveProperty('finishedAt')
    expect(summarizeRun(terminal)).toMatchObject({ finishedAt: 4, exitCode: 1, signal: 'SIGTERM', failureCode: 'RUN_FAILED', failureMessage: 'safe' })
  })

  it('binds mode and environment during real Science assembly and replaces its precomputed context', async () => {
    const { ctx } = await harness()
    const runtime = runtimeDouble(ctx)
    const agent = scienceAgent(ctx, 'first-bind')
    const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent, signal: new AbortController().signal })
    expect(agent.session.events.map(event => event.type)).toEqual(['science/mode-bound', 'science/environment-bound'])
    expect(runtime.bound).toHaveLength(1)
    expect(assembly.contexts).toEqual([{
      name: 'science:environment',
      text: 'Science mode revision: v1\nProfile: local\nEnvironment revision 1: applied\nPython: available (3.13; aaaaaaaaaaaaaaaa…)\nR: not configured\nEach Python or R call starts a fresh process. Keep reusable state in files via SCIENCE_STATE_DIR or SCIENCE_ARTIFACT_DIR.\nLatest run: none',
    }])
  })

  it('does not rebind an already matching Science session and rejects a revision mismatch', async () => {
    const { ctx } = await harness()
    const runtime = runtimeDouble(ctx)
    const agent = scienceAgent(ctx, 'resume')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    await ctx.systemPrompt.assemble({ agent, scope: agent, signal: new AbortController().signal })
    expect(runtime.bound).toHaveLength(0)
    const mismatched = scienceAgent(ctx, 'mismatch')
    bindMode(mismatched, 'old')
    await expect(ctx.systemPrompt.assemble({
      agent: mismatched,
      scope: mismatched,
      signal: new AbortController().signal,
    })).rejects.toThrow(/modeRevision/)
  })

  it('forwards exact tool provenance and returns a canonical Python run', async () => {
    const { ctx } = await harness()
    const runtime = runtimeDouble(ctx)
    const agent = scienceAgent(ctx, 'run')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    const header = appendRequestHeader(agent)
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('python-call'), name: 'run_python', arguments: { code: 'print(1)' }, agent })
    expect(result.isError).toBe(false)
    expect(runtime.runs).toMatchObject([{ language: 'python', toolCallId: 'python-call', requestHeaderSeq: header.seq }])
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('"status":"success"') }])
  })

  it('rejects a direct run whose durable mode differs from this deployment before calling the Runtime', async () => {
    const { ctx } = await harness()
    const runtime = runtimeDouble(ctx)
    const agent = scienceAgent(ctx, 'direct-mode-mismatch')
    bindMode(agent, 'old')
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    appendRequestHeader(agent)
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('direct-mode-mismatch'), name: 'run_python', arguments: { code: 'print(1)' }, agent })
    expect(result).toMatchObject({ isError: true })
    expect(runtime.runs).toEqual([])
  })

  it('returns every committed terminal status and accepts R source through the Runtime', async () => {
    for (const status of ['failed', 'timed-out', 'cancelled'] as const) {
      const { ctx } = await harness()
      runtimeDouble(ctx, status)
      const agent = scienceAgent(ctx, `terminal-${status}`)
      bindMode(agent)
      agent.session.append('science/environment-bound', { version: 1, environment: environment() })
      appendRequestHeader(agent)
      const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId(`r-${status}`), name: 'run_r', arguments: { code: 'print(1)' }, agent })
      expect(result).toMatchObject({ isError: false, content: [{ type: 'text', text: expect.stringContaining(`"status":"${status}"`) }] })
    }
  })

  it.each(['INFRASTRUCTURE_FAILURE', 'QUIESCENCE_UNPROVEN', 'TERMINAL_COMMIT_FAILED'] as const)(
    'surfaces a %s Runtime rejection as a tool error instead of a terminal run value',
    async (code) => {
      const { ctx } = await harness()
      runtimeDouble(ctx, 'success', 'safe failure', new ScienceRuntimeError(code, `runtime ${code}`))
      const agent = scienceAgent(ctx, `runtime-error-${code}`)
      bindMode(agent)
      agent.session.append('science/environment-bound', { version: 1, environment: environment() })
      appendRequestHeader(agent)
      const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId(`error-${code}`), name: 'run_python', arguments: { code: 'print(1)' }, agent })
      if (!result.isError || result.error === undefined) throw new Error('expected a classified Runtime tool error')
      expect(result.error.info).toEqual({ name: 'ScienceRuntimeError', code })
    },
  )

  it('rejects missing agents, missing Runtime, blank code, and a run without a post-mode header', async () => {
    const { ctx } = await harness()
    const signal = new AbortController().signal
    await expect(ctx.tools.execute({ signal, callId: CallId('none'), name: 'get_science_state', arguments: {} })).resolves.toMatchObject({ isError: true })
    const agent = scienceAgent(ctx, 'missing-runtime')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    await expect(ctx.tools.execute({ signal, callId: CallId('missing'), name: 'run_python', arguments: { code: 'x' }, agent })).resolves.toMatchObject({ isError: true })
    runtimeDouble(ctx)
    appendRequestHeader(agent)
    await expect(ctx.tools.execute({ signal, callId: CallId('blank'), name: 'run_python', arguments: { code: ' ' }, agent })).resolves.toMatchObject({ isError: true })
    const noHeader = scienceAgent(ctx, 'no-header')
    bindMode(noHeader)
    noHeader.session.append('science/environment-bound', { version: 1, environment: environment() })
    await expect(ctx.tools.execute({ signal, callId: CallId('no-header'), name: 'run_python', arguments: { code: 'x' }, agent: noHeader })).resolves.toMatchObject({ isError: true })
  })

  it('returns strict bounded state without Outcome text, code, output, scratch, or Host paths', async () => {
    const { ctx } = await harness()
    const agent = scienceAgent(ctx, 'state')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('state'), name: 'get_science_state', arguments: {}, agent })
    expect(result.isError).toBe(false)
    const text = (result.content[0] as { text: string }).text
    expect(JSON.parse(text)).toEqual({
      mode: { modeId: 'science', presetId: 'science', modeRevision: 'v1' },
      environment: { revision: 1, profileId: 'local', status: 'applied', python: { capability: 'available', version: '3.13', fingerprint: DIGEST, reason: null }, r: null, failureReason: null },
      recentRuns: [],
      outcome: null,
      charts: { count: 0, versionCount: 0 },
      metrics: { runCount: 0, successfulRunCount: 0, chartCount: 0, chartVersionCount: 0, outcomeRevision: 0 },
      throughSeq: expect.any(Number),
    })
    expect(text).not.toMatch(/title|summary|scratch|prefix|executable/i)
    const schema = ctx.tools.get('get_science_state')?.output.schema as { additionalProperties?: boolean; properties?: Record<string, unknown> }
    expect(schema).toMatchObject({ additionalProperties: false })
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(['charts', 'environment', 'metrics', 'mode', 'outcome', 'recentRuns', 'throughSeq'])
  })

  it('projects unavailable and absent interpreter capabilities without implying a runnable environment', async () => {
    const { ctx } = await harness()
    const agent = scienceAgent(ctx, 'unavailable')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: {
      revision: 1, profileId: ScienceEnvironmentProfileId('unavailable'), configuredAt: 1, validatedAt: 2, status: 'invalid',
      r: { language: 'r', configuredPrefix: '/r', capability: 'unavailable', reason: 'R unavailable' }, failureReason: 'profile invalid',
    } })
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('unavailable'), name: 'get_science_state', arguments: {}, agent })
    expect(JSON.parse((result.content[0] as { text: string }).text).environment).toEqual({
      revision: 1, profileId: 'unavailable', status: 'invalid', python: null,
      r: { capability: 'unavailable', version: null, fingerprint: null, reason: 'R unavailable' }, failureReason: 'profile invalid',
    })
  })

  it('projects available R and unavailable Python capabilities independently', async () => {
    const { ctx } = await harness()
    const agent = scienceAgent(ctx, 'mixed-capabilities')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: {
      ...environment(),
      status: 'invalid',
      failureReason: 'mixed capabilities',
      python: { language: 'python', configuredPrefix: '/p', capability: 'unavailable', reason: 'Python unavailable' },
      r: { language: 'r', configuredPrefix: '/r', canonicalPrefix: '/r', executable: '/r/bin/R', executableIdentity: 'inode-r', languageVersion: '4.5', condaHistorySha256: DIGEST, bindingFingerprint: DIGEST, capability: 'available' },
    } })
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('mixed-capabilities'), name: 'get_science_state', arguments: {}, agent })
    if (result.isError) throw new Error((result.content[0] as { text: string }).text)
    expect(JSON.parse((result.content[0] as { text: string }).text).environment).toMatchObject({
      python: { capability: 'unavailable', version: null, fingerprint: null, reason: 'Python unavailable' },
      r: { capability: 'available', version: '4.5', fingerprint: DIGEST, reason: null },
    })
  })

  it('reports only an Outcome count when a valid prior publication exists', async () => {
    const { ctx } = await harness()
    const agent = scienceAgent(ctx, 'outcome-count')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    const header = appendRequestHeader(agent)
    const runCall = agent.session.append('tool/call', { turn: 1, step: 1, callId: CallId('outcome-run'), name: 'run_python', arguments: '{}' })
    const started = agent.session.append('science/run-started', { version: 1, run: {
      runId: ScienceRunId('outcome-run'), language: 'python', toolCallId: CallId('outcome-run'), requestHeaderSeq: header.seq,
      environmentRevision: 1, environmentFingerprint: DIGEST, startedAt: runCall.time, codeSha256: DIGEST, scratchKey: ScienceScratchKey(DIGEST), runDirectoryRef: 'runs/outcome-run/', status: 'running',
    } })
    const finished = agent.session.append('science/run-finished', { version: 1, run: {
      runId: ScienceRunId('outcome-run'), language: 'python', toolCallId: CallId('outcome-run'), requestHeaderSeq: header.seq,
      environmentRevision: 1, environmentFingerprint: DIGEST, startedAt: runCall.time, codeSha256: DIGEST, scratchKey: ScienceScratchKey(DIGEST), runDirectoryRef: 'runs/outcome-run/', status: 'success', finishedAt: started.time, exitCode: 0, stdoutBytes: 0, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false,
    } })
    const outcomeCall = agent.session.append('tool/call', { turn: 1, step: 2, callId: CallId('outcome'), name: 'publish_outcome', arguments: '{}' })
    agent.session.append('science/outcome-published', { version: 1, outcome: {
      revision: 1, title: 'Private title', summaryMarkdown: 'Private summary', evidence: [{ kind: 'run', runId: ScienceRunId('outcome-run') }], publishedAt: outcomeCall.time,
      toolCallId: CallId('outcome'), requestHeaderSeq: header.seq, environmentRevisions: [1],
    } })
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('outcome-state'), name: 'get_science_state', arguments: {}, agent })
    if (result.isError) throw new Error((result.content[0] as { text: string }).text)
    const value = JSON.parse((result.content[0] as { text: string }).text)
    expect(value.outcome).toEqual({ count: 1 })
    expect(JSON.stringify(value)).not.toContain('Private')
    expect(finished.type).toBe('science/run-finished')
  })

  it('rejects first assembly without a Runtime and detects removal of its required dynamic context', async () => {
    const { ctx } = await harness()
    const missingRuntime = scienceAgent(ctx, 'bind-without-runtime')
    await expect(ctx.systemPrompt.assemble({
      agent: missingRuntime,
      scope: missingRuntime,
      signal: new AbortController().signal,
    })).rejects.toThrow(/scienceRuntime/)
    const broken = await harness({ removeEnvironmentContext: true })
    runtimeDouble(broken.ctx)
    const agent = scienceAgent(broken.ctx, 'missing-context')
    await expect(broken.ctx.systemPrompt.assemble({
      agent,
      scope: agent,
      signal: new AbortController().signal,
    })).rejects.toThrow(/context is missing/)
  })

  it('keeps failure detail nullable when Runtime commits a terminal status without a safe message', async () => {
    const { ctx } = await harness()
    runtimeDouble(ctx, 'failed', '')
    const agent = scienceAgent(ctx, 'failure-without-message')
    bindMode(agent)
    agent.session.append('science/environment-bound', { version: 1, environment: environment() })
    appendRequestHeader(agent)
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('failure-without-message'), name: 'run_python', arguments: { code: 'raise Exception()' }, agent })
    expect(JSON.parse((result.content[0] as { text: string }).text).failure).toEqual({ code: 'RUN_FAILED', message: null })
  })

  it('does not bind during incomplete or non-Science assembly, and rejects a missing state mode', async () => {
    const { ctx } = await harness()
    const runtime = runtimeDouble(ctx)
    const science = scienceAgent(ctx, 'incomplete')
    await ctx.systemPrompt.assemble({ agent: science, scope: science })
    expect(runtime.bound).toEqual([])
    const standardSession = ctx.sessions.create(SessionId('standard'), { meta: { agentPreset: 'standard' } })
    const standard = { id: standardSession.id, session: standardSession } as Agent
    await ctx.systemPrompt.assemble({ agent: standard, scope: standard, signal: new AbortController().signal })
    expect(runtime.bound).toEqual([])
    await expect(ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('standard'), name: 'get_science_state', arguments: {}, agent: standard })).resolves.toMatchObject({ isError: true })
    await expect(ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('no-mode'), name: 'get_science_state', arguments: {}, agent: science })).resolves.toMatchObject({ isError: true })
  })

  it('exposes generic presentation intents without locations and state handles an unbound environment', async () => {
    const { ctx } = await harness()
    const python = ctx.tools.get('run_python')
    const r = ctx.tools.get('run_r')
    const state = ctx.tools.get('get_science_state')
    if (python?.presentCall === undefined
      || python.isConcurrencySafe === undefined
      || r?.presentCall === undefined
      || state?.presentCall === undefined) {
      throw new Error('tool-science presentation registration is missing')
    }
    expect(python.presentCall({ code: 'x' })).toEqual({ card: 'generic', title: 'run_python', kind: 'execute', rawInput: 'x' })
    expect(r.presentCall({ code: 'x' })).toEqual({ card: 'generic', title: 'run_r', kind: 'execute', rawInput: 'x' })
    expect(state.presentCall({})).toEqual({ card: 'generic', title: 'Get Science state', kind: 'read', rawInput: '' })
    expect(python.isConcurrencySafe({ code: 'x' })).toBe(false)
    const agent = scienceAgent(ctx, 'unbound-environment')
    bindMode(agent)
    const result = await ctx.tools.execute({ signal: new AbortController().signal, callId: CallId('unbound-state'), name: 'get_science_state', arguments: {}, agent })
    expect(JSON.parse((result.content[0] as { text: string }).text).environment).toBeNull()
  })

  it('removes all registrations when disposed', async () => {
    const { ctx, toolFiber } = await harness()
    await toolFiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
  })

  it('loads the Consumer and its empty invariant companion through a real Loader YAML tree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-science-loader-'))
    let loaded: Context | undefined
    try {
      const configPath = join(root, 'cordis.yml')
      await writeFile(configPath, [
        "- name: '@deepseek-ai/dsh-session'",
        "- name: '@deepseek-ai/dsh-invariants'",
        '  config:',
        '    enabled: true',
        "- name: '@deepseek-ai/dsh-system-prompt'",
        "- name: '@deepseek-ai/dsh-tools'",
        "- name: '@deepseek-ai/dsh-science-session'",
        "- name: '@deepseek-ai/dsh-tool-science'",
        '  config:',
        '    profileId: local',
        '    modeRevision: loader-v1',
        "- name: '@deepseek-ai/dsh-tool-science/invariant'",
        '',
      ].join('\n'))
      loaded = new Context()
      loaded.baseUrl = pathToFileURL(root).href + '/'
      await loaded.plugin(Loader)
      loaded.loader.builtins.include = Include
      const modules = new Map<string, unknown>([
        ['@deepseek-ai/dsh-session', SessionStore],
        ['@deepseek-ai/dsh-invariants', InvariantRegistry],
        ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
        ['@deepseek-ai/dsh-tools', ToolRuntime],
        ['@deepseek-ai/dsh-science-session', ScienceSession],
        ['@deepseek-ai/dsh-tool-science', ToolScience],
        ['@deepseek-ai/dsh-tool-science/invariant', ToolScienceInvariant],
      ])
      loaded.loader.internal = {
        version: 'v2',
        async import(specifier: string) {
          const module = modules.get(specifier)
          if (module === undefined) throw new Error(`unexpected Loader import: ${specifier}`)
          return module
        },
      } as unknown as NonNullable<typeof loaded.loader.internal>
      await loaded.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
      await loaded.loader.await()
      expect([...loaded.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
      expect(loaded.tools.schemas().map(tool => tool.name)).toEqual(['get_science_state', 'run_python', 'run_r'])
    } finally {
      await loaded?.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})
