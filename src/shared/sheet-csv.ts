// A sheet as CSV: on its own, as an export, or over the file it was opened from, where what did
// not change keeps the file's own bytes, such as its quotes and line ends, so only edits differ.

import {
  resolveCells,
  SHEET_LIMITS,
  usedRange,
  type Workbook,
  type WorkbookSheet,
} from './artifact-sheet'
import { hiddenLines } from './sheet-lines'

export interface CsvCell {
  text: string
  formula: string | null
  /** True when the exported text comes from a string value rather than a number, boolean or formula. */
  isText?: boolean
}

const EMPTY: CsvCell = { text: '', formula: null }
const PURE_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const FORMULA_PREFIX = /^[=+\-@\t\r]/

/** Every row of a sheet as CSV has it, up to its last filled cell, hidden ones included. */
export function csvCells(book: Workbook, sheet: WorkbookSheet): CsvCell[][] {
  const cells = resolveCells(book, sheet)
  const used = usedRange(cells)
  if (!used) return []
  const grid = Array.from({ length: used.r2 + 1 }, () => Array<CsvCell>(used.c2 + 1).fill(EMPTY))
  for (const { row, col, value, formula, text } of cells) {
    if (row > used.r2 || col > used.c2) continue
    const shown = value ?? formula
    grid[row]![col] = {
      text: text ?? (typeof shown === 'boolean' ? String(shown).toUpperCase() : `${shown ?? ''}`),
      formula,
      ...(typeof value === 'string' ? { isText: true } : {}),
    }
  }
  return grid
}

function csvField(value: string): string {
  return /[",\n\r]/.test(value) || value !== value.trim() ? `"${value.replace(/"/g, '""')}"` : value
}

/** Prefixes exported text cells that start with a formula-trigger character unless they are numbers. */
function exportedCsvText(cell: CsvCell): string {
  if (cell.isText && FORMULA_PREFIX.test(cell.text) && !PURE_NUMBER.test(cell.text)) {
    return `'${cell.text}`
  }
  return cell.text
}

/**
 * A sheet as CSV: each cell's value, a formula's last value where the workbook has one, else the
 * formula itself, which a spreadsheet reads back as the formula. Hidden rows and columns are left
 * out.
 */
export function sheetCsv(book: Workbook, sheet: WorkbookSheet): string {
  const hidden = hiddenLines(book, sheet)
  return csvCells(book, sheet)
    .filter((_, row) => !hidden.row(row))
    .map((row) => row.filter((_, col) => !hidden.column(col)))
    .map((row) => `${row.map((cell) => csvField(exportedCsvText(cell))).join(',')}\r\n`)
    .join('')
}

interface Field {
  /** As the file writes it. */
  raw: string
  value: string
}

interface Row {
  fields: Field[]
  /** Its line end; empty on a last line without one. */
  end: string
}

/** A CSV text's rows, read by the rules `parseCsv` reads them. */
function rowsOf(source: string): Row[] {
  const rows: Row[] = []
  let fields: Field[] = []
  let value = ''
  let start = 0
  let quoted = false
  const field = (at: number) => {
    fields.push({ raw: source.slice(start, at), value })
    value = ''
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (quoted) {
      if (char !== '"') value += char
      else if (source[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = false
    } else if (char === '"' && value === '') quoted = true
    else if (char === ',') {
      field(i)
      start = i + 1
    } else if (char === '\n' || char === '\r') {
      field(i)
      const end = char === '\r' && source[i + 1] === '\n' ? '\r\n' : char
      rows.push({ fields, end })
      fields = []
      i += end.length - 1
      start = i + 1
    } else value += char
  }
  if (start < source.length || fields.length > 0) {
    field(source.length)
    rows.push({ fields, end: '' })
  }
  return rows
}

const same = (field: Field | undefined, cell: CsvCell | undefined): boolean => {
  const { text, formula } = cell ?? EMPTY
  const value = field?.value ?? ''
  if (formula !== null) return value === formula
  // Only oversized '=' fields import as text. Replacing a formula with its text is an edit.
  if (value.startsWith('=') && value.length <= SHEET_LIMITS.formula) return false
  return value === text
}

const isFormulaField = (value: string): boolean =>
  value.startsWith('=') && value.length <= SHEET_LIMITS.formula

const fieldToken = (field: Field | undefined): string => {
  const value = field?.value ?? ''
  if (value === '') return ''
  return isFormulaField(value) ? `F${value}` : `T${value}`
}

const cellToken = (cell: CsvCell | undefined): string | null => {
  const { text, formula } = cell ?? EMPTY
  if (formula !== null) {
    if (formula === '') return ''
    return isFormulaField(formula) ? `F${formula}` : `T${formula}`
  }
  if (text === '') return ''
  if (isFormulaField(text)) return null
  return `T${text}`
}

function sameRow(row: Row, cells: readonly CsvCell[]): boolean {
  for (let i = 0; i < Math.max(row.fields.length, cells.length); i++) {
    if (!same(row.fields[i], cells[i])) return false
  }
  return true
}

/** How many items there are without the empty ones at the end. */
function filled<T>(items: readonly T[], empty: (item: T) => boolean): number {
  let n = items.length
  while (n > 0 && empty(items[n - 1]!)) n--
  return n
}

const EMPTY_ROW: Row = { fields: [], end: '' }
const EMPTY_LINE: readonly CsvCell[] = []

/** True when losing the original CSV field changes what gets written (a formula or guarded text). */
const needsOrigin = (cell: CsvCell | undefined): boolean =>
  cell?.formula != null ||
  (!!cell?.isText && FORMULA_PREFIX.test(cell.text) && !PURE_NUMBER.test(cell.text))

function sharesOriginInPlace(row: Row, line: readonly CsvCell[]): boolean {
  for (let col = 0; col < line.length; col++) {
    const cell = line[col]
    if (needsOrigin(cell) && same(row.fields[col], cell)) return true
  }
  return false
}

function lostOriginCount(row: Row | undefined, line: readonly CsvCell[]): number {
  let count = 0
  for (let col = 0; col < line.length; col++) {
    const cell = line[col]
    if (needsOrigin(cell) && !(row && same(row.fields[col], cell))) count++
  }
  return count
}

function oldRowKey(row: Row): string {
  const n = filled(row.fields, (f) => f.value === '')
  let key = ''
  for (let col = 0; col < n; col++) {
    const token = fieldToken(row.fields[col])
    key += `${token.length}:${token}`
  }
  return key
}

function newRowKey(line: readonly CsvCell[]): string | null {
  const n = filled(line, (cell) => cell.text === '' && cell.formula === null)
  let key = ''
  for (let col = 0; col < n; col++) {
    const token = cellToken(line[col])
    if (token === null) return null
    key += `${token.length}:${token}`
  }
  return key
}

function oldColsKey(row: Row | undefined, cols: readonly number[]): string {
  let key = ''
  for (const col of cols) {
    const token = fieldToken(row?.fields[col])
    key += `${token.length}:${token}`
  }
  return key
}

function newColsKey(line: readonly CsvCell[], cols: readonly number[]): string | null {
  let key = ''
  for (const col of cols) {
    const token = cellToken(line[col])
    if (token === null) return null
    key += `${token.length}:${token}`
  }
  return key
}

interface RowMatch {
  rows?: Map<number, Row>
  usedOld?: ReadonlySet<number>
  range?: { cols: ReadonlySet<number>; source: Map<number, Row | undefined> }
}

/**
 * Pairs rows that moved by sorting with their original CSV rows, 1-to-1, so unchanged fields keep
 * their original bytes without letting copied, edited or formula-computed cells bypass escaping.
 */
function matchReordered(
  rows: readonly Row[],
  old: readonly Row[],
  after: readonly Row[],
  cells: readonly CsvCell[][],
  head: number,
  tail: number,
  kept: number,
): RowMatch {
  const oldEnd = old.length - tail
  const newEnd = kept - tail
  if (head >= oldEnd) return {}
  if (oldEnd - head <= 1 && newEnd - head <= 1 && kept === cells.length) return {}

  const aligned = Math.min(oldEnd, newEnd)
  const inPlaceSame = new Set<number>()
  for (let i = head; i < aligned; i++) {
    if (sameRow(old[i]!, cells[i]!)) inPlaceSame.add(i)
  }

  // Stage 1: pure whole-row 1-to-1 reorder.
  const matchedRows = new Map<number, Row>()
  const usedOld = new Set<number>()
  for (const i of inPlaceSame) {
    matchedRows.set(i, old[i]!)
    usedOld.add(i)
  }
  const pool = new Map<string, number[]>()
  for (let i = oldEnd - 1; i >= head; i--) {
    if (usedOld.has(i)) continue
    const key = oldRowKey(old[i]!)
    const bucket = pool.get(key)
    if (bucket) bucket.push(i)
    else pool.set(key, [i])
  }
  let allWhole = true
  const tryMatch = (i: number) => {
    if (matchedRows.has(i)) return
    const key = newRowKey(cells[i]!)
    const bucket = key === null ? undefined : pool.get(key)
    if (bucket && bucket.length > 0) {
      const oi = bucket.pop()!
      matchedRows.set(i, old[oi]!)
      usedOld.add(oi)
    } else allWhole = false
  }
  for (let i = head; i < newEnd; i++) tryMatch(i)
  for (let i = kept; i < cells.length; i++) tryMatch(i)
  if (allWhole) return { rows: matchedRows, usedOld }

  // Stage 2: strict 1-to-1 permutation of a subset of columns in place (range sort).
  if (cells.length <= rows.length) {
    const limit = Math.max(old.length, cells.length)
    const skipTail = kept === old.length ? oldEnd : limit
    const diff: number[] = []
    let maxCols = 0
    for (let r = head; r < limit; r++) {
      if (r < aligned && inPlaceSame.has(r)) continue
      if (r >= skipTail && r < old.length) continue
      const was = rows[r] ?? EMPTY_ROW
      const now = cells[r] ?? EMPTY_LINE
      if (sameRow(was, now)) continue
      diff.push(r)
      maxCols = Math.max(maxCols, was.fields.length, now.length)
    }
    if (diff.length >= 2) {
      const changed: number[] = []
      for (let col = 0; col < maxCols; col++) {
        if (diff.some((r) => !same(rows[r]?.fields[col], (cells[r] ?? EMPTY_LINE)[col]))) {
          changed.push(col)
        }
      }
      if (changed.length > 0) {
        const rangePool = new Map<string, number[]>()
        for (let k = diff.length - 1; k >= 0; k--) {
          const r = diff[k]!
          const key = oldColsKey(rows[r], changed)
          const bucket = rangePool.get(key)
          if (bucket) bucket.push(r)
          else rangePool.set(key, [r])
        }
        const source = new Map<number, Row | undefined>()
        let bijective = true
        for (const r of diff) {
          const key = newColsKey(cells[r] ?? EMPTY_LINE, changed)
          const bucket = key === null ? undefined : rangePool.get(key)
          if (!bucket || bucket.length === 0) {
            bijective = false
            break
          }
          source.set(r, rows[bucket.pop()!])
        }
        if (bijective) return { range: { cols: new Set(changed), source } }
      }
    }
  }

  // Stage 3: mixed edits. First let rows that keep formulas or guarded text in place hold their
  // own old row, then let remaining rows claim unclaimed old rows, and only adopt the result when
  // it loses strictly fewer original fields than the positional layout.
  const mixRows = new Map<number, Row>()
  const mixUsed = new Set<number>()
  for (let i = head; i < aligned; i++) {
    if (inPlaceSame.has(i) || sharesOriginInPlace(old[i]!, cells[i]!)) {
      mixRows.set(i, old[i]!)
      mixUsed.add(i)
    }
  }
  const mixPool = new Map<string, number[]>()
  for (let i = oldEnd - 1; i >= head; i--) {
    if (mixUsed.has(i)) continue
    const key = oldRowKey(old[i]!)
    const bucket = mixPool.get(key)
    if (bucket) bucket.push(i)
    else mixPool.set(key, [i])
  }
  let hasCrossMatch = false
  const claimMix = (i: number) => {
    if (mixRows.has(i)) return
    const key = newRowKey(cells[i]!)
    const bucket = key === null ? undefined : mixPool.get(key)
    if (bucket && bucket.length > 0) {
      const oi = bucket.pop()!
      mixRows.set(i, old[oi]!)
      mixUsed.add(oi)
      hasCrossMatch = true
    }
  }
  for (let i = head; i < newEnd; i++) claimMix(i)
  for (let i = kept; i < cells.length; i++) claimMix(i)
  if (!hasCrossMatch) return {}

  let posLost = 0
  let mixLost = 0
  const compareRow = (i: number) => {
    const posFrom = i >= kept ? after[i - kept] : i < oldEnd ? old[i] : undefined
    const mixFrom =
      mixRows.get(i) ??
      (i >= kept ? after[i - kept] : i < oldEnd && !mixUsed.has(i) ? old[i] : undefined)
    if (posFrom === mixFrom) return
    posLost += lostOriginCount(posFrom, cells[i]!)
    mixLost += lostOriginCount(mixFrom, cells[i]!)
  }
  for (let i = head; i < newEnd; i++) compareRow(i)
  for (let i = kept; i < cells.length; i++) compareRow(i)
  return mixLost < posLost ? { rows: mixRows, usedOld: mixUsed } : {}
}

/**
 * How many of `cells` lie past the file's last filled row, which may have moved down with rows put
 * in above it: it is the row alike, else the one that shares most fields with it, else the one in
 * its place.
 */
function rowsPast(old: readonly Row[], cells: readonly CsvCell[][]): number {
  const last = old.at(-1)
  if (!last) return cells.length
  let at = old.length - 1
  let most = 0
  for (let i = at; i < cells.length; i++) {
    if (sameRow(last, cells[i]!)) return cells.length - 1 - i
    const shared = last.fields.filter((f, col) => f.value !== '' && same(f, cells[i]![col])).length
    if (shared > most) {
      most = shared
      at = i
    }
  }
  return Math.max(0, cells.length - 1 - at)
}

/** `cells` as CSV text, written as `file`, the text it replaces, writes what is still the same. */
export function csvOver(file: string, cells: readonly CsvCell[][]): string {
  const bom = file.startsWith('\uFEFF') ? '\uFEFF' : ''
  const rows = rowsOf(file.slice(bom.length))
  const blank = (row: Row) => row.fields.every((field) => field.value === '')
  const old = rows.slice(0, filled(rows, blank))
  const after = rows.slice(old.length)
  // Rows filled in past the last one take the file's empty rows there.
  const kept = cells.length - rowsPast(old, cells)
  // Rows alike at the start and at the end are the same rows; between them, by their place.
  let head = 0
  while (head < old.length && head < kept && sameRow(old[head]!, cells[head]!)) head++
  let tail = 0
  while (
    tail < Math.min(old.length, kept) - head &&
    sameRow(old.at(-1 - tail)!, cells[kept - 1 - tail]!)
  ) {
    tail++
  }
  const matched = matchReordered(rows, old, after, cells, head, tail, kept)
  const widest = (counts: number[]) => counts.reduce((most, n) => Math.max(most, n), 0)
  const fileWidth = widest(old.map((row) => row.fields.length))
  const fileFilled = widest(old.map((row) => filled(row.fields, (f) => f.value === '')))
  const width = cells[0]?.length ?? 0
  // A column added past the file's last widens every row, and one gone from its end narrows them.
  const wider = Math.max(0, width - fileWidth) - Math.max(0, fileFilled - width)
  const lineEnd = rows.find((row) => row.end !== '')?.end ?? '\r\n'
  const out = cells.map((line, i): Row => {
    const range = matched.range
    const matchedRow = matched.rows?.get(i)
    const past = range ? i >= old.length : !matchedRow && i >= kept
    const from = range
      ? rows[i]
      : (matchedRow ??
        (i >= kept
          ? after[i - kept]
          : i >= kept - tail
            ? old[i - kept + old.length]
            : i < old.length - tail && !matched.usedOld?.has(i)
              ? old[i]
              : undefined))
    if (from && blank(from) && line.every((cell) => cell.text === '' && cell.formula === null)) {
      return from
    }
    const count =
      from && !past
        ? Math.max(
            from.fields.length + wider,
            filled(line, (cell) => cell.text === '' && cell.formula === null),
            1,
          )
        : Math.max(width, fileWidth + wider, past && from ? from.fields.length : 0)
    const hasRangeSource = range?.source.has(i) ?? false
    const rangeSource = hasRangeSource ? range!.source.get(i) : undefined
    const fields = Array.from({ length: count }, (_, col): Field => {
      const was =
        hasRangeSource && range!.cols.has(col) ? rangeSource?.fields[col] : from?.fields[col]
      const cell = line[col] ?? EMPTY
      if (was && same(was, cell)) return was
      const value = exportedCsvText(cell)
      const raw = csvField(value)
      const quote = was?.raw.startsWith('"') && !raw.startsWith('"')
      return { raw: quote ? `"${raw}"` : raw, value }
    })
    return { fields, end: from?.end ?? lineEnd }
  })
  const trailingAfter = matched.range
    ? after.slice(Math.max(0, cells.length - old.length))
    : after.slice(cells.length - kept)
  const all = [...out, ...trailingAfter]
  const endless = rows.at(-1)?.end === ''
  return (
    bom +
    all
      .map((row, i) => {
        const end = i === all.length - 1 && endless ? '' : row.end || lineEnd
        return row.fields.map((field) => field.raw).join(',') + end
      })
      .join('')
  )
}
