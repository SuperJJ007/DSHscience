/** Deterministic Host Runtime for the shipped Science-preset composition test. */

import type { Context } from '@deepseek-ai/cordis'
import { ScienceEnvironmentProfileId } from '@deepseek-ai/dsh-science-session'

const FINGERPRINT = 'a'.repeat(64)

/** Loader identity for the test-only Host service. */
export const name = 'science-runtime-fixture'

/** Provide one durable fake environment without probing a real machine prefix. */
export function apply(ctx: Context): void {
  ctx.provide('scienceRuntime', {
    async bindEnvironment({ session }: { readonly session: import('@deepseek-ai/dsh-session').Session }) {
      const environment = {
        revision: 1,
        profileId: ScienceEnvironmentProfileId('science'),
        configuredAt: 0,
        validatedAt: 0,
        status: 'applied' as const,
        python: {
          language: 'python' as const,
          configuredPrefix: '/fixture/prefix',
          canonicalPrefix: '/fixture/prefix',
          executable: '/fixture/prefix/bin/python',
          executableIdentity: 'fixture',
          languageVersion: '3.13',
          condaHistorySha256: FINGERPRINT,
          bindingFingerprint: FINGERPRINT,
          capability: 'available' as const,
        },
      }
      session.append('science/environment-bound', { version: 1, environment })
      return environment
    },
    async startRun() {
      throw new Error('science-runtime-fixture: run execution is outside the preset transcript fixture')
    },
  } as never)
}
