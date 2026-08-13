/**
 * Built-subpath smoke: plain Node resolves the independently mounted plugin through the package export map.
 */

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const readConfig = {
  readLimit: 2000,
  readMaxLineLength: 2000,
  readMaxBytes: 51_200,
  readStreamMinSize: 10_485_760,
}
const built = [
  'lib/index.js',
  'lib/types/read-only.js',
  '../fs-local/lib/index.js',
  '../../attachment/attachment-local/lib/index.js',
  '../../core/system-prompt/lib/index.js',
  '../../core/tools/lib/index.js',
].every(file => existsSync(join(packageDir, file)))

describe.skipIf(!built)('@deepseek-ai/dsh-tool-fs/read-only built subpath', () => {
  it('loads under plain Node and registers no mutation tools', async () => {
    const script = `
      const { Context } = await import('@deepseek-ai/cordis')
      const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
      const { default: ToolRuntime } = await import('@deepseek-ai/dsh-tools')
      const { default: LocalFileSystem } = await import('@deepseek-ai/dsh-fs-local')
      const root = await import('@deepseek-ai/dsh-tool-fs')
      const readOnly = await import('@deepseek-ai/dsh-tool-fs/read-only')
      const ctx = new Context()
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
      const fiber = await ctx.plugin(readOnly, ${JSON.stringify(readConfig)})
      console.log(JSON.stringify({
        name: readOnly.name,
        sameConfig: readOnly.Config === root.Config,
        tools: ctx.tools.schemas().map(schema => schema.name),
      }))
      await fiber.dispose()
    `
    const { exitCode, stdout, stderr } = await execa(process.execPath, ['--input-type=module', '-e', script], {
      cwd: packageDir,
      stdin: 'ignore',
      reject: false,
      timeout: 30_000,
    })

    expect(exitCode, `stderr:\n${stderr}`).toBe(0)
    expect(JSON.parse(stdout.trim())).toEqual({ name: 'tool-fs-read-only', sameConfig: true, tools: ['read'] })
  })
})
