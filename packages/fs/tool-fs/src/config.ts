/**
 * Shared read-cap configuration for both filesystem tool plugin entries.
 * @module @deepseek-ai/dsh-tool-fs/src/config
 */

import z from '@deepseek-ai/schemastery'
import { READ_LIMIT, STREAM_MIN_SIZE } from './read.ts'
import { READ_MAX_BYTES, READ_MAX_LINE_LENGTH } from './read-render.ts'

/** Plugin config for the filesystem read tools. */
export interface Config {
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
}

/** Config schema shared by the full and read-only filesystem tool entries. */
export const Config: z<Config> = z.object({
  readLimit: z.number().default(READ_LIMIT),
  readMaxLineLength: z.number().default(READ_MAX_LINE_LENGTH),
  readMaxBytes: z.number().default(READ_MAX_BYTES),
  readStreamMinSize: z.number().default(STREAM_MIN_SIZE),
})

/** Read caps after the plugin schema supplied all defaults. */
export interface ReadConfig {
  readonly limit: number
  readonly maxLineLength: number
  readonly maxBytes: number
  readonly streamMinSize: number
}

/** Every read cap counts lines, characters, or bytes, so it must be a positive integer. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`tool-fs: ${name} must be a positive integer`)
  }
}

/**
 * Resolve and validate the read caps used by either public plugin entry.
 * @param config - loader-normalized plugin configuration.
 * @returns the read-tool settings passed to its registration helper.
 */
export function resolveReadConfig(config: Config): ReadConfig {
  // Schemastery applies the defaults declared by Config before plugin setup.
  const resolved = config as Required<Config>
  assertPositiveInteger('readLimit', resolved.readLimit)
  assertPositiveInteger('readMaxLineLength', resolved.readMaxLineLength)
  assertPositiveInteger('readMaxBytes', resolved.readMaxBytes)
  assertPositiveInteger('readStreamMinSize', resolved.readStreamMinSize)
  return {
    limit: resolved.readLimit,
    maxLineLength: resolved.readMaxLineLength,
    maxBytes: resolved.readMaxBytes,
    streamMinSize: resolved.readStreamMinSize,
  }
}
