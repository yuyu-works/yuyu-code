// Where a ref has been, as git writes it down. The log is read as a file, since no command of git's
// tells what the ref was at before the first entry.

import { readFile } from 'node:fs/promises'

export interface RefMove {
  /** The commit it was at before; null when this made it. */
  from: string | null
  to: string
  /** In seconds, as git writes it down. */
  at: number
  /** What moved it, such as `update by push`. */
  why: string
}

const MOVE_RE = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .*> (\d+) \S+$/

/** Everywhere the ref has been, the oldest first; null when its log is missing, empty or damaged. */
export async function readRefLog(file: string): Promise<RefMove[] | null> {
  const text = await readFile(file, 'utf8').catch(() => '')
  const moves: RefMove[] = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    const [entry, ...why] = line.split('\t')
    const [, from, to, at] = MOVE_RE.exec(entry!) ?? []
    if (!from || !to || !at) return null
    moves.push({
      from: /^0+$/.test(from) ? null : from,
      to,
      at: Number(at),
      why: why.join('\t'),
    })
  }
  return moves.length > 0 ? moves : null
}
