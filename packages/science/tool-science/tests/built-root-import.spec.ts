/** Published-root load path: plain Node imports the generated ESM entry. */

import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const exec = promisify(execFile)
const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const entry = join(packageRoot, 'lib/index.js')
const runtimeEntry = join(packageRoot, '..', 'science-runtime', 'lib/index.js')
const llmEntry = join(packageRoot, '..', '..', 'llm', 'llm', 'lib/index.js')
const toolsEntry = join(packageRoot, '..', '..', 'core', 'tools', 'lib/index.js')
const systemPromptEntry = join(packageRoot, '..', '..', 'core', 'system-prompt', 'lib/index.js')
const cordisEntry = join(packageRoot, '..', '..', '..', 'vendor', 'cordis', 'lib/index.js')

describe('tool-science built root export', () => {
  it.skipIf(!existsSync(entry))('loads its published root through plain Node', async () => {
    await access(entry)
    const code = `const mod = await import(${JSON.stringify(pathToFileURL(entry).href)}); if (typeof mod.apply !== 'function' || typeof mod.renderScienceEnvironment !== 'function') throw new Error('missing tool-science root exports'); console.log('PASS')`
    const { stdout } = await exec(process.execPath, ['--input-type=module', '--eval', code])
    expect(stdout).toBe('PASS\n')
  })

  it.skipIf(![entry, runtimeEntry, llmEntry, toolsEntry, systemPromptEntry, cordisEntry].every(existsSync))('preserves built Runtime error identity and ToolRuntime classification', async () => {
    await Promise.all([entry, runtimeEntry, llmEntry, toolsEntry, systemPromptEntry, cordisEntry].map(path => access(path)))
    const code = `
      const { Context } = await import(${JSON.stringify(pathToFileURL(cordisEntry).href)})
      const toolScience = await import(${JSON.stringify(pathToFileURL(entry).href)})
      const { ScienceRuntimeError } = await import(${JSON.stringify(pathToFileURL(runtimeEntry).href)})
      const { HarnessError, CallId } = await import(${JSON.stringify(pathToFileURL(llmEntry).href)})
      const { ToolRuntime, defineTool } = await import(${JSON.stringify(pathToFileURL(toolsEntry).href)})
      const { default: SystemPrompt } = await import(${JSON.stringify(pathToFileURL(systemPromptEntry).href)})
      if (typeof toolScience.apply !== 'function') throw new Error('missing built tool-science apply export')
      const ctx = new Context()
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      for (const errorCode of ['RUNTIME_BUSY', 'INFRASTRUCTURE_FAILURE']) {
        const error = new ScienceRuntimeError(errorCode, 'built Runtime rejection')
        if (!(error instanceof HarnessError)) throw new Error('built ScienceRuntimeError does not extend built HarnessError')
        ctx.tools.register(defineTool({
          name: 'built_' + errorCode.toLowerCase(),
          description: 'Verify built Runtime error classification.',
          parameters: {},
          output: { schema: { type: 'object', additionalProperties: false, properties: {} } },
          async execute() { throw error },
        }))
        const result = await ctx.tools.execute({
          signal: new AbortController().signal,
          callId: CallId('built-' + errorCode),
          name: 'built_' + errorCode.toLowerCase(),
          arguments: {},
        })
        if (!result.isError || result.error?.info.code !== errorCode) throw new Error('built ToolRuntime lost ' + errorCode)
      }
      await ctx.fiber.dispose()
      console.log('PASS')
    `
    const { stdout } = await exec(process.execPath, ['--input-type=module', '--eval', code])
    expect(stdout).toBe('PASS\n')
  })
})
