/**
 * Source-entry coverage for the independently mountable read-only filesystem plugin.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as ReadOnlyToolFs from '@deepseek-ai/dsh-tool-fs/read-only'

const readConfig = {
  readLimit: 2000,
  readMaxLineLength: 2000,
  readMaxBytes: 51_200,
  readStreamMinSize: 10_485_760,
}

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function setup(plugin: Parameters<Context['plugin']>[0], withAttachments = false) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-tool-fs-read-only-'))
  roots.push(root)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  if (withAttachments) await ctx.plugin(LocalAttachmentStore, { dshHome: join(root, 'home') })
  const fiber = await ctx.plugin(plugin, readConfig)
  return { ctx, fiber, root }
}

describe('@deepseek-ai/dsh-tool-fs/read-only', () => {
  it('has no default export and preserves its named plugin namespace through Loader normalization', () => {
    expect('default' in ReadOnlyToolFs).toBe(false)

    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(ReadOnlyToolFs) as Record<string, unknown>
    expect(unwrapped).toBe(ReadOnlyToolFs)
    expect(unwrapped.name).toBe('tool-fs-read-only')
    expect(unwrapped.inject).toEqual(['tools', 'fs', 'systemPrompt'])
    expect(unwrapped.Config).toBe(ReadOnlyToolFs.Config)
    expect(typeof unwrapped.apply).toBe('function')
  })

  it('mounts the Loader-normalized source subpath with its own identity and only read', async () => {
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(ReadOnlyToolFs) as Parameters<Context['plugin']>[0]
    const { ctx, root } = await setup(unwrapped)
    expect(ReadOnlyToolFs.name).toBe('tool-fs-read-only')
    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual(['read'])

    await writeFile(join(root, 'note.txt'), 'source entry')
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: 'read-only-source' as never,
      name: 'read',
      arguments: { file_path: 'note.txt' },
    })
    expect(result.isError).toBe(false)
  })

  it('resolves the source subpath from cordis.yml through Loader and registers only read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-tool-fs-read-only-loader-'))
    roots.push(root)
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@deepseek-ai/dsh-tool-fs/read-only'",
      '  config:',
      ...Object.entries(readConfig).map(([key, value]) => `    ${key}: ${value}`),
      '',
    ].join('\n'))
    const ctx = new Context()
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (specifier !== '@deepseek-ai/dsh-tool-fs/read-only') {
          throw new Error(`unexpected Loader import: ${specifier}`)
        }
        return (await import('../src/read-only.ts')) as object
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>

    await ctx.loader.create({
      name: 'cordis:include',
      config: { path: pathToFileURL(configPath).href },
    })
    await ctx.loader.await()

    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@deepseek-ai/dsh-tool-fs/read-only')
    // Loader normalizes a function plugin to its apply callback; the entry
    // name and roster prove the configured subpath supplied that callback.
    expect(entry?.fiber?.runtime?.callback).toBe(ReadOnlyToolFs.apply)
    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual(['read'])
    await ctx.fiber.dispose()
  })

  it('adds read_image only when attachments are mounted', async () => {
    const withoutAttachments = await setup(ReadOnlyToolFs)
    expect(withoutAttachments.ctx.tools.schemas().map(schema => schema.name)).toEqual(['read'])

    const withAttachments = await setup(ReadOnlyToolFs, true)
    expect(withAttachments.ctx.tools.schemas().map(schema => schema.name).sort()).toEqual(['read', 'read_image'])
    const result = await withAttachments.ctx.tools.execute({
      signal: new AbortController().signal,
      callId: 'read-only-image' as never,
      name: 'read_image',
      arguments: { file_path: 'image.png' },
    })
    expect(result.isError).toBe(true)
    const text = result.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(text).toContain('current model route could not be resolved')
  })

  it('shares the root config schema and rejects the same invalid read cap', async () => {
    expect(ReadOnlyToolFs.Config).toBe(ToolFs.Config)
    const root = await mkdtemp(join(tmpdir(), 'dsh-tool-fs-read-only-config-'))
    roots.push(root)
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    const invalid = { ...readConfig, readLimit: 0 }
    expect(() => { ReadOnlyToolFs.apply(ctx, invalid) }).toThrow('tool-fs: readLimit must be a positive integer')
    expect(() => { ToolFs.apply(ctx, invalid) }).toThrow('tool-fs: readLimit must be a positive integer')
  })

  it('removes only its own registrations when its fiber disposes', async () => {
    const { ctx, fiber } = await setup(ReadOnlyToolFs, true)
    const disposeUnrelated = ctx.tools.register(defineTool({
      name: 'unrelated',
      description: 'Independent registration retained across read-only plugin disposal.',
      parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('ok'),
    }))
    expect(ctx.tools.schemas().map(schema => schema.name).sort()).toEqual(['read', 'read_image', 'unrelated'])

    await fiber.dispose()

    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual(['unrelated'])
    disposeUnrelated()
  })

  it('leaves the root entry as the full read/write/edit suite', async () => {
    const { ctx } = await setup(ToolFs)
    expect(ctx.tools.schemas().map(schema => schema.name).sort()).toEqual(['edit', 'read', 'write'])
  })
})
