/** Pure model-facing projections of durable Science session facts. */

import type { ScienceEnvironmentBinding, ScienceProjection, ScienceRun } from '@deepseek-ai/dsh-science-session'

/** Rendered context name shared by registration and first-assembly replacement. */
export const ENVIRONMENT_CONTEXT_NAME = 'science:environment'

const FINGERPRINT_PREFIX_LENGTH = 16
const SUMMARY_REASON_LENGTH = 160

function boundedText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

function fingerprint(binding: Extract<NonNullable<ScienceEnvironmentBinding['python']>, { readonly capability: 'available' }>): string {
  return `${binding.bindingFingerprint.slice(0, FINGERPRINT_PREFIX_LENGTH)}…`
}

function interpreter(label: string, binding: ScienceEnvironmentBinding['python']): string {
  if (binding === undefined) return `${label}: not configured`
  if (binding.capability === 'available') {
    return `${label}: available (${binding.languageVersion}; ${fingerprint(binding)})`
  }
  return `${label}: ${binding.capability} (${boundedText(binding.reason, SUMMARY_REASON_LENGTH)})`
}

function latestRun(run: ScienceRun | undefined): string {
  if (run === undefined) return 'Latest run: none'
  const detail = run.status === 'running'
    ? 'running'
    : run.status === 'interrupted'
      ? 'interrupted'
      : `${run.status}${run.exitCode === undefined ? '' : ` (exit ${String(run.exitCode)})`}${run.signal === undefined ? '' : ` (${run.signal})`}`
  return `Latest run: ${run.language} ${detail}; environment revision ${String(run.environmentRevision)}`
}

/**
 * Render compact, deterministic runtime guidance from replayed durable facts.
 * @param projection - strict Science replay result, if the mode has bound.
 * @returns one dynamic context contribution without Host paths or run output.
 */
export function renderScienceEnvironment(projection: ScienceProjection | null): string {
  if (projection === null) return 'Science mode has not been bound for this session.'
  const environment = projection.environment
  if (environment === null) {
    return [
      `Science mode revision: ${projection.mode.modeRevision}`,
      'Environment: not bound',
      'Each Python or R call starts a fresh process. Keep reusable state in files via SCIENCE_STATE_DIR or SCIENCE_ARTIFACT_DIR.',
    ].join('\n')
  }
  return [
    `Science mode revision: ${projection.mode.modeRevision}`,
    `Profile: ${String(environment.profileId)}`,
    `Environment revision ${String(environment.revision)}: ${environment.status}`,
    interpreter('Python', environment.python),
    interpreter('R', environment.r),
    environment.failureReason === undefined ? undefined : `Environment reason: ${boundedText(environment.failureReason, SUMMARY_REASON_LENGTH)}`,
    'Each Python or R call starts a fresh process. Keep reusable state in files via SCIENCE_STATE_DIR or SCIENCE_ARTIFACT_DIR.',
    latestRun(projection.runs.at(-1)),
  ].filter((line): line is string => line !== undefined).join('\n')
}

/** Model-facing bounded summary of one durable run without source or stream content. */
export interface ScienceRunSummary {
  readonly runId: string
  readonly language: ScienceRun['language']
  readonly status: ScienceRun['status']
  readonly environmentRevision: number
  readonly environmentFingerprint: string
  readonly startedAt: number
  readonly finishedAt?: number
  readonly exitCode?: number
  readonly signal?: string
  readonly failureCode?: string
  readonly failureMessage?: string
}

/**
 * Remove source, scratch, and output from a run's public state summary.
 * @param run - one replayed durable or replay-derived run.
 * @returns the bounded model-facing run facts.
 */
export function summarizeRun(run: ScienceRun): ScienceRunSummary {
  return {
    runId: String(run.runId),
    language: run.language,
    status: run.status,
    environmentRevision: run.environmentRevision,
    environmentFingerprint: run.environmentFingerprint,
    startedAt: run.startedAt,
    ...('finishedAt' in run ? { finishedAt: run.finishedAt } : {}),
    ...('exitCode' in run && run.exitCode !== undefined ? { exitCode: run.exitCode } : {}),
    ...('signal' in run && run.signal !== undefined ? { signal: run.signal } : {}),
    ...('failureCode' in run && run.failureCode !== undefined ? { failureCode: run.failureCode } : {}),
    ...('failureMessage' in run && run.failureMessage !== undefined ? { failureMessage: run.failureMessage } : {}),
  }
}
