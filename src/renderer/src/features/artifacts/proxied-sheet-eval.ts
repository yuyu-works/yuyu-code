// Pure formula evaluator, Excel number/date formatter, and chart dataset builder for read-only
// cross-host proxied workbook previews. Never leaks raw formula strings into cells.

import * as XLSX from 'xlsx'
import {
  chartData,
  columnIndex,
  columnName,
  parseCell,
  parseRange,
  resolveCells,
  type CellStyle,
  type CellValue,
  type ChartData,
  type ResolvedCell,
  type SheetChart,
  type Workbook,
} from '@shared/artifact-sheet'

export interface EvaluatedProxiedCell {
  row: number
  col: number
  value: CellValue
  display: string
  kind: 'text' | 'number' | 'signal'
  style: CellStyle
  uncalculated: boolean
}

export interface EvaluatedProxiedSheet {
  maxRow: number
  maxCol: number
  /** True populated row count across the entire sheet (may exceed `maxRow` when truncated at `MAX_ROWS`). */
  totalRows: number
  /** True populated column count across the entire sheet (may exceed `maxCol` when truncated at `MAX_COLS`). */
  totalCols: number
  truncatedRows: boolean
  truncatedCols: boolean
  cellMap: Map<string, EvaluatedProxiedCell>
  merges: Map<string, { rowSpan: number; colSpan: number }>
  covered: Set<string>
  colWidths: Map<number, number>
  charts: Array<{ chart: SheetChart; data: ChartData }>
  hasUncalculatedFormulas: boolean
}

type EvalOutcome = { ok: true; value: CellValue } | { ok: false }

const MAX_ROWS = 500
const MAX_COLS = 50
const MAX_RANGE_CELLS = 10_000
const EXCEL_ERROR_RE = /^#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!)$/

function isErrorValue(value: CellValue): boolean {
  return typeof value === 'string' && EXCEL_ERROR_RE.test(value)
}

const DARK_INK_LUMINANCE = 0.0086 // --bot-figure-ink (#18161d)
const LIGHT_INK_LUMINANCE = 1.0 // --hud-ink (#ffffff)
const DARK_SURFACE_LUMINANCE = 0.016 // Dark --bg-surface (#212124)
const MIN_TEXT_CONTRAST = 4.5
const TARGET_DARK_TEXT_CONTRAST = 5.5

function parseCssRgb(raw: string | undefined): { r: number; g: number; b: number } | null {
  if (!raw) return null
  const trimmed = raw.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed)
  if (hex) {
    const h = hex[1]!
    if (h.length === 3) {
      return {
        r: parseInt(h[0]! + h[0]!, 16),
        g: parseInt(h[1]! + h[1]!, 16),
        b: parseInt(h[2]! + h[2]!, 16),
      }
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
    }
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i.exec(trimmed)
  if (!rgb) return null
  return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) }
}

function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  const linear = (c: number) => {
    const s = Math.min(255, Math.max(0, c)) / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b)
}

function wcagContrast(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function lightenForDarkSurface(color: string, rgb: { r: number; g: number; b: number }): string {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2
    const candidate = {
      r: Math.round(rgb.r + (255 - rgb.r) * mid),
      g: Math.round(rgb.g + (255 - rgb.g) * mid),
      b: Math.round(rgb.b + (255 - rgb.b) * mid),
    }
    if (
      wcagContrast(relativeLuminance(candidate), DARK_SURFACE_LUMINANCE) >=
      TARGET_DARK_TEXT_CONTRAST
    ) {
      hi = mid
    } else {
      lo = mid
    }
  }
  const keepPct = Math.max(0, Math.min(100, Math.floor((1 - hi) * 100)))
  return `color-mix(in srgb, ${color} ${keepPct}%, var(--hud-ink))`
}

/**
 * Picks whichever theme-invariant ink (`--bot-figure-ink` or `--hud-ink`) yields higher WCAG
 * contrast against `fill` (crossover near luminance 0.19, ensuring mid-tone fills like orange,
 * green, and sky blue get dark ink with >6:1 contrast).
 */
export function fillContrastColor(
  fill: string | undefined,
): 'var(--bot-figure-ink)' | 'var(--hud-ink)' | undefined {
  const rgb = parseCssRgb(fill)
  if (!rgb) return undefined
  const bgLum = relativeLuminance(rgb)
  const darkRatio = wcagContrast(bgLum, DARK_INK_LUMINANCE)
  const lightRatio = wcagContrast(bgLum, LIGHT_INK_LUMINANCE)
  return darkRatio >= lightRatio ? 'var(--bot-figure-ink)' : 'var(--hud-ink)'
}

/**
 * Resolves a readable text color for a proxied spreadsheet cell:
 * - On filled cells, keeps `color` when it meets 4.5:1 against `fill`, otherwise picks the
 *   higher-contrast theme-invariant ink (`fillContrastColor`).
 * - On unfilled cells in dark mode, lightens dark explicit text colors (such as `#1f3864`,
 *   `#595959`, `#c00000`) while preserving their hue so contrast reaches >= 5.5:1.
 */
export function resolveProxiedCellTextColor(
  color: string | undefined,
  fill: string | undefined,
  dark: boolean,
): string | undefined {
  if (fill) {
    if (color) {
      const fgRgb = parseCssRgb(color)
      const bgRgb = parseCssRgb(fill)
      if (
        fgRgb &&
        bgRgb &&
        wcagContrast(relativeLuminance(fgRgb), relativeLuminance(bgRgb)) >= MIN_TEXT_CONTRAST
      ) {
        return color
      }
      if (!fgRgb || !bgRgb) return color
    }
    return fillContrastColor(fill)
  }
  if (!color) return undefined
  if (dark) {
    const fgRgb = parseCssRgb(color)
    if (
      fgRgb &&
      wcagContrast(relativeLuminance(fgRgb), DARK_SURFACE_LUMINANCE) < MIN_TEXT_CONTRAST
    ) {
      return lightenForDarkSurface(color, fgRgb)
    }
  }
  return color
}

function shiftDecimal(v: number, by: number): number {
  const [m, e = '0'] = v.toExponential().split('e')
  return Number(`${m}e${Number(e) + by}`)
}

function excelNumberSig(n: number): number {
  if (!Number.isFinite(n) || n === 0) return 0
  return Number(n.toPrecision(15))
}

function excelRound(n: number, digits: number, mode: 'nearest' | 'up' | 'down'): number {
  const d = Math.trunc(digits)
  if (!Number.isFinite(n) || n === 0) return 0
  const sign = n < 0 ? -1 : 1
  // Normalize to Excel's 15 significant decimal digits and shift via the exponent so both small
  // scientific-notation remainders (e.g. `7.1e-15`) and `1.005` round identically to Excel.
  const sig = Number(Math.abs(n).toPrecision(15))
  const shifted = shiftDecimal(sig, d)
  if (!Number.isFinite(shifted)) return n
  const rounded =
    mode === 'nearest'
      ? Math.floor(shifted + 0.5)
      : mode === 'up'
        ? Math.ceil(shifted)
        : Math.floor(shifted)
  const result = shiftDecimal(rounded, -d)
  return result === 0 ? 0 : sign * result
}

function excelSerialToDateParts(serial: number): { year: number; month: number; day: number } {
  // Excel 1900 epoch with Lotus 1-2-3 leap year bug (serial 60 = 1900-02-29).
  const adjusted = serial >= 60 ? serial - 1 : serial
  const ms = Date.UTC(1899, 11, 31) + Math.floor(adjusted) * 86_400_000
  const d = new Date(ms)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

function datePartsToExcelSerial(year: number, month: number, day: number): number {
  const utc = Date.UTC(year, month - 1, day)
  const base = Date.UTC(1899, 11, 31)
  const days = Math.floor((utc - base) / 86_400_000)
  return days >= 60 ? days + 1 : days
}

function normalizeSsfFormat(fmt: string): string {
  // Quote unescaped non-ASCII literals (such as bare `¥`, `￥`, `£`, `₩`, `₹`, or CJK units)
  // outside `"..."` and `[...]` so SheetJS `SSF.format` accepts formats like `¥#,##0`.
  let out = ''
  let inQuotes = false
  let inBracket = false
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i]!
    if (ch === '\\' && !inQuotes && !inBracket && i + 1 < fmt.length) {
      out += ch + fmt[i + 1]!
      i++
      continue
    }
    if (ch === '"' && !inBracket) {
      inQuotes = !inQuotes
      out += ch
      continue
    }
    if (!inQuotes) {
      if (ch === '[') {
        inBracket = true
        out += ch
        continue
      }
      if (ch === ']' && inBracket) {
        inBracket = false
        out += ch
        continue
      }
    }
    if (!inQuotes && !inBracket && ch.charCodeAt(0) > 0x7f) {
      out += `"${ch}"`
      continue
    }
    out += ch
  }
  return out
}

function formatNumberValue(value: number, format: string | undefined): string {
  if (!Number.isFinite(value)) return '#NUM!'
  const fmt = format?.trim()
  if (fmt && fmt !== 'General') {
    try {
      return XLSX.SSF.format(normalizeSsfFormat(fmt), value)
    } catch {
      // Fall through to plain numeric formatting if a custom format is unsupported by SSF.
    }
  }
  // Whole numbers stay in full: order numbers and barcodes have more digits than rounding keeps.
  return String(Number.isInteger(value) ? value : excelNumberSig(value))
}

function formatCellValue(
  value: CellValue,
  style: CellStyle,
): {
  display: string
  kind: 'text' | 'number' | 'signal'
} {
  if (value === null) return { display: '', kind: 'text' }
  if (typeof value === 'boolean') return { display: value ? 'TRUE' : 'FALSE', kind: 'signal' }
  if (typeof value === 'number') {
    return { display: formatNumberValue(value, style.format), kind: 'number' }
  }
  return {
    display: value,
    kind: value.startsWith('#') ? 'signal' : 'text',
  }
}

function toNumber(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value === null) return 0
  const trimmed = value.trim()
  if (!trimmed) return 0
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function toText(value: CellValue): string {
  if (value === null) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return String(excelNumberSig(value))
  return String(value)
}

function toBoolean(value: CellValue): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (value === null) return false
  const upper = value.trim().toUpperCase()
  if (upper === 'TRUE') return true
  if (upper === 'FALSE') return false
  return null
}

function excelTypeRank(v: Exclude<CellValue, null>): number {
  if (typeof v === 'number') return 0
  if (typeof v === 'string') return 1
  return 2
}

/**
 * Compares two cell values using Excel's comparison rules: blank (`null`) coerces to `0` against a
 * number, `""` against a string, and `FALSE` against a boolean; cross-type ordering is
 * number < text < boolean.
 */
function compareValues(a: CellValue, b: CellValue): number {
  if (a === null && b === null) return 0
  if (a === null) {
    if (typeof b === 'number') return 0 - excelNumberSig(b)
    if (typeof b === 'string') {
      const sb = b.toLowerCase()
      return '' < sb ? -1 : '' > sb ? 1 : 0
    }
    return b ? -1 : 0
  }
  if (b === null) return -compareValues(b, a)
  if (typeof a === 'number' && typeof b === 'number') {
    return excelNumberSig(a) - excelNumberSig(b)
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const sa = a.toLowerCase()
    const sb = b.toLowerCase()
    return sa < sb ? -1 : sa > sb ? 1 : 0
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return excelTypeRank(a) - excelTypeRank(b)
}

function hasExcelWildcard(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '~' && i + 1 < pattern.length) {
      i++
      continue
    }
    if (ch === '*' || ch === '?') return true
  }
  return false
}

function excelWildcardMatch(text: string, pattern: string): boolean {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '~' && i + 1 < pattern.length) {
      const next = pattern[++i]!
      re += next.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    } else if (ch === '*') {
      re += '[\\s\\S]*'
    } else if (ch === '?') {
      re += '[\\s\\S]'
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  re += '$'
  return new RegExp(re, 'i').test(text)
}

function matchesExactExcelValue(value: CellValue, target: CellValue): boolean {
  if (typeof target === 'string' && (hasExcelWildcard(target) || target.includes('~'))) {
    return typeof value === 'string' && excelWildcardMatch(value, target)
  }
  if (value === null || target === null) return value === target
  if (typeof value !== typeof target) return false
  return compareValues(value, target) === 0
}

function matchesCriteria(value: CellValue, criteria: CellValue): boolean {
  if (typeof criteria === 'number') {
    if (typeof value === 'number') return value === criteria
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.trim())
      return Number.isFinite(parsed) && parsed === criteria
    }
    return false
  }
  if (typeof criteria === 'boolean') {
    return typeof value === 'boolean' && value === criteria
  }
  const text = toText(criteria)
  const opMatch = /^(<=|>=|<>|!=|=|<|>)(.*)$/.exec(text)
  if (opMatch) {
    const op = opMatch[1]!
    const rhsRaw = opMatch[2]!
    if (op === '=' || op === '<>' || op === '!=') {
      const wantEqual = op === '='
      if (rhsRaw === '') {
        const isBlank = value === null || value === ''
        return wantEqual ? isBlank : !isBlank
      }
      if (hasExcelWildcard(rhsRaw) || rhsRaw.includes('~')) {
        const matched = typeof value === 'string' && excelWildcardMatch(value, rhsRaw)
        return wantEqual ? matched : !matched
      }
      const rhsNum = Number(rhsRaw.trim())
      const isNum = rhsRaw.trim() !== '' && Number.isFinite(rhsNum)
      let matched = false
      if (isNum) {
        matched =
          (typeof value === 'number' && value === rhsNum) ||
          (typeof value === 'string' && value.trim() !== '' && Number(value.trim()) === rhsNum)
      } else if (typeof value === 'string') {
        matched = value.toLowerCase() === rhsRaw.toLowerCase()
      }
      return wantEqual ? matched : !matched
    }
    if (value === null) return false
    const rhsNum = Number(rhsRaw.trim())
    const isNum = rhsRaw.trim() !== '' && Number.isFinite(rhsNum)
    if (isNum) {
      if (typeof value !== 'number') return false
      const cmp = value - rhsNum
      return op === '<' ? cmp < 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0 : cmp >= 0
    }
    if (typeof value !== 'string') return false
    const cmp = compareValues(value, rhsRaw)
    return op === '<' ? cmp < 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0 : cmp >= 0
  }
  if (text === '') return value === null || value === ''
  if (hasExcelWildcard(text) || text.includes('~')) {
    return typeof value === 'string' && excelWildcardMatch(value, text)
  }
  const textNum = Number(text.trim())
  if (text.trim() !== '' && Number.isFinite(textNum) && typeof value === 'number') {
    return value === textNum
  }
  return typeof value === 'string' && value.toLowerCase() === text.toLowerCase()
}

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: string }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' }
  | { kind: 'colon' }
  | { kind: 'bang' }

function tokenizeFormula(src: string): Token[] | null {
  const tokens: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '"') {
      i++
      let text = ''
      while (i < src.length) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            text += '"'
            i += 2
            continue
          }
          i++
          break
        }
        text += src[i++]
      }
      tokens.push({ kind: 'str', value: text })
      continue
    }
    if (ch === "'") {
      // Quoted sheet name before `!`, e.g. `'Sheet 2'!A1`
      i++
      let name = ''
      while (i < src.length) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            name += "'"
            i += 2
            continue
          }
          i++
          break
        }
        name += src[i++]
      }
      tokens.push({ kind: 'ident', value: name })
      continue
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(src[i + 1] ?? ''))) {
      let end = i
      while (end < src.length && /[\d.]/.test(src[end]!)) end++
      if ((src[end] === 'e' || src[end] === 'E') && /[+-]?\d/.test(src.slice(end + 1))) {
        end++
        if (src[end] === '+' || src[end] === '-') end++
        while (end < src.length && /\d/.test(src[end]!)) end++
      }
      const n = Number(src.slice(i, end))
      if (!Number.isFinite(n)) return null
      tokens.push({ kind: 'num', value: n })
      i = end
      continue
    }
    const two = src.slice(i, i + 2)
    if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
      tokens.push({ kind: 'op', value: two })
      i += 2
      continue
    }
    if ('+-*/^&=%<>'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch })
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma' })
      i++
      continue
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon' })
      i++
      continue
    }
    if (ch === '!') {
      tokens.push({ kind: 'bang' })
      i++
      continue
    }
    if (/[$A-Za-z_\u4e00-\u9fff]/.test(ch)) {
      let end = i + 1
      while (end < src.length && /[$A-Za-z0-9_.\u4e00-\u9fff]/.test(src[end]!)) end++
      tokens.push({ kind: 'ident', value: src.slice(i, end) })
      i = end
      continue
    }
    return null
  }
  return tokens
}

interface RefValue {
  kind: 'range'
  sheetIdx: number
  r1: number
  c1: number
  r2: number
  c2: number
}

type ExprValue = CellValue | RefValue

function isRef(v: ExprValue): v is RefValue {
  return typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'range'
}

function parseCellToken(ident: string): { row: number; col: number } | null {
  const cleaned = ident.replace(/\$/g, '')
  return parseCell(cleaned)
}

interface WorkbookEvaluator {
  sheetByName: Map<string, number>
  resolvedBySheet: Map<string, ResolvedCell>[]
  sheetBounds: Array<{ maxRow: number; maxCol: number }>
  cache: Map<string, EvalOutcome>
  visiting: Set<string>
  evalCell(sheetIdx: number, row: number, col: number): EvalOutcome
}

function createWorkbookEvaluator(book: Workbook): WorkbookEvaluator {
  const sheetByName = new Map<string, number>()
  const resolvedBySheet: Map<string, ResolvedCell>[] = book.sheets.map((sheet, idx) => {
    sheetByName.set(sheet.name.toLowerCase(), idx)
    const map = new Map<string, ResolvedCell>()
    for (const cell of resolveCells(book, sheet)) {
      map.set(`${cell.row}:${cell.col}`, cell)
    }
    return map
  })

  const sheetBounds = resolvedBySheet.map((map) => {
    let maxRow = -1
    let maxCol = -1
    for (const cell of map.values()) {
      if (cell.row > maxRow) maxRow = cell.row
      if (cell.col > maxCol) maxCol = cell.col
    }
    return { maxRow, maxCol }
  })

  const cache = new Map<string, EvalOutcome>()
  const visiting = new Set<string>()

  const evaluator: WorkbookEvaluator = {
    sheetByName,
    resolvedBySheet,
    sheetBounds,
    cache,
    visiting,
    evalCell(sheetIdx: number, row: number, col: number): EvalOutcome {
      const key = `${sheetIdx}:${row}:${col}`
      const cached = cache.get(key)
      if (cached) return cached
      const cell = resolvedBySheet[sheetIdx]?.get(`${row}:${col}`)
      if (!cell) return { ok: true, value: null }
      if (!cell.formula) {
        const res: EvalOutcome = { ok: true, value: cell.value }
        cache.set(key, res)
        return res
      }
      if (cell.value !== null) {
        const res: EvalOutcome = { ok: true, value: cell.value }
        cache.set(key, res)
        return res
      }
      if (visiting.has(key)) return { ok: false }
      visiting.add(key)
      try {
        const res = evalFormulaText(evaluator, sheetIdx, cell.formula)
        cache.set(key, res)
        return res
      } finally {
        visiting.delete(key)
      }
    },
  }
  return evaluator
}

function evalFormulaText(
  evaluator: WorkbookEvaluator,
  currentSheetIdx: number,
  formula: string,
): EvalOutcome {
  const body = formula.startsWith('=') ? formula.slice(1).trim() : formula.trim()
  if (!body) return { ok: true, value: '' }
  const tokens = tokenizeFormula(body)
  if (!tokens || tokens.length === 0) return { ok: false }

  let pos = 0
  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  const toScalar = (v: ExprValue): EvalOutcome => {
    if (!isRef(v)) return { ok: true, value: v }
    return evaluator.evalCell(v.sheetIdx, v.r1, v.c1)
  }

  const clampRange = (range: RefValue) => {
    const bounds = evaluator.sheetBounds[range.sheetIdx] ?? { maxRow: -1, maxCol: -1 }
    const rMin = Math.min(range.r1, range.r2)
    const rawRMax = Math.max(range.r1, range.r2)
    const cMin = Math.min(range.c1, range.c2)
    const rawCMax = Math.max(range.c1, range.c2)
    const rawCells = (rawRMax - rMin + 1) * (rawCMax - cMin + 1)
    // Only trim trailing empty cells beyond the sheet's true populated bounds when the raw range
    // exceeds `MAX_RANGE_CELLS`. Never truncate populated rows or columns.
    if (rawCells <= MAX_RANGE_CELLS) {
      return { rMin, rMax: rawRMax, cMin, cMax: rawCMax, clamped: false }
    }
    const rMax = Math.min(rawRMax, bounds.maxRow)
    const cMax = Math.min(rawCMax, bounds.maxCol)
    const clamped = rMax < rawRMax || cMax < rawCMax
    return { rMin, rMax, cMin, cMax, clamped }
  }

  const expandArgs = (
    args: ExprValue[],
  ): { ok: true; values: CellValue[]; clamped: boolean } | { ok: false } => {
    const out: CellValue[] = []
    let anyClamped = false
    for (const arg of args) {
      if (isRef(arg)) {
        const { rMin, rMax, cMin, cMax, clamped } = clampRange(arg)
        if (clamped) anyClamped = true
        if (rMax < rMin || cMax < cMin) continue
        if ((rMax - rMin + 1) * (cMax - cMin + 1) + out.length > MAX_RANGE_CELLS) {
          return { ok: false }
        }
        for (let r = rMin; r <= rMax; r++) {
          for (let c = cMin; c <= cMax; c++) {
            const cellRes = evaluator.evalCell(arg.sheetIdx, r, c)
            if (!cellRes.ok) return { ok: false }
            out.push(cellRes.value)
          }
        }
      } else {
        out.push(arg)
      }
    }
    return { ok: true, values: out, clamped: anyClamped }
  }

  const evalFunction = (name: string, args: ExprValue[]): EvalOutcome => {
    const fn = name.toUpperCase()
    if (fn === 'IF') {
      if (args.length < 2 || args.length > 3) return { ok: false }
      const condRes = toScalar(args[0]!)
      if (!condRes.ok) return { ok: false }
      if (isErrorValue(condRes.value)) return { ok: true, value: condRes.value }
      const flag = toBoolean(condRes.value)
      if (flag === null) return { ok: true, value: '#VALUE!' }
      if (flag) return toScalar(args[1]!)
      return args.length === 3 ? toScalar(args[2]!) : { ok: true, value: false }
    }
    if (fn === 'IFS') {
      if (args.length < 2 || args.length % 2 !== 0) return { ok: false }
      for (let i = 0; i < args.length; i += 2) {
        const condRes = toScalar(args[i]!)
        if (!condRes.ok) return { ok: false }
        if (isErrorValue(condRes.value)) return { ok: true, value: condRes.value }
        if (toBoolean(condRes.value) === true) return toScalar(args[i + 1]!)
      }
      return { ok: true, value: '#N/A' }
    }
    if (fn === 'IFERROR' || fn === 'IFNA') {
      if (args.length !== 2) return { ok: false }
      const primary = toScalar(args[0]!)
      // Never swallow an unsupported/uncalculated formula as if it were an Excel error.
      if (!primary.ok) return { ok: false }
      if (isErrorValue(primary.value)) {
        if (fn === 'IFERROR' || primary.value === '#N/A') return toScalar(args[1]!)
      }
      return primary
    }
    if (fn === 'SUM') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      let total = 0
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
        if (typeof v === 'number') total += v
      }
      return { ok: true, value: total }
    }
    if (fn === 'AVERAGE' || fn === 'AVG') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      let total = 0
      let count = 0
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
        if (typeof v === 'number') {
          total += v
          count++
        }
      }
      return count === 0 ? { ok: true, value: '#DIV/0!' } : { ok: true, value: total / count }
    }
    if (fn === 'MIN' || fn === 'MAX') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
      }
      const nums = exp.values.filter((v): v is number => typeof v === 'number')
      if (nums.length === 0) return { ok: true, value: 0 }
      return { ok: true, value: fn === 'MIN' ? Math.min(...nums) : Math.max(...nums) }
    }
    if (fn === 'COUNT') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      return { ok: true, value: exp.values.filter((v) => typeof v === 'number').length }
    }
    if (fn === 'COUNTA') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      return { ok: true, value: exp.values.filter((v) => v !== null && v !== '').length }
    }
    if (fn === 'COUNTBLANK') {
      const exp = expandArgs(args)
      if (!exp.ok || exp.clamped) return { ok: false }
      return { ok: true, value: exp.values.filter((v) => v === null || v === '').length }
    }
    if (fn === 'PRODUCT') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
      }
      const nums = exp.values.filter((v): v is number => typeof v === 'number')
      if (nums.length === 0) return { ok: true, value: 0 }
      return { ok: true, value: nums.reduce((acc, n) => acc * n, 1) }
    }
    if (fn === 'ROUND' || fn === 'ROUNDUP' || fn === 'ROUNDDOWN') {
      if (args.length < 1 || args.length > 2) return { ok: false }
      const numRes = toScalar(args[0]!)
      const digRes = args[1] !== undefined ? toScalar(args[1]) : { ok: true as const, value: 0 }
      if (!numRes.ok || !digRes.ok) return { ok: false }
      if (isErrorValue(numRes.value)) return { ok: true, value: numRes.value }
      if (isErrorValue(digRes.value)) return { ok: true, value: digRes.value }
      const n = toNumber(numRes.value)
      const d = toNumber(digRes.value)
      if (n === null || d === null) return { ok: true, value: '#VALUE!' }
      const mode = fn === 'ROUND' ? 'nearest' : fn === 'ROUNDUP' ? 'up' : 'down'
      return { ok: true, value: excelRound(n, d, mode) }
    }
    if (fn === 'ABS' || fn === 'INT' || fn === 'SQRT') {
      if (args.length !== 1) return { ok: false }
      const res = toScalar(args[0]!)
      if (!res.ok) return { ok: false }
      if (isErrorValue(res.value)) return { ok: true, value: res.value }
      const n = toNumber(res.value)
      if (n === null) return { ok: true, value: '#VALUE!' }
      if (fn === 'ABS') return { ok: true, value: Math.abs(n) }
      if (fn === 'INT') return { ok: true, value: Math.floor(n) }
      return n < 0 ? { ok: true, value: '#NUM!' } : { ok: true, value: Math.sqrt(n) }
    }
    if (fn === 'MOD' || fn === 'POWER') {
      if (args.length !== 2) return { ok: false }
      const a = toScalar(args[0]!)
      const b = toScalar(args[1]!)
      if (!a.ok || !b.ok) return { ok: false }
      if (isErrorValue(a.value)) return { ok: true, value: a.value }
      if (isErrorValue(b.value)) return { ok: true, value: b.value }
      const na = toNumber(a.value)
      const nb = toNumber(b.value)
      if (na === null || nb === null) return { ok: true, value: '#VALUE!' }
      if (fn === 'POWER') return { ok: true, value: na ** nb }
      return nb === 0
        ? { ok: true, value: '#DIV/0!' }
        : { ok: true, value: na - nb * Math.floor(na / nb) }
    }
    if (fn === 'AND' || fn === 'OR') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      const flags: boolean[] = []
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
        if (v === null || v === '') continue
        const b = toBoolean(v)
        if (b !== null) flags.push(b)
      }
      if (flags.length === 0) return { ok: false }
      return { ok: true, value: fn === 'AND' ? flags.every(Boolean) : flags.some(Boolean) }
    }
    if (fn === 'NOT') {
      if (args.length !== 1) return { ok: false }
      const res = toScalar(args[0]!)
      if (!res.ok) return { ok: false }
      if (isErrorValue(res.value)) return { ok: true, value: res.value }
      const b = toBoolean(res.value)
      return b === null ? { ok: true, value: '#VALUE!' } : { ok: true, value: !b }
    }
    if (fn === 'SUMIF' || fn === 'COUNTIF' || fn === 'AVERAGEIF') {
      if (args.length < 2 || !isRef(args[0]!)) return { ok: false }
      const rangeVals = expandArgs([args[0]!])
      const critRes = toScalar(args[1]!)
      if (!rangeVals.ok || !critRes.ok) return { ok: false }
      if (isErrorValue(critRes.value)) return { ok: true, value: critRes.value }
      // Fail closed on criteria comparing against dates written as text (Excel coerces those to
      // locale-dependent date serials rather than comparing strings).
      if (
        typeof critRes.value === 'string' &&
        /^(?:<=|>=|<>|!=|=|<|>)?\s*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})$/.test(
          critRes.value.trim(),
        )
      ) {
        return { ok: false }
      }
      const sumVals =
        fn !== 'COUNTIF' && args[2] && isRef(args[2]) ? expandArgs([args[2]]) : rangeVals
      if (!sumVals.ok) return { ok: false }
      // Never silently miscount when trailing empty cells were trimmed and match the criteria
      // (or when range & sumRange trimmed to different lengths across sheets).
      if ((rangeVals.clamped || sumVals.clamped) && matchesCriteria(null, critRes.value)) {
        return { ok: false }
      }
      if (
        sumVals !== rangeVals &&
        (rangeVals.clamped !== sumVals.clamped ||
          (rangeVals.clamped && rangeVals.values.length !== sumVals.values.length))
      ) {
        return { ok: false }
      }
      let total = 0
      let count = 0
      for (let i = 0; i < rangeVals.values.length; i++) {
        if (!matchesCriteria(rangeVals.values[i]!, critRes.value)) continue
        if (fn === 'COUNTIF') {
          count++
        } else {
          const val = sumVals.values[i]
          if (val !== undefined && isErrorValue(val)) return { ok: true, value: val }
          if (typeof val === 'number') {
            total += val
            count++
          }
        }
      }
      if (fn === 'COUNTIF') return { ok: true, value: count }
      if (fn === 'SUMIF') return { ok: true, value: total }
      return count === 0 ? { ok: true, value: '#DIV/0!' } : { ok: true, value: total / count }
    }
    if (fn === 'CONCAT' || fn === 'CONCATENATE') {
      const exp = expandArgs(args)
      if (!exp.ok) return { ok: false }
      for (const v of exp.values) {
        if (isErrorValue(v)) return { ok: true, value: v }
      }
      return { ok: true, value: exp.values.map(toText).join('') }
    }
    if (fn === 'LEN' || fn === 'TRIM' || fn === 'UPPER' || fn === 'LOWER') {
      if (args.length !== 1) return { ok: false }
      const res = toScalar(args[0]!)
      if (!res.ok) return { ok: false }
      if (isErrorValue(res.value)) return { ok: true, value: res.value }
      const text = toText(res.value)
      if (fn === 'LEN') return { ok: true, value: text.length }
      if (fn === 'TRIM') return { ok: true, value: text.replace(/\s+/g, ' ').trim() }
      if (fn === 'UPPER') return { ok: true, value: text.toUpperCase() }
      return { ok: true, value: text.toLowerCase() }
    }
    if (fn === 'LEFT' || fn === 'RIGHT') {
      if (args.length < 1 || args.length > 2) return { ok: false }
      const sRes = toScalar(args[0]!)
      const nRes = args[1] !== undefined ? toScalar(args[1]) : { ok: true as const, value: 1 }
      if (!sRes.ok || !nRes.ok) return { ok: false }
      if (isErrorValue(sRes.value)) return { ok: true, value: sRes.value }
      if (isErrorValue(nRes.value)) return { ok: true, value: nRes.value }
      const text = toText(sRes.value)
      const rawCount = toNumber(nRes.value)
      if (rawCount === null) return { ok: true, value: '#VALUE!' }
      const count = Math.trunc(rawCount)
      if (count < 0) return { ok: true, value: '#VALUE!' }
      if (count === 0) return { ok: true, value: '' }
      return { ok: true, value: fn === 'LEFT' ? text.slice(0, count) : text.slice(-count) }
    }
    if (fn === 'TEXT') {
      if (args.length !== 2) return { ok: false }
      const vRes = toScalar(args[0]!)
      const fRes = toScalar(args[1]!)
      if (!vRes.ok || !fRes.ok) return { ok: false }
      const n = toNumber(vRes.value)
      if (n === null) return { ok: true, value: toText(vRes.value) }
      return { ok: true, value: formatNumberValue(n, toText(fRes.value)) }
    }
    if (fn === 'VALUE') {
      if (args.length !== 1) return { ok: false }
      const res = toScalar(args[0]!)
      if (!res.ok) return { ok: false }
      const n = toNumber(res.value)
      return n === null ? { ok: true, value: '#VALUE!' } : { ok: true, value: n }
    }
    if (fn === 'DATE') {
      if (args.length !== 3) return { ok: false }
      const y = toScalar(args[0]!)
      const m = toScalar(args[1]!)
      const d = toScalar(args[2]!)
      if (!y.ok || !m.ok || !d.ok) return { ok: false }
      const yn = toNumber(y.value)
      const mn = toNumber(m.value)
      const dn = toNumber(d.value)
      if (yn === null || mn === null || dn === null) return { ok: false }
      return { ok: true, value: datePartsToExcelSerial(yn, mn, dn) }
    }
    if (fn === 'YEAR' || fn === 'MONTH' || fn === 'DAY') {
      if (args.length !== 1) return { ok: false }
      const res = toScalar(args[0]!)
      if (!res.ok) return { ok: false }
      const n = toNumber(res.value)
      if (n === null) return { ok: false }
      const parts = excelSerialToDateParts(n)
      return {
        ok: true,
        value: fn === 'YEAR' ? parts.year : fn === 'MONTH' ? parts.month : parts.day,
      }
    }
    if (fn === 'TODAY' || fn === 'NOW') {
      const now = new Date()
      const serial = datePartsToExcelSerial(now.getFullYear(), now.getMonth() + 1, now.getDate())
      return { ok: true, value: serial }
    }
    if (fn === 'VLOOKUP') {
      if (args.length < 3 || args.length > 4 || !isRef(args[1]!)) return { ok: false }
      const needleRes = toScalar(args[0]!)
      const colIdxRes = toScalar(args[2]!)
      const approxRes =
        args[3] !== undefined ? toScalar(args[3]) : { ok: true as const, value: true }
      if (!needleRes.ok || !colIdxRes.ok || !approxRes.ok) return { ok: false }
      if (isErrorValue(needleRes.value)) return { ok: true, value: needleRes.value }
      if (isErrorValue(colIdxRes.value)) return { ok: true, value: colIdxRes.value }
      if (isErrorValue(approxRes.value)) return { ok: true, value: approxRes.value }
      const colNum = toNumber(colIdxRes.value)
      if (colNum === null) return { ok: true, value: '#VALUE!' }
      const colOffset = Math.trunc(colNum) - 1
      const approx = toBoolean(approxRes.value)
      if (approx === null) return { ok: true, value: '#VALUE!' }
      const range = args[1]!
      const bounds = evaluator.sheetBounds[range.sheetIdx] ?? { maxRow: -1, maxCol: -1 }
      const rMin = Math.min(range.r1, range.r2)
      const rawRMax = Math.max(range.r1, range.r2)
      const cMin = Math.min(range.c1, range.c2)
      const rawCMax = Math.max(range.c1, range.c2)
      if (colOffset < 0) return { ok: true, value: '#VALUE!' }
      if (cMin + colOffset > rawCMax) return { ok: true, value: '#REF!' }
      const rMax = rawRMax - rMin + 1 > MAX_RANGE_CELLS ? Math.min(rawRMax, bounds.maxRow) : rawRMax
      const clampedRows = rMax < rawRMax
      if (rMax >= rMin && rMax - rMin + 1 > MAX_RANGE_CELLS) return { ok: false }

      if (!approx) {
        for (let r = rMin; r <= rMax; r++) {
          const keyCell = evaluator.evalCell(range.sheetIdx, r, cMin)
          if (!keyCell.ok) return { ok: false }
          if (matchesExactExcelValue(keyCell.value, needleRes.value)) {
            return evaluator.evalCell(range.sheetIdx, r, cMin + colOffset)
          }
        }
        if (clampedRows && matchesExactExcelValue(null, needleRes.value)) return { ok: false }
        return { ok: true, value: '#N/A' }
      }

      // Approximate match (sorted ascending): largest same-type key <= needle.
      // Fail closed if the same-type keys are not monotonically non-decreasing.
      let bestRow = -1
      let prevKey: Exclude<CellValue, null> | undefined
      for (let r = rMin; r <= rMax; r++) {
        const keyCell = evaluator.evalCell(range.sheetIdx, r, cMin)
        if (!keyCell.ok) return { ok: false }
        const key = keyCell.value
        if (key === null || typeof key !== typeof needleRes.value) continue
        if (prevKey !== undefined && compareValues(key, prevKey) < 0) return { ok: false }
        prevKey = key
        if (compareValues(key, needleRes.value) <= 0) bestRow = r
      }
      if (bestRow >= 0) return evaluator.evalCell(range.sheetIdx, bestRow, cMin + colOffset)
      return { ok: true, value: '#N/A' }
    }
    if (fn === 'INDEX') {
      if (args.length < 2 || args.length > 3 || !isRef(args[0]!)) return { ok: false }
      const rRes = toScalar(args[1]!)
      const cRes = args[2] !== undefined ? toScalar(args[2]) : { ok: true as const, value: 1 }
      if (!rRes.ok || !cRes.ok) return { ok: false }
      if (isErrorValue(rRes.value)) return { ok: true, value: rRes.value }
      if (isErrorValue(cRes.value)) return { ok: true, value: cRes.value }
      const rOff = Math.trunc(toNumber(rRes.value) ?? 0) - 1
      const cOff = Math.trunc(toNumber(cRes.value) ?? 0) - 1
      const range = args[0]!
      const row = Math.min(range.r1, range.r2) + rOff
      const col = Math.min(range.c1, range.c2) + cOff
      return evaluator.evalCell(range.sheetIdx, row, col)
    }
    if (fn === 'MATCH') {
      if (args.length < 2 || args.length > 3 || !isRef(args[1]!)) return { ok: false }
      const needleRes = toScalar(args[0]!)
      const mtRes = args[2] !== undefined ? toScalar(args[2]) : { ok: true as const, value: 1 }
      if (!needleRes.ok || !mtRes.ok) return { ok: false }
      if (isErrorValue(needleRes.value)) return { ok: true, value: needleRes.value }
      if (isErrorValue(mtRes.value)) return { ok: true, value: mtRes.value }
      const matchType = toNumber(mtRes.value)
      if (matchType === null) return { ok: true, value: '#VALUE!' }
      const ref = args[1]!
      if (ref.r1 !== ref.r2 && ref.c1 !== ref.c2) return { ok: true, value: '#N/A' }
      const vals = expandArgs([ref])
      if (!vals.ok) return { ok: false }

      if (matchType === 0) {
        const idx = vals.values.findIndex((v) => matchesExactExcelValue(v, needleRes.value))
        if (idx >= 0) return { ok: true, value: idx + 1 }
        if (vals.clamped && matchesExactExcelValue(null, needleRes.value)) return { ok: false }
        return { ok: true, value: '#N/A' }
      }

      const ascending = matchType > 0
      let bestIdx = -1
      let prevKey: Exclude<CellValue, null> | undefined
      for (let i = 0; i < vals.values.length; i++) {
        const v = vals.values[i]!
        if (v === null || typeof v !== typeof needleRes.value) continue
        if (prevKey !== undefined) {
          const orderCmp = compareValues(v, prevKey)
          if (ascending ? orderCmp < 0 : orderCmp > 0) return { ok: false }
        }
        prevKey = v
        const cmp = compareValues(v, needleRes.value)
        if (ascending ? cmp <= 0 : cmp >= 0) bestIdx = i
      }
      return bestIdx >= 0 ? { ok: true, value: bestIdx + 1 } : { ok: true, value: '#N/A' }
    }
    return { ok: false }
  }

  const parseExpr = (): { ok: true; value: ExprValue } | { ok: false } => parseCompare()

  const parseCompare = (): { ok: true; value: ExprValue } | { ok: false } => {
    let left = parseConcat()
    if (!left.ok) return left
    while (true) {
      const next = peek()
      if (
        !next ||
        next.kind !== 'op' ||
        !['=', '<>', '!=', '<', '<=', '>', '>='].includes(next.value)
      ) {
        break
      }
      const op = (consume() as { kind: 'op'; value: string }).value
      const right = parseConcat()
      if (!right.ok) return right
      const lv = toScalar(left.value)
      const rv = toScalar(right.value)
      if (!lv.ok || !rv.ok) return { ok: false }
      if (isErrorValue(lv.value)) return { ok: true, value: lv.value }
      if (isErrorValue(rv.value)) return { ok: true, value: rv.value }
      const cmp = compareValues(lv.value, rv.value)
      const bool =
        op === '='
          ? cmp === 0
          : op === '<>' || op === '!='
            ? cmp !== 0
            : op === '<'
              ? cmp < 0
              : op === '<='
                ? cmp <= 0
                : op === '>'
                  ? cmp > 0
                  : cmp >= 0
      left = { ok: true, value: bool }
    }
    return left
  }

  const parseConcat = (): { ok: true; value: ExprValue } | { ok: false } => {
    let left = parseAddSub()
    if (!left.ok) return left
    while (peek()?.kind === 'op' && (peek() as { value: string }).value === '&') {
      consume()
      const right = parseAddSub()
      if (!right.ok) return right
      const lv = toScalar(left.value)
      const rv = toScalar(right.value)
      if (!lv.ok || !rv.ok) return { ok: false }
      if (isErrorValue(lv.value)) return { ok: true, value: lv.value }
      if (isErrorValue(rv.value)) return { ok: true, value: rv.value }
      left = { ok: true, value: toText(lv.value) + toText(rv.value) }
    }
    return left
  }

  const parseAddSub = (): { ok: true; value: ExprValue } | { ok: false } => {
    let left = parseMulDiv()
    if (!left.ok) return left
    while (peek()?.kind === 'op' && ['+', '-'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { kind: 'op'; value: string }).value
      const right = parseMulDiv()
      if (!right.ok) return right
      const lv = toScalar(left.value)
      const rv = toScalar(right.value)
      if (!lv.ok || !rv.ok) return { ok: false }
      if (isErrorValue(lv.value)) return { ok: true, value: lv.value }
      if (isErrorValue(rv.value)) return { ok: true, value: rv.value }
      const ln = toNumber(lv.value)
      const rn = toNumber(rv.value)
      if (ln === null || rn === null) return { ok: true, value: '#VALUE!' }
      left = { ok: true, value: op === '+' ? ln + rn : ln - rn }
    }
    return left
  }

  const parseMulDiv = (): { ok: true; value: ExprValue } | { ok: false } => {
    let left = parsePow()
    if (!left.ok) return left
    while (peek()?.kind === 'op' && ['*', '/'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { kind: 'op'; value: string }).value
      const right = parsePow()
      if (!right.ok) return right
      const lv = toScalar(left.value)
      const rv = toScalar(right.value)
      if (!lv.ok || !rv.ok) return { ok: false }
      if (isErrorValue(lv.value)) return { ok: true, value: lv.value }
      if (isErrorValue(rv.value)) return { ok: true, value: rv.value }
      const ln = toNumber(lv.value)
      const rn = toNumber(rv.value)
      if (ln === null || rn === null) return { ok: true, value: '#VALUE!' }
      if (op === '/' && rn === 0) return { ok: true, value: '#DIV/0!' }
      left = { ok: true, value: op === '*' ? ln * rn : ln / rn }
    }
    return left
  }

  const parsePow = (): { ok: true; value: ExprValue } | { ok: false } => {
    let left = parseUnary()
    if (!left.ok) return left
    // Excel evaluates `^` left-associatively: `2^3^2` === `(2^3)^2` === `64`.
    while (peek()?.kind === 'op' && (peek() as { value: string }).value === '^') {
      consume()
      const right = parseUnary()
      if (!right.ok) return right
      const lv = toScalar(left.value)
      const rv = toScalar(right.value)
      if (!lv.ok || !rv.ok) return { ok: false }
      if (isErrorValue(lv.value)) return { ok: true, value: lv.value }
      if (isErrorValue(rv.value)) return { ok: true, value: rv.value }
      const ln = toNumber(lv.value)
      const rn = toNumber(rv.value)
      if (ln === null || rn === null) return { ok: true, value: '#VALUE!' }
      left = { ok: true, value: ln ** rn }
    }
    return left
  }

  const parseUnary = (): { ok: true; value: ExprValue } | { ok: false } => {
    if (peek()?.kind === 'op' && ['+', '-'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { kind: 'op'; value: string }).value
      const inner = parseUnary()
      if (!inner.ok) return inner
      const scalar = toScalar(inner.value)
      if (!scalar.ok) return scalar
      if (isErrorValue(scalar.value)) return { ok: true, value: scalar.value }
      const n = toNumber(scalar.value)
      if (n === null) return { ok: true, value: '#VALUE!' }
      return { ok: true, value: op === '-' ? -n : n }
    }
    let val = parsePrimary()
    if (!val.ok) return val
    while (peek()?.kind === 'op' && (peek() as { value: string }).value === '%') {
      consume()
      const scalar = toScalar(val.value)
      if (!scalar.ok) return scalar
      if (isErrorValue(scalar.value)) return { ok: true, value: scalar.value }
      const n = toNumber(scalar.value)
      if (n === null) return { ok: true, value: '#VALUE!' }
      val = { ok: true, value: n / 100 }
    }
    return val
  }

  const parsePrimary = (): { ok: true; value: ExprValue } | { ok: false } => {
    const tok = peek()
    if (!tok) return { ok: false }
    if (tok.kind === 'num') {
      consume()
      return { ok: true, value: tok.value }
    }
    if (tok.kind === 'str') {
      consume()
      return { ok: true, value: tok.value }
    }
    if (tok.kind === 'lparen') {
      consume()
      const inner = parseExpr()
      if (!inner.ok || peek()?.kind !== 'rparen') return { ok: false }
      consume()
      return inner
    }
    if (tok.kind === 'ident') {
      consume()
      const upper = tok.value.toUpperCase()
      if (peek()?.kind === 'lparen') {
        consume()
        const args: ExprValue[] = []
        if (peek()?.kind !== 'rparen') {
          while (true) {
            const arg = parseExpr()
            if (!arg.ok) return { ok: false }
            args.push(arg.value)
            if (peek()?.kind === 'comma') {
              consume()
              continue
            }
            break
          }
        }
        if (peek()?.kind !== 'rparen') return { ok: false }
        consume()
        return evalFunction(tok.value, args)
      }

      let sheetIdx = currentSheetIdx
      let refIdent = tok.value
      if (peek()?.kind === 'bang') {
        consume()
        const targetSheet = evaluator.sheetByName.get(tok.value.toLowerCase())
        if (targetSheet === undefined) return { ok: false }
        sheetIdx = targetSheet
        const nextTok = peek()
        if (nextTok?.kind !== 'ident') return { ok: false }
        consume()
        refIdent = nextTok.value
      }

      if (upper === 'TRUE' && sheetIdx === currentSheetIdx && peek()?.kind !== 'colon') {
        return { ok: true, value: true }
      }
      if (upper === 'FALSE' && sheetIdx === currentSheetIdx && peek()?.kind !== 'colon') {
        return { ok: true, value: false }
      }

      const parseColumnToken = (token: string): number | null => {
        const clean = token.replace(/\$/g, '')
        if (!/^[A-Za-z]{1,3}$/.test(clean)) return null
        const idx = columnIndex(clean.toUpperCase())
        return idx >= 0 && idx < 16_384 ? idx : null
      }

      const start = parseCellToken(refIdent)
      if (!start) {
        // Whole-column range such as `B:B`, `A:D`, `$B:$C`, or `Detail!B:B`.
        const c1 = parseColumnToken(refIdent)
        if (c1 !== null && peek()?.kind === 'colon') {
          consume()
          const endTok = peek()
          if (endTok?.kind !== 'ident') return { ok: false }
          consume()
          const c2 = parseColumnToken(endTok.value)
          if (c2 === null) return { ok: false }
          return {
            ok: true,
            value: { kind: 'range', sheetIdx, r1: 0, c1, r2: 1_048_575, c2 },
          }
        }
        return { ok: false }
      }
      if (peek()?.kind === 'colon') {
        consume()
        const endTok = peek()
        if (endTok?.kind !== 'ident') return { ok: false }
        consume()
        const end = parseCellToken(endTok.value)
        if (!end) return { ok: false }
        return {
          ok: true,
          value: {
            kind: 'range',
            sheetIdx,
            r1: start.row,
            c1: start.col,
            r2: end.row,
            c2: end.col,
          },
        }
      }
      return {
        ok: true,
        value: {
          kind: 'range',
          sheetIdx,
          r1: start.row,
          c1: start.col,
          r2: start.row,
          c2: start.col,
        },
      }
    }
    return { ok: false }
  }

  const parsed = parseExpr()
  if (!parsed.ok || pos < tokens.length) return { ok: false }
  return toScalar(parsed.value)
}

/**
 * Evaluates a single sheet of `book` for read-only proxied rendering, computing formulas across
 * sheets, applying Excel number/date formats via `XLSX.SSF.format`, resolving merges and column
 * widths, and building chart datasets from calculated values.
 */
export function evaluateProxiedSheet(book: Workbook, sheetIndex: number): EvaluatedProxiedSheet {
  const sheet = book.sheets[sheetIndex]
  if (!sheet) {
    return {
      maxRow: 0,
      maxCol: 0,
      totalRows: 0,
      totalCols: 0,
      truncatedRows: false,
      truncatedCols: false,
      cellMap: new Map(),
      merges: new Map(),
      covered: new Set(),
      colWidths: new Map(),
      charts: [],
      hasUncalculatedFormulas: false,
    }
  }

  const evaluator = createWorkbookEvaluator(book)
  const resolved = resolveCells(book, sheet)
  const cellMap = new Map<string, EvaluatedProxiedCell>()
  let maxRow = 0
  let maxCol = 0
  let totalRows = 0
  let totalCols = 0
  let hasUncalculatedFormulas = false

  for (const cell of resolved) {
    const row1 = cell.row + 1
    const col0 = cell.col
    totalRows = Math.max(totalRows, row1)
    totalCols = Math.max(totalCols, col0 + 1)
    if (row1 > MAX_ROWS || col0 >= MAX_COLS) continue
    maxRow = Math.max(maxRow, row1)
    maxCol = Math.max(maxCol, col0 + 1)

    let value: CellValue = cell.value
    let uncalculated = false
    if (cell.formula && cell.value === null) {
      const outcome = evaluator.evalCell(sheetIndex, cell.row, cell.col)
      if (outcome.ok) {
        value = outcome.value
      } else {
        uncalculated = true
        hasUncalculatedFormulas = true
      }
    }

    const formatted = uncalculated
      ? { display: '—', kind: 'signal' as const }
      : formatCellValue(value, cell.style)

    cellMap.set(`${row1}:${col0}`, {
      row: row1,
      col: col0,
      value,
      display: formatted.display,
      kind: formatted.kind,
      style: cell.style,
      uncalculated,
    })
  }

  const merges = new Map<string, { rowSpan: number; colSpan: number }>()
  const covered = new Set<string>()
  for (const rangeStr of sheet.merges ?? []) {
    const range = parseRange(rangeStr)
    if (!range) continue
    const r1 = range.r1 + 1
    const r2 = Math.min(range.r2 + 1, MAX_ROWS)
    const c1 = range.c1
    const c2 = Math.min(range.c2, MAX_COLS - 1)
    if (r1 > MAX_ROWS || c1 >= MAX_COLS) continue
    maxRow = Math.max(maxRow, r2)
    maxCol = Math.max(maxCol, c2 + 1)
    merges.set(`${r1}:${c1}`, { rowSpan: r2 - r1 + 1, colSpan: c2 - c1 + 1 })
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (r === r1 && c === c1) continue
        covered.add(`${r}:${c}`)
      }
    }
  }

  const colWidths = new Map<number, number>()
  for (const [letters, width] of Object.entries(sheet.columns ?? {})) {
    const idx = columnIndex(letters)
    if (idx >= 0 && idx < MAX_COLS && Number.isFinite(width) && width > 0) {
      colWidths.set(idx, width)
    }
  }

  const charts: Array<{ chart: SheetChart; data: ChartData }> = []
  for (const chart of sheet.charts ?? []) {
    const data = chartData(
      chart,
      (at) => cellMap.get(`${at.row + 1}:${at.col}`)?.value ?? undefined,
    )
    if (data) charts.push({ chart, data })
  }

  return {
    maxRow,
    maxCol,
    totalRows,
    totalCols,
    truncatedRows: totalRows > MAX_ROWS,
    truncatedCols: totalCols > MAX_COLS,
    cellMap,
    merges,
    covered,
    colWidths,
    charts,
    hasUncalculatedFormulas,
  }
}

export { columnName }
