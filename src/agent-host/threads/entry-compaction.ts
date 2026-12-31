// One bounded sweep of the primary key, including rows that never qualify for compression.
// Never skip ahead by filtering in WHERE: a long run of small entries must yield too.
import { isUtf8 } from 'node:buffer'
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite'
import type { ThreadEntry } from '@shared/thread'
import { transaction } from '../sqlite'
import { isStoredThreadEntry } from './model'
import {
  decodeStoredEntryJson,
  decodeStoredEntryRow,
  encodeStoredEntry,
  ENTRY_BACKFILL_MAX_BYTES,
  ENTRY_COMPRESS_MAX_RATIO,
  ENTRY_ZSTD_MIN_BYTES,
} from './entry-codec'

export const ENTRY_COMPACTION_KEY = 'entry_zstd_v1'
const SLICE_BYTES = 256 * 1024
const SLICE_MS = 6

interface Cursor {
  status: 'running' | 'vacuuming' | 'done'
  sessionId: string | { hex: string }
  pos: number | string
  scanned: number
  compressed: number
  storedBytesSaved: number
}

interface Statements {
  getMaintenance: StatementSync
  putMaintenance: StatementSync
  updateEntryExact: StatementSync
}

function cursor(value: unknown): Cursor {
  if (typeof value === 'string') {
    try {
      const state = JSON.parse(value) as Cursor
      if (
        ['running', 'vacuuming', 'done'].includes(state.status) &&
        (state.status !== 'vacuuming' || state.compressed > 0) &&
        (typeof state.sessionId === 'string' ||
          (typeof state.sessionId?.hex === 'string' &&
            /^(?:[a-f0-9]{2})+$/.test(state.sessionId.hex))) &&
        (Number.isSafeInteger(state.pos) ||
          (typeof state.pos === 'string' &&
            /^-?\d{1,19}$/.test(state.pos) &&
            BigInt.asIntN(64, BigInt(state.pos)).toString() === state.pos)) &&
        [state.scanned, state.compressed, state.storedBytesSaved].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      ) {
        return state
      }
    } catch {
      // Repeating the sweep is safe: previously compressed rows are never rewritten.
    }
  }
  return {
    status: 'running',
    sessionId: '',
    pos: -1,
    scanned: 0,
    compressed: 0,
    storedBytesSaved: 0,
  }
}

function parseEntry(raw: string, id: unknown, kind: unknown): Record<string, unknown> | null {
  try {
    const entry = JSON.parse(raw) as Record<string, unknown>
    return entry.id === id && entry.kind === kind && isStoredThreadEntry(entry) ? entry : null
  } catch {
    return null
  }
}

interface Rewrite {
  sessionId: string
  pos: number
  source: string
  data: Uint8Array
}

function prepareRewrite(
  row: Record<string, SQLOutputValue>,
  sessionId: string,
  updates: Rewrite[],
): number {
  const source = row.source
  if (typeof source !== 'string') return 0
  const raw = decodeStoredEntryJson(source, 'backfill')
  if (!raw) return SLICE_BYTES
  const size = Buffer.byteLength(raw)
  if (size < ENTRY_ZSTD_MIN_BYTES) return size
  const entry = parseEntry(raw, row.entry_id, row.kind)
  if (!entry) return size
  const { jsonZstd } = encodeStoredEntry(entry, raw, { format: 'zstd' })
  if (jsonZstd && jsonZstd.length <= Buffer.byteLength(source) * ENTRY_COMPRESS_MAX_RATIO) {
    updates.push({
      sessionId,
      pos: Number(row.pos),
      source,
      data: jsonZstd,
    })
  }
  return size
}

export function compactEntryBatch(
  db: DatabaseSync,
  sql: Statements,
  limit: number,
  now: () => number,
): Cursor {
  return transaction(db, () => {
    const state = cursor(sql.getMaintenance.get(ENTRY_COMPACTION_KEY)?.value)
    if (state.status !== 'running') return state
    const before = state.scanned
    const start = performance.now()
    // Casting the position in SQL prevents a two-column seek inside long sessions.
    const scan = db.prepare(`
      SELECT CAST(session_id AS BLOB) AS id, pos, entry_id, kind,
        CASE WHEN kind IN ('tool', 'thought', 'agent') AND json_zstd IS NULL
          AND octet_length(json) BETWEEN 1 AND ? THEN json END AS source
      FROM entries WHERE (session_id, pos) > (CAST(? AS TEXT), ?)
      ORDER BY session_id, pos LIMIT ?`)
    scan.setReadBigInts(true)
    const after =
      typeof state.sessionId === 'string'
        ? state.sessionId
        : Buffer.from(state.sessionId.hex, 'hex')
    const updates: Rewrite[] = []
    let bytes = 0
    let exhausted = true
    for (const row of scan.iterate(ENTRY_BACKFILL_MAX_BYTES, after, BigInt(state.pos), limit)) {
      // Seek past even a damaged primary key exactly, without using it to rewrite a row.
      const id = Buffer.from(row.id as Uint8Array)
      state.sessionId = isUtf8(id) ? id.toString() : { hex: id.toString('hex') }
      const pos = Number(row.pos)
      state.pos = Number.isSafeInteger(pos) ? pos : String(row.pos)
      state.scanned++
      if (typeof state.sessionId === 'string' && typeof state.pos === 'number' && pos >= 0) {
        bytes += prepareRewrite(row, state.sessionId, updates)
      }
      if (bytes >= SLICE_BYTES || performance.now() - start >= SLICE_MS) {
        exhausted = false
        break
      }
    }
    // Finish the SELECT first. Changing a WITHOUT ROWID b-tree while iterating it can skip rows.
    for (const { sessionId, pos, source, data } of updates) {
      if (sql.updateEntryExact.run('', data, sessionId, pos, source, null).changes) {
        state.compressed++
        state.storedBytesSaved += Buffer.byteLength(source) - data.length
      }
    }
    if (exhausted && state.scanned - before < limit) {
      state.status = state.compressed > 0 ? 'vacuuming' : 'done'
    }
    sql.putMaintenance.run(ENTRY_COMPACTION_KEY, JSON.stringify(state), now())
    return state
  })
}

/** Restore the original UTF-8 JSON of a single frame, including whitespace and unknown fields. */
export function restoreEntryJson(
  db: DatabaseSync,
  sql: Statements,
  sessionId: string,
  entryId: string,
): boolean {
  return transaction(db, () => {
    const row = db
      .prepare(
        'SELECT pos, kind, json, json_zstd FROM entries WHERE session_id = ? AND entry_id = ?',
      )
      .get(sessionId, entryId)
    if (!row || row.json !== '' || !(row.json_zstd instanceof Uint8Array)) return false
    const raw = decodeStoredEntryRow('', row.json_zstd)
    if (!raw || !parseEntry(raw, entryId, row.kind)) return false
    const result = sql.updateEntryExact.run(
      raw,
      null,
      sessionId,
      Number(row.pos),
      '',
      row.json_zstd,
    )
    return Number(result.changes) === 1
  })
}

// Keep the original position and id for paging. Never let this display-only row enter a write.
export function unreadableEntry(id: string): ThreadEntry & { unreadable: true } {
  return {
    kind: 'notice',
    id,
    severity: 'error',
    title: 'Earlier history is not available',
    titleTemplate: { key: 'notice.historyUnavailable.title' },
    unreadable: true,
  }
}

export function isUnreadableEntry(entry: ThreadEntry): boolean {
  return entry?.kind === 'notice' && 'unreadable' in entry && entry.unreadable === true
}
