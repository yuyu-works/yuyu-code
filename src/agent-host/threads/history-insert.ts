import type { DatabaseSync } from 'node:sqlite'
import { isValidEntryId } from '@shared/thread'
import { turnOf, type ThreadWrite } from './model'

/**
 * Inside the write transaction, make room without re-encoding any existing JSON, even if
 * the session view has hydrated, sanitized or settled some entries since reading them.
 */
export function makeHistoryGaps(
  db: DatabaseSync,
  sessionId: string,
  change: ThreadWrite,
  conflict: () => Error,
): Set<string> {
  if (change.replace || change.cut !== undefined || change.setAside || change.session)
    throw conflict()
  const rows = db
    .prepare('SELECT entry_id, pos, turn FROM entries WHERE session_id = ? ORDER BY pos')
    .all(sessionId)
  const saved = new Set(rows.map((row) => String(row.entry_id)))
  const moved: { old: number; pos: number; turn: number }[] = []
  const seen = new Set<string>()
  let previous: { kind: string; turn: number } | null = null
  let next = 0
  for (const [i, { pos, entry }] of change.entries.entries()) {
    if (i !== pos || !isValidEntryId(entry.id) || seen.has(entry.id)) throw conflict()
    seen.add(entry.id)
    const turn = turnOf(entry, pos, previous)
    previous = { kind: entry.kind, turn }
    if (!saved.has(entry.id)) continue
    const row = rows[next++]
    if (row?.entry_id !== entry.id) throw conflict()
    const old = Number(row.pos)
    if (old !== pos || Number(row.turn) !== turn) moved.push({ old, pos, turn })
  }
  if (!next || next !== rows.length) throw conflict()
  const move = db.prepare('UPDATE entries SET pos = ?, turn = ? WHERE session_id = ? AND pos = ?')
  const title = db.prepare('UPDATE outline_titles SET pos = ? WHERE session_id = ? AND pos = ?')
  // Edits can leave holes. Move left in ascending order and right in descending order so
  // each destination is free by the time its row moves.
  function shift({ old, pos, turn }: (typeof moved)[number]): void {
    move.run(pos, turn, sessionId, old)
    if (pos !== old) title.run(pos, sessionId, old)
  }
  for (const row of moved) if (row.pos <= row.old) shift(row)
  for (const row of moved.reverse()) if (row.pos > row.old) shift(row)
  return saved
}
