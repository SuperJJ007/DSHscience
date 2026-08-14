/** Explicit deployment configuration for the Science tool Consumer. */

import z from '@deepseek-ai/schemastery'
import { ScienceEnvironmentProfileId } from '@deepseek-ai/dsh-science-session'
import type { ScienceEnvironmentProfileId as ScienceEnvironmentProfileIdType } from '@deepseek-ai/dsh-science-session'

/** Deployment-authored Science prompt and Runtime selection. */
export interface Config {
  /** Runtime allowlist profile selected for the calling Science session. */
  readonly profileId: string
  /** Durable revision for the prompt and tool behavior this deployment exposes. */
  readonly modeRevision: string
}

/** Loader schema; {@link resolveConfig} owns exact durable-value validation. */
export const Config: z<Config> = z.object({
  profileId: z.string().required(),
  modeRevision: z.string().required(),
})

/** Parsed values used by the Consumer without hidden defaults. */
export interface ResolvedConfig {
  /** Branded durable Runtime profile selection. */
  readonly profileId: ScienceEnvironmentProfileIdType
  /** Trimmed durable prompt/tool revision. */
  readonly modeRevision: string
}

const PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u
const MAX_VALUE_LENGTH = 128

/**
 * Validate the Consumer's two deployment-owned values.
 * @param config - Loader-normalized Consumer configuration.
 * @returns immutable values suitable for durable mode binding.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  if (!PROFILE_ID.test(config.profileId) || config.profileId.length > MAX_VALUE_LENGTH) {
    throw new Error('tool-science: profileId must use the Science safe-id grammar and be at most 128 characters')
  }
  const modeRevision = config.modeRevision.trim()
  if (modeRevision.length === 0 || modeRevision.length > MAX_VALUE_LENGTH) {
    throw new Error('tool-science: modeRevision must be a trimmed non-empty string of at most 128 characters')
  }
  return { profileId: ScienceEnvironmentProfileId(config.profileId), modeRevision }
}
