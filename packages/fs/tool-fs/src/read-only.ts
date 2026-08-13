/**
 * Independently mountable read-only filesystem tools over `ctx.fs`.
 * @module @deepseek-ai/dsh-tool-fs/read-only
 */

import type { Context } from '@deepseek-ai/cordis'
import { Config } from '@deepseek-ai/dsh-tool-fs'
import { applyReadImageTool } from './read-image.ts'
import { applyReadTool } from './read.ts'
import { resolveReadConfig } from './config.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-fs-read-only'

/** Services required by the read-only filesystem tool entry. */
export const inject = ['tools', 'fs', 'systemPrompt']

export { Config }

/**
 * Register `read` and, when `attachments` is mounted, `read_image`.
 * @param ctx - context carrying the filesystem and tool services.
 * @param config - loader-normalized read-cap configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyReadTool(ctx, resolveReadConfig(config))
  // An attachment store makes immutable image bytes durable; it does not grant
  // a filesystem mutation tool. Without that store, read_image is absent.
  ctx.inject(['attachments'], (imageCtx) => {
    applyReadImageTool(imageCtx)
  })
}
