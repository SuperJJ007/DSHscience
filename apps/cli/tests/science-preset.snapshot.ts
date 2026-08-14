/**
 * Keyless assembled-app transcript for the shipped Science preset. The Host
 * supplies a deterministic test Runtime; this fixture does not execute Python
 * or R.
 */

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { boot, healProfilesModuleFallback, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { describe, expect, it } from 'vitest'

const CONFIG_DIR = fileURLToPath(new URL('../config/', import.meta.url))
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')
const BASE_PATCH = join(REPO_ROOT, 'packages/bundle/base/cordis.patch.yml')
const WEB_PATCH = join(REPO_ROOT, 'packages/bundle/web-app/cordis.patch.yml')
const INSTALL_ANCHOR = join(REPO_ROOT, 'apps/cli/package.json')
const SCIENCE_RUNTIME_FIXTURE = fileURLToPath(new URL('./fixtures/science-runtime.ts', import.meta.url))
const expectedPath = fileURLToPath(new URL('./snapshots/science-preset/assembled.expected.json', import.meta.url))
const refreshing = process.env.DSH_SNAPSHOT === 'refresh'

/** Boot the real Web Loader composition with the shipped system preset root. */
async function bootScienceSnapshot(settingsFile: string): Promise<Context> {
  const home = dirname(settingsFile)
  const storageRoot = join(home, 'storages')
  const profileDir = join(home, 'profiles', 'science-snapshot')
  const rootConfig = join(profileDir, 'cordis.yml')
  const patches: PatchOptions[] = [
    ...loadOverlayPatches('dsh-science-snapshot', BASE_PATCH),
    ...loadOverlayPatches('dsh-science-snapshot', WEB_PATCH),
    { id: 'settings', config: { path: settingsFile, watch: false } },
    // Vitest's root already supplies this service; keep the explicit shipped
    // companion row while avoiding a duplicate service registration.
    { id: 'invariants', disabled: true },
    { id: 'storage-json', config: { root: storageRoot } },
    { id: 'webserver', disabled: true },
    { id: 'web-runtime', disabled: true },
    { id: 'session-telemetry-otel', disabled: true },
    { id: 'modules', disabled: true },
    { id: 'connection', disabled: true },
    { id: 'client-hmr', disabled: true },
    { id: 'directory-picker', disabled: true },
    { insert: [
      { id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' },
      { id: 'ui-directory-picker-browse', name: '@deepseek-ai/dsh-client-ui-directory-picker-browse' },
    ] },
    {
      id: 'agent-presets',
      config: {
        default: 'science',
        roots: [{ path: join(CONFIG_DIR, 'agent-presets'), trust: 'system' }],
        includeUserRoot: false,
      },
    },
    { insert: [
      { id: 'science-runtime-fixture', name: SCIENCE_RUNTIME_FIXTURE },
    ] },
  ]
  healProfilesModuleFallback(INSTALL_ANCHOR, home)
  await mkdir(profileDir, { recursive: true })
  await writeFile(rootConfig, '[]\n')
  return await boot('dsh-science-snapshot', rootConfig, patches, (ctx) => {
    provideCmdline(ctx, { args: [], exit: () => {} })
  })
}

describe('Science preset assembled transcript', () => {
  it('records its durable environment context and exact approved tools without a live interpreter', async () => {
    const settingsFile = join(await mkdtemp(join(tmpdir(), 'dsh-science-snapshot-')), 'settings.yaml')
    await writeFile(settingsFile, '{}\n')
    const ctx = await bootScienceSnapshot(settingsFile)
    const handle = await ctx.agents.create({
      sessionId: SessionId('science-preset-snapshot'),
      meta: { agentPreset: 'science' },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'science').then(() => undefined),
    })
    try {
      const assembly = await ctx.systemPrompt.assemble({
        agent: handle.agent,
        scope: handle.agent,
        signal: new AbortController().signal,
      })
      const transcript = {
        sections: assembly.sections.filter(section => [
          'deployment:persona',
          'tool:science',
        ].includes(section.name)),
        contexts: assembly.contexts.map(context => ({
          ...context,
          text: context.text.replace(REPO_ROOT, '{{cwd}}'),
        })),
        tools: assembly.tools.map(tool => tool.name),
        durableEvents: handle.agent.session.events.map(event => ({
          type: event.type,
          data: event.data,
        })),
      }
      const actual = `${JSON.stringify(transcript, null, 2)}\n`
      if (refreshing) {
        await mkdir(dirname(expectedPath), { recursive: true })
        await writeFile(expectedPath, actual)
      }
      expect(actual).toBe(await readFile(expectedPath, 'utf8'))
    } finally {
      await handle.dispose()
      await ctx.fiber.dispose()
    }
  })
})
