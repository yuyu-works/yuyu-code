// yuyu: Desktop and web viewers through 0.2.17 reject the whole workbook if any filter
// value exceeds 255 characters. Keep the full filter on the host for edits and exports.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  EXCEL_LAST_ROW,
  filteredRows,
  parseRange,
  parseWorkbook,
  SHEET_LIMITS,
  type FilterColumn,
  type Workbook,
  type WorkbookSheet,
} from '@shared/artifact-sheet'
import type { PortDevice } from '@shared/remote/device'
import { hiddenSpans, linesText } from '@shared/sheet-lines'

export function needsLegacySheet(device?: PortDevice | null): boolean {
  return (device?.kind === 'desktop' || device?.kind === 'web') && !device.longSheetFilters
}

function long(column: FilterColumn): boolean {
  return 'values' in column
    ? column.values.some((v) => v.length > 255)
    : column.rules.some(({ value }) => typeof value === 'string' && value.length > 255)
}

/** Represent only the columns the viewer cannot read by the rows they hide. */
function preview(book: Workbook, sheet: WorkbookSheet): WorkbookSheet {
  if (!sheet.filter?.columns) return sheet
  const { range, columns } = sheet.filter
  const entries = Object.entries(columns)
  const omitted = entries.filter(([, column]) => long(column))
  if (!omitted.length) return sheet
  const kept = entries.filter(([, column]) => !long(column))
  const rows = filteredRows(book, {
    ...sheet,
    filter: { range, columns: Object.fromEntries(omitted) },
  })
  // The old grid keeps finite spans only within its row limit, and runs to Excel's last row.
  const spans = hiddenSpans(sheet, 'rows').flatMap(({ from, to }) => {
    if (to === EXCEL_LAST_ROW) return [{ from, to }]
    return from < SHEET_LIMITS.rows ? [{ from, to: Math.min(to, SHEET_LIMITS.rows - 1) }] : []
  })
  for (const row of rows) spans.push({ from: row, to: row })
  const hiddenRows = linesText('rows', spans.sort((a, b) => a.from - b.from))
  return {
    ...sheet,
    filter: kept.length ? { range, columns: Object.fromEntries(kept) } : { range },
    hiddenRows,
  }
}

export function legacySheetText(text: string): string {
  const parsed = parseWorkbook(text)
  if ('problems' in parsed) return text
  const { book } = parsed
  const sheets = book.sheets.map((sheet) => preview(book, sheet))
  return sheets.some((sheet, i) => sheet !== book.sheets[i])
    ? JSON.stringify({ ...book, sheets })
    : text
}

/** An old grid does not reload hidden rows after its own save, even if a cell stopped matching. */
export interface LegacySheetEdit {
  previous: Map<string, string> | undefined
  submitted: Map<string, string>
}

/** Restore the omitted criteria on cell edits. Refuse ambiguous edits to the projected rows. */
export function restoreSheetFilters(
  before: string,
  text: string,
  edit: LegacySheetEdit,
): string | null {
  const base = parseWorkbook(before)
  if ('problems' in base) return text
  const edited = parseWorkbook(text)
  if ('problems' in edited) return text // Normal write validation reports the problem.
  let changed = false
  for (const sheet of base.book.sheets) {
    const shown = preview(base.book, sheet)
    if (shown === sheet || !sheet.filter) continue
    const saved = edited.book.sheets.find((s) => s.name === sheet.name)
    if (!saved?.filter) return null
    if (!isDeepStrictEqual(parseRange(saved.filter.range), parseRange(sheet.filter.range))) {
      return null
    }
    const rows = saved.hiddenRows ?? []
    const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    if (digest !== edit.previous?.get(sheet.name) && !isDeepStrictEqual(rows, shown.hiddenRows)) {
      return null
    }
    edit.submitted.set(sheet.name, digest)
    const columns = { ...saved.filter.columns }
    for (const [key, column] of Object.entries(sheet.filter.columns ?? {})) {
      if (!long(column)) continue
      if (columns[key]) return null
      columns[key] = column
    }
    saved.filter.columns = columns
    if (sheet.hiddenRows) saved.hiddenRows = sheet.hiddenRows
    else delete saved.hiddenRows
    changed = true
  }
  return changed ? JSON.stringify(edited.book) : text
}
