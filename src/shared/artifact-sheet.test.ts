import { describe, expect, it } from 'vitest'
import { INLINE_FILE_BYTES } from './artifact-files'
import {
  compatibleWorkbookText,
  parseWorkbook,
  workbookText,
  type CellInput,
  type Workbook,
} from './artifact-sheet'

function book(cells: Record<string, CellInput>): Workbook {
  return { sheets: [{ name: 'Data', cells }] }
}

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
