import { describe, expect, it } from 'vitest'
import { INLINE_FILE_BYTES } from './artifact-files'
import {
  compareWorkbooks,
  compatibleWorkbookText,
  parseWorkbook,
  resolveCells,
  type CellStyle,
  type WorkbookSheet,
  workbookText,
  type CellInput,
  type Workbook,
} from './artifact-sheet'

function book(cells: Record<string, CellInput>): Workbook {
  return { sheets: [{ name: 'Data', cells }] }
}

it('stores oversized literal formulas in a form older readers can open', () => {
  for (const length of [8_193, 32_767]) {
    const input = book({ A1: { v: '=' + 'x'.repeat(length - 1) } })
    for (const text of [workbookText(input), compatibleWorkbookText(JSON.stringify(input))]) {
      const stored: Workbook = JSON.parse(text)
      const cell = stored.sheets[0]!.cells.A1
      if (!cell || typeof cell !== 'object' || typeof cell.v !== 'string') throw new Error(text)
      expect(cell.v.startsWith('=')).toBe(false)
      expect(cell.v.length).toBeLessThanOrEqual(32_767)
      expect(parseWorkbook(text)).toEqual({ book: input })
      expect(compatibleWorkbookText(text)).toBe(text)
      cell.v = 'edited'
      expect(parseWorkbook(JSON.stringify(stored))).toEqual({ book: book({ A1: { v: 'edited' } }) })
    }
  }
})

describe('workbook error storage', () => {
  it('preserves the stored markers used for compatibility through 0.2.17', () => {
    // Pin the stored markers independently of the current writer and its fingerprint function.
    const text = JSON.stringify(
      book({
        A1: { v: '#N/A', text: 'xlsx-error:501dbf29ed7bef0b' },
        B1: { v: '#DIV/0!', f: '=1/0', text: 'xlsx-error:5c5dd46eee9dd8bd' },
        C1: '#N/A',
        D1: { v: '#DIV/0!', f: '="#DIV/0!"' },
      }),
    )
    const expected = book({
      A1: { v: '#N/A', error: true },
      B1: { v: '#DIV/0!', f: '=1/0', error: true },
      C1: '#N/A',
      D1: { v: '#DIV/0!', f: '="#DIV/0!"' },
    })
    expect(parseWorkbook(text)).toEqual({ book: expected })
    expect(compatibleWorkbookText(JSON.stringify(expected))).toBe(text)
  })

  it('keeps a native error only while its value and formula still match', () => {
    const input = { v: '#DIV/0!', f: '=1/0', error: true } as const
    const text = workbookText(book({ A1: input }))
    const stored: Workbook = JSON.parse(text)
    const saved = stored.sheets[0]!.cells.A1
    if (!saved || typeof saved !== 'object') throw new Error('Missing stored error')
    const edited = book({
      A1: { ...saved, s: { bold: true } },
      A2: { ...saved, f: '="#DIV/0!"' },
      A3: { ...saved, f: undefined },
      A4: { ...saved, v: 'updated' },
      A5: { v: '#DIV/0!' },
      A6: { v: 1.1, text: '1.10' },
    })
    const result = parseWorkbook(JSON.stringify(edited))
    if ('problems' in result) throw new Error(result.problems.join('\n'))
    const cells = result.book.sheets[0]!.cells
    expect(cells.A1).toEqual({ ...input, s: { bold: true } })
    for (const address of ['A2', 'A3', 'A4', 'A5']) {
      expect(cells[address]).not.toHaveProperty('error')
    }
    expect(cells.A6).toEqual({ v: 1.1, text: '1.10' })
    expect(compatibleWorkbookText(text)).toBe(text)
  })

  it('leaves ordinary and invalid drafts for the usual edit and validation paths', () => {
    const text = workbookText(book({ A1: 'error', A2: '#N/A' }))
    expect(compatibleWorkbookText(text)).toBe(text)
    const invalid = '{"sheets":[{"name":"Data","cells":{"A1":{"v":"#N/A","error":false}}}]}'
    expect(compatibleWorkbookText(invalid)).toBe(invalid)
    expect(parseWorkbook(invalid)).toHaveProperty('problems')
  })

  it('keeps a large block of errors within the viewer write limit when compact JSON fits', () => {
    const cells: Record<string, CellInput> = {}
    for (let row = 1; row <= 10_000; row++) {
      for (const col of 'ABCDEFG') cells[`${col}${row}`] = { v: '#N/A', error: true }
    }
    const text = workbookText(book(cells))
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(INLINE_FILE_BYTES)
    const result = parseWorkbook(text)
    if ('problems' in result) throw new Error(result.problems.join('\n'))
    expect(result.book.sheets[0]!.cells.G10000).toEqual(cells.G10000)
  })
})

const fill: CellStyle = { fill: '#fff3bf' }
const bold: CellStyle = { bold: true }
const f = (range: string, style: CellStyle = fill) => ({ range, style })
const parse = (...sheets: WorkbookSheet[]) => parseWorkbook(JSON.stringify({ sheets }))

describe('sheet format range cell limits', () => {
  it('counts a change to compact formatting even on an empty sheet', () => {
    const old = { name: 'S', cells: {}, formats: [f('A1:IV10000')] }
    const next = { ...old, formats: [f('A1:IV10000', bold)] }
    expect(compareWorkbooks({ sheets: [old] }, { sheets: [next] })).toHaveLength(1)
  })

  it('reserves room for later data and applies overlapping styles only where they belong', () => {
    const full = { name: 'S', cells: {}, formats: [f('A1:T10000')] }
    const data = {
      name: 'Data',
      cells: { A5: 5, A3: 3, A4: 4, A1: 1, B3: 9 },
      formats: [f('A1:IV10000'), f('A3:A4', bold)],
    }
    const input = { sheets: [full, data] }
    expect(resolveCells(input, full)).toEqual([])
    expect(resolveCells(input, data)).toMatchObject([
      { value: 1, style: fill },
      { value: 3, style: { ...fill, ...bold } },
      { value: 9, style: fill },
      { value: 4, style: { ...fill, ...bold } },
      { value: 5, style: fill },
    ])
  })

  it('opens old sheets while bounding format expansion', () => {
    const full = parse({ name: 'S', cells: {}, formats: [f('A1:IV10000')] })
    expect(full).toHaveProperty('book')
    const many = Array.from({ length: 500 }, () => f('A1:J1000'))
    expect(parse({ name: 'S', cells: {}, formats: many })).toHaveProperty('book')
    const s = { name: 'S1', cells: {}, formats: [f('A1:T5000')] }
    expect(parse(s, { ...s, name: 'S2', formats: [f('A1:T5001')] })).toHaveProperty('book')
    expect(parse({ ...s, cells: { A1: 1 }, formats: [f('A1:T10000')] })).toHaveProperty('book')
    expect(parse({ ...s, formats: [f('A1:T10000')] })).toHaveProperty('book')
    const ok = { ...s, cells: { A1: 'H' }, formats: [f('A1:D10'), f('A1:D1', bold)] }
    expect(parse(ok)).toHaveProperty('book')
    expect(resolveCells({ sheets: [ok] }, ok)[0]?.style).toEqual({ ...fill, ...bold })
    const huge = { ...s, cells: { A1: 4, IV10000: 9 }, formats: [f('A1:IV10000'), f('A1', bold)] }
    expect(resolveCells({ sheets: [huge] }, huge)).toMatchObject([
      { value: 4, style: { ...fill, ...bold } },
      { value: 9, style: fill },
    ])
    expect(parse({ ...s, formats: [f('A1:IV10001')] })).toHaveProperty('problems')
  })
})
