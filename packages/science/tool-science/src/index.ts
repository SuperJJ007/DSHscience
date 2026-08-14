/**
 * Model-facing Science Consumer. It binds durable mode and environment facts
 * during the first real Science prompt assembly, then delegates fresh runs to
 * the Host-local Runtime.
 * @module @deepseek-ai/dsh-tool-science
 */

import type { Context } from '@deepseek-ai/cordis'
import { replayScience } from '@deepseek-ai/dsh-science-session'
import type { ScienceProjection } from '@deepseek-ai/dsh-science-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-science-runtime'
import type {} from '@deepseek-ai/dsh-science-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ScienceRunResult } from '@deepseek-ai/dsh-science-runtime'
import { resolveConfig, type Config, type ResolvedConfig } from './config.ts'
import { ENVIRONMENT_CONTEXT_NAME, renderScienceEnvironment, summarizeRun } from './render.ts'

export { Config } from './config.ts'
export type { Config as ToolScienceConfig } from './config.ts'
export { ENVIRONMENT_CONTEXT_NAME, renderScienceEnvironment, summarizeRun } from './render.ts'
export type { ScienceRunSummary } from './render.ts'

/** Cordis plugin identity. */
export const name = 'tool-science'
/** Registration services; the optional Host Runtime is resolved at first use. */
export const inject = ['tools', 'systemPrompt']

const SCIENCE_GUIDANCE = 'Science runs use fresh Python or R processes. Persist reusable state explicitly in files. '
  + 'A terminal run failure is a result to inspect; an infrastructure failure means the tool could not establish a trustworthy run. '
  + 'Use get_science_state when you need the current durable environment or run summary.'
const MAX_STATE_RUNS = 10

function requireAgent(agent: Agent | undefined, toolName: string): Agent {
  if (agent === undefined) throw new Error(`${toolName} requires an owning Science agent session`)
  if (agent.session.header.agentPreset !== 'science') {
    throw new Error(`${toolName} requires a Science agent session`)
  }
  return agent
}

function currentProjection(agent: Agent): ScienceProjection {
  const projection = replayScience(agent.session.events)
  if (projection === null) throw new Error('Science mode is not bound for this session')
  return projection
}

function requireMatchingMode(projection: ScienceProjection, config: ResolvedConfig): void {
  if (projection.mode.modeId !== 'science' || projection.mode.presetId !== 'science' || projection.mode.modeRevision !== config.modeRevision) {
    throw new Error('tool-science: durable Science mode does not match this deployment modeRevision')
  }
}

function latestRequestHeaderSeq(agent: Agent): number {
  const mode = agent.session.events.findLast(event => event.type === 'science/mode-bound')
  const header = agent.session.events.findLast(event => event.type === 'request/header' && mode !== undefined && event.seq > mode.seq)
  if (header === undefined) throw new Error('Science run requires a prior request/header')
  return header.seq
}

function replaceEnvironmentContext(
  contexts: { name: string; text: string }[],
  projection: ScienceProjection | null,
): void {
  const context = contexts.find(entry => entry.name === ENVIRONMENT_CONTEXT_NAME)
  if (context === undefined) throw new Error('tool-science: assembled science environment context is missing')
  context.text = renderScienceEnvironment(projection)
}

/** Convert an applied Runtime result into a lossless model-facing JSON value. */
interface CanonicalRun {
  readonly runId: string
  readonly language: 'python' | 'r'
  readonly status: 'success' | 'failed' | 'timed-out' | 'cancelled'
  readonly environmentRevision: number
  readonly environmentFingerprint: string
  readonly startedAt: number
  readonly finishedAt: number
  readonly exitCode: number | null
  readonly signal: string | null
  readonly failure: { readonly code: string; readonly message: string | null } | null
  readonly stdout: { readonly text: string; readonly bytes: number; readonly truncated: boolean }
  readonly stderr: { readonly text: string; readonly bytes: number; readonly truncated: boolean }
}

function canonicalRun(result: ScienceRunResult): CanonicalRun {
  const terminal = result.terminal
  return {
    runId: String(terminal.runId),
    language: terminal.language,
    status: terminal.status,
    environmentRevision: terminal.environmentRevision,
    environmentFingerprint: terminal.environmentFingerprint,
    startedAt: terminal.startedAt,
    finishedAt: terminal.finishedAt,
    exitCode: terminal.exitCode ?? null,
    signal: terminal.signal ?? null,
    failure: terminal.failureCode === undefined ? null : {
      code: terminal.failureCode,
      message: terminal.failureMessage ?? null,
    },
    stdout: { text: result.stdout.text, bytes: result.stdout.bytes, truncated: result.stdout.truncated },
    stderr: { text: result.stderr.text, bytes: result.stderr.bytes, truncated: result.stderr.truncated },
  }
}

/** Build the state value without exposing source, stream output, or Host paths. */
function canonicalState(projection: ScienceProjection) {
  return {
    mode: {
      modeId: projection.mode.modeId,
      presetId: projection.mode.presetId,
      modeRevision: projection.mode.modeRevision,
    },
    environment: projection.environment === null ? null : {
      revision: projection.environment.revision,
      profileId: String(projection.environment.profileId),
      status: projection.environment.status,
      python: projection.environment.python === undefined ? null : {
        capability: projection.environment.python.capability,
        version: projection.environment.python.capability === 'available'
          ? projection.environment.python.languageVersion : null,
        fingerprint: projection.environment.python.capability === 'available'
          ? projection.environment.python.bindingFingerprint : null,
        reason: projection.environment.python.capability === 'available' ? null : projection.environment.python.reason,
      },
      r: projection.environment.r === undefined ? null : {
        capability: projection.environment.r.capability,
        version: projection.environment.r.capability === 'available' ? projection.environment.r.languageVersion : null,
        fingerprint: projection.environment.r.capability === 'available' ? projection.environment.r.bindingFingerprint : null,
        reason: projection.environment.r.capability === 'available' ? null : projection.environment.r.reason,
      },
      failureReason: projection.environment.failureReason ?? null,
    },
    recentRuns: projection.runs.slice(-MAX_STATE_RUNS).map(summarizeRun),
    outcome: projection.outcome === null ? null : { count: projection.metrics.outcomeRevision },
    charts: { count: projection.metrics.chartCount, versionCount: projection.metrics.chartVersionCount },
    metrics: projection.metrics,
    throughSeq: projection.lastScienceEventSeq,
  }
}

const STATE_OUTPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    mode: { type: 'object' as const, additionalProperties: false, required: true, properties: {
      modeId: { type: 'string' as const, required: true, const: 'science' },
      presetId: { type: 'string' as const, required: true, const: 'science' },
      modeRevision: { type: 'string' as const, required: true },
    } },
    environment: { required: true, oneOf: [{ type: 'null' as const }, { type: 'object' as const, additionalProperties: false, properties: {
      revision: { type: 'integer' as const, required: true }, profileId: { type: 'string' as const, required: true }, status: { type: 'string' as const, required: true, enum: ['applied', 'invalid', 'drifted'] },
      python: { required: true, oneOf: [{ type: 'null' as const }, { type: 'object' as const, additionalProperties: false, properties: { capability: { type: 'string' as const, required: true }, version: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] }, fingerprint: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] }, reason: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] } } }] },
      r: { required: true, oneOf: [{ type: 'null' as const }, { type: 'object' as const, additionalProperties: false, properties: { capability: { type: 'string' as const, required: true }, version: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] }, fingerprint: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] }, reason: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] } } }] },
      failureReason: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] },
    } }] },
    recentRuns: { type: 'array' as const, required: true, items: { type: 'object' as const, additionalProperties: false, properties: {
      runId: { type: 'string' as const, required: true }, language: { type: 'string' as const, required: true }, status: { type: 'string' as const, required: true }, environmentRevision: { type: 'integer' as const, required: true }, environmentFingerprint: { type: 'string' as const, required: true }, startedAt: { type: 'integer' as const, required: true },
      finishedAt: { type: 'integer' as const }, exitCode: { type: 'integer' as const }, signal: { type: 'string' as const }, failureCode: { type: 'string' as const }, failureMessage: { type: 'string' as const },
    } } },
    outcome: { required: true, oneOf: [{ type: 'null' as const }, { type: 'object' as const, additionalProperties: false, properties: { count: { type: 'integer' as const, required: true } } }] },
    charts: { type: 'object' as const, additionalProperties: false, required: true, properties: { count: { type: 'integer' as const, required: true }, versionCount: { type: 'integer' as const, required: true } } },
    metrics: { type: 'object' as const, additionalProperties: false, required: true, properties: { runCount: { type: 'integer' as const, required: true }, successfulRunCount: { type: 'integer' as const, required: true }, chartCount: { type: 'integer' as const, required: true }, chartVersionCount: { type: 'integer' as const, required: true }, outcomeRevision: { type: 'integer' as const, required: true } } },
    throughSeq: { type: 'integer' as const, required: true },
  },
} as const

const RUN_OUTPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    runId: { type: 'string' as const, required: true },
    language: { type: 'string' as const, required: true, enum: ['python', 'r'] },
    status: { type: 'string' as const, required: true, enum: ['success', 'failed', 'timed-out', 'cancelled'] },
    environmentRevision: { type: 'integer' as const, required: true },
    environmentFingerprint: { type: 'string' as const, required: true },
    startedAt: { type: 'integer' as const, required: true },
    finishedAt: { type: 'integer' as const, required: true },
    exitCode: { required: true, oneOf: [{ type: 'integer' as const }, { type: 'null' as const }] },
    signal: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] },
    failure: {
      required: true,
      oneOf: [{ type: 'null' as const }, {
        type: 'object' as const,
        additionalProperties: false,
        properties: { code: { type: 'string' as const, required: true }, message: { required: true, oneOf: [{ type: 'string' as const }, { type: 'null' as const }] } },
      }],
    },
    stdout: { type: 'object' as const, additionalProperties: false, required: true, properties: { text: { type: 'string' as const, required: true }, bytes: { type: 'integer' as const, required: true }, truncated: { type: 'boolean' as const, required: true } } },
    stderr: { type: 'object' as const, additionalProperties: false, required: true, properties: { text: { type: 'string' as const, required: true }, bytes: { type: 'integer' as const, required: true }, truncated: { type: 'boolean' as const, required: true } } },
  },
} as const

function runTool(ctx: Context, config: ResolvedConfig, language: 'python' | 'r'): void {
  const toolName = language === 'python' ? 'run_python' : 'run_r'
  ctx.tools.register(defineTool({
    name: toolName,
    description: `Run one fresh ${language === 'python' ? 'Python' : 'R'} process with the supplied source. Use files in SCIENCE_STATE_DIR or SCIENCE_ARTIFACT_DIR for state that must survive this call.`,
    parameters: { code: { type: 'string', required: true, description: `Non-empty ${language === 'python' ? 'Python' : 'R'} source code for one fresh process.` } },
    output: {
      schema: RUN_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (args.code.trim().length === 0) throw new Error(`${toolName}: code must be a non-empty string`)
      const agent = requireAgent(exec.agent, toolName)
      requireMatchingMode(currentProjection(agent), config)
      const runtime = ctx.get('scienceRuntime')
      if (runtime === undefined) throw new Error(`${toolName} requires a configured scienceRuntime service`)
      const handle = await runtime.startRun({
        session: agent.session,
        language,
        code: args.code,
        toolCallId: exec.callId,
        requestHeaderSeq: latestRequestHeaderSeq(agent),
        signal: exec.signal,
      })
      return canonicalRun(await handle.done)
    },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', title: toolName, kind: 'execute', rawInput: args.code }),
  }))
}

/**
 * Register durable Science context and the three model-facing Science tools.
 * @param ctx - tool and prompt registration context.
 * @param config - explicit Runtime profile and prompt/tool revision.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.systemPrompt.section({ name: 'tool:science', order: 120, text: SCIENCE_GUIDANCE })
  ctx.systemPrompt.context({
    name: ENVIRONMENT_CONTEXT_NAME,
    order: 120,
    text: assembly => assembly.agent?.session.header.agentPreset === 'science'
      ? renderScienceEnvironment(replayScience(assembly.agent.session.events))
      : '',
  })
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const agent = context.agent
    if (agent === undefined || context.signal === undefined || agent.session.header.agentPreset !== 'science') {
      return next()
    }
    let projection = replayScience(agent.session.events)
    if (projection === null) {
      agent.session.append('science/mode-bound', {
        version: 1,
        mode: { modeId: 'science', presetId: 'science', modeRevision: resolved.modeRevision },
      })
      projection = replayScience(agent.session.events) as ScienceProjection
    }
    requireMatchingMode(projection, resolved)
    if (projection.environment === null) {
      const runtime = ctx.get('scienceRuntime')
      if (runtime === undefined) throw new Error('tool-science: first Science assembly requires a configured scienceRuntime service')
      await runtime.bindEnvironment({ session: agent.session, profileId: resolved.profileId, signal: context.signal })
      // `bindEnvironment()` resolves only with the durable environment revision it appended.
      projection = replayScience(agent.session.events) as ScienceProjection
    }
    replaceEnvironmentContext(assembly.contexts, projection)
    return next()
  })
  ctx.tools.register(defineTool({
    name: 'get_science_state',
    description: 'Read the durable Science mode, environment, latest run summary, outcome/chart counts, and metrics for this session.',
    parameters: {},
    output: { schema: STATE_OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(_args, exec) {
      const agent = requireAgent(exec.agent, 'get_science_state')
      return canonicalState(currentProjection(agent))
    },
    presentCall: () => ({ card: 'generic', title: 'Get Science state', kind: 'read', rawInput: '' }),
  }))
  runTool(ctx, resolved, 'python')
  runTool(ctx, resolved, 'r')
}
