import { createHash } from 'node:crypto'
import type { SlashCommand } from '@shared/thread'

/** Returns the SHA-256 of a command list's JSON representation. */
export function commandListHash(commands: readonly SlashCommand[]): string {
  return createHash('sha256').update(JSON.stringify(commands)).digest('hex')
}
