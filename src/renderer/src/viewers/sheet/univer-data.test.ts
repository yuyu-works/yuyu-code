import { describe, expect, it } from 'vitest'
import type { ICellData, IWorkbookData } from '@univerjs/presets'
import {
  compareWorkbooks,
  parseWorkbook,
  readCsvWorkbook,
  resolveCells,
  SHEET_LIMITS,
  workbookText,
  type Workbook,
} from '@shared/artifact-sheet'
import { csvCells, csvOver, sheetCsv } from '@shared/sheet-csv'
import { keptOfSheet, sheetId, univerData, workbookOf } from './univer-data'

const FACE = 'Inter'

/** What the grid saves of `cells`, row 1 from A on, as a workbook. */
function saved(...cells: ICellData[]): Workbook {
  const data = {
    id: 'workbook',
    sheetOrder: ['s'],
    styles: {},
    sheets: { s: { id: 's', name: 'Sheet1', cellData: { 0: { ...cells } } } },
  } as unknown as IWorkbookData
  return workbookOf(data, {}, FACE, new Map())
}

const values = (book: Workbook) => resolveCells(book, book.sheets[0]!).map((cell) => cell.value)
const styles = (book: Workbook) => resolveCells(book, book.sheets[0]!).map((cell) => cell.style)

/** A cell as the grid keeps one edited in place: its text in `p`, each line ended by `\r`. */
function rich(dataStream: string, more: Partial<ICellData> = {}): ICellData {
  return { v: null, p: { id: 'd', documentStyle: {}, body: { dataStream } }, ...more } as ICellData
}

it('keeps imported CSV text through a grid sort, but guards edits and additional copies', () => {
  const source = '\uFEFFid,handle\r\n2,"@alice"\r\n1,plain\r\n3,other'
  const { book } = readCsvWorkbook(source, 'Data')
  const data = univerData(book, FACE) as IWorkbookData
  const rows = data.sheets[sheetId(0)]!.cellData!
  const alice = rows[1]!
  rows[1] = rows[2]!
  rows[2] = alice
  const save = (csv: string) => {
    const snapshot = workbookOf(data, book, FACE, new Map())
    const parsed = parseWorkbook(workbookText(snapshot))
    if (!('book' in parsed)) throw new Error(parsed.problems.join(' '))
    return csvOver(csv, csvCells(parsed.book, parsed.book.sheets[0]!))
  }
  const sorted = '\uFEFFid,handle\r\n1,plain\r\n2,"@alice"\r\n3,other'
  expect(save(source)).toBe(sorted)
  expect(save(sorted)).toBe(sorted)
  expect(sheetCsv(book, book.sheets[0]!)).toContain("'@alice")
  rows[3]![1] = { ...alice[1]! }
  expect(save(sorted)).toBe(sorted.replace('other', "'@alice"))
  rows[3]![1] = { v: '@alice' }
  alice[1]!.v = '@edited'
  expect(save(source)).toBe(sorted.replace('@alice', "'@edited").replace('other', "'@alice"))
})

it('refuses a cell over the workbook limit instead of dropping the last saved value', () => {
  const width = SHEET_LIMITS.cells / SHEET_LIMITS.rows
  const row = Object.fromEntries(Array.from({ length: width }, (_, i) => [i, { v: 1 }]))
  const cellData = Object.fromEntries(Array.from({ length: SHEET_LIMITS.rows }, (_, i) => [i, row]))
  cellData[0] = { ...row, [width]: { v: 2 } }
  const data = {
    id: 'workbook',
    sheetOrder: ['s'],
    sheets: { s: { id: 's', name: 'Data', cellData } },
  } as unknown as IWorkbookData
  const book = workbookOf(data, {}, FACE, new Map())
  expect(book.sheets[0]?.cells.T10000).toBe(1)
  expect(parseWorkbook(workbookText(book))).toHaveProperty('problems')
})

it('keeps a large named format and the last value when saving an older workbook', () => {
  const sheet = {
    name: 'Data',
    cells: { IV10000: 7 },
    formats: [{ range: 'A1:IV10000', style: 'b' }],
  }
  const book: Workbook = { sheets: [sheet], styles: { b: { bold: true } } }
  const data = univerData(book, FACE) as IWorkbookData
  const kept = new Map([[sheetId(0), keptOfSheet(sheet, book)]])
  const saved = workbookOf(data, book, FACE, kept)
  expect(values(saved)).toEqual([7])
  expect(compareWorkbooks(book, saved)).toEqual([])
  expect(saved.sheets[0]?.formats).toEqual([{ range: 'A1:IV10000', style: { bold: true } }])
})

describe('single-cell changes under compact range formats', () => {
  function reopen(book: Workbook, edit?: (a1: ICellData) => void): Workbook {
    const data = univerData(book, FACE) as IWorkbookData
    const id = sheetId(0)
    edit?.(data.sheets[id]!.cellData![0]![0]!)
    const kept = new Map([[id, keptOfSheet(book.sheets[0]!, book)]])
    const parsed = parseWorkbook(workbookText(workbookOf(data, book, FACE, kept)))
    if ('problems' in parsed) throw new Error(parsed.problems.join(' '))
    return parsed.book
  }

  it('keeps bold off in A1 through a second save without expanding the range', () => {
    const sheet = {
      name: 'Data',
      cells: { A1: 'first', B1: 'next', IV10000: 7 },
      formats: [{ range: 'A1:IV10000', style: 'b' }],
    }
    const book: Workbook = { sheets: [sheet], styles: { b: { bold: true } } }
    const edited = reopen(book, (a1) => {
      a1.s = { bl: 0 }
    })
    for (const saved of [edited, reopen(edited)]) {
      expect(styles(saved).map((s) => Boolean(s.bold))).toEqual([false, true, true])
      expect(values(saved)).toEqual(['first', 'next', 7])
      expect(saved.sheets[0]!.formats).toEqual([{ range: 'A1:IV10000', style: { bold: true } }])
      expect(compareWorkbooks(book, saved)).toEqual([
        { sheet: 'Data', index: 0, range: 'A1', cells: 1 },
      ])
    }
    const restored = reopen(edited, (a1) => {
      a1.s = { bl: 1 }
    })
    expect(compareWorkbooks(book, restored)).toEqual([])
  })

  it('remembers cleared flags across overlapping formats when the grid omits its style', () => {
    const book: Workbook = {
      sheets: [
        {
          name: 'Data',
          cells: { A1: 1, B1: 2, A2: 3 },
          formats: [
            { range: 'A1:IV10000', style: { bold: true, wrap: true } },
            { range: 'A1:B1', style: { italic: true, underline: true, strike: true } },
          ],
        },
      ],
    }
    const edited = reopen(book, (a1) => {
      delete a1.s
    })
    const [first, next, below] = styles(reopen(edited))
    expect(Object.values(first!).some(Boolean)).toBe(false)
    expect(next).toEqual({ bold: true, wrap: true, italic: true, underline: true, strike: true })
    expect(below).toEqual({ bold: true, wrap: true })
  })
})

describe('a cell the grid keeps as rich text', () => {
  it('is saved with all of its lines', () => {
    expect(values(saved(rich('ONE\rTWO\r\n')))).toEqual(['ONE\nTWO'])
  })

  it('keeps empty lines, outer spaces and tabs, and drops only the end the grid adds', () => {
    const book = saved(rich('\r a\tb \r\r\r\n'), rich('\u8868\r\u683c\r\n'))
    expect(values(book)).toEqual(['\n a\tb \n\n', '\u8868\n\u683c'])
  })

  it('takes the text shown over a value left beside it, and text that looks like a number', () => {
    expect(values(saved(rich('1\r2\r\n', { v: '1' }), rich('007\r\n')))).toEqual(['1\n2', '007'])
  })

  it('leaves out the marks the grid keeps between the letters', () => {
    expect(values(saved(rich('a\u001fb\u001ec\b\r\n')))).toEqual(['abc'])
  })

  it('keeps the style of the whole cell and wraps, so its lines show again', () => {
    const book = saved(rich('ONE\rTWO\r\n', { s: { bl: 1 } }), rich('one\r\n', { s: { bl: 1 } }))
    expect(styles(book)).toEqual([{ bold: true, wrap: true }, { bold: true }])
    const again = univerData(book, FACE).sheets!['sheet-0']!.cellData![0]![0]!
    expect(again.v).toBe('ONE\nTWO')
  })

  it('keeps the formula of a cell that has one', () => {
    const [cell] = resolveCells(...((b) => [b, b.sheets[0]!] as const)(saved({ f: '=A2', v: 3 })))
    expect(cell).toMatchObject({ formula: '=A2', value: 3 })
  })
})

describe('text longer than a cell holds', () => {
  const long = 'x'.repeat(SHEET_LIMITS.text - 1)

  it('is never cut on its way to be saved, which is refused instead', () => {
    const formula = `=${'A1+'.repeat(3_000)}A1`
    for (const cell of [
      { v: `${long}-END!` },
      rich(`${long}\u{1f43e}!\r\n`),
      { f: formula, v: 1 },
    ]) {
      const book = saved(cell)
      const [kept] = resolveCells(book, book.sheets[0]!)
      expect(kept!.formula ?? kept!.value).toBe(cell.f ?? cell.v ?? `${long}\u{1f43e}!`)
      expect(parseWorkbook(workbookText(book))).not.toHaveProperty('book')
    }
  })

  it('is cut at a whole character where a formula works it out', () => {
    const book = saved({ f: '=REPT(A2,9)', v: `${long}\u{1f43e}` })
    expect(values(book)).toEqual([long])
    expect(parseWorkbook(workbookText(book))).toHaveProperty('book')
  })
})

describe('what the grid does not show', () => {
  const book: Workbook = {
    protection: { lockStructure: '1' },
    sheets: [
      {
        name: 'Data',
        cells: {
          A1: { v: 1.1, text: '1.10' },
          A2: { v: 1.5, text: '1.50' },
          A3: { f: '=A1', v: 1.1 },
          B1: { s: { unlocked: true } },
          B2: { v: 1, s: { bold: true, hideFormula: true } },
        },
        rows: { '2': 40 },
        hiddenRows: ['2', '5:8', '400', '900:1048576'],
        hiddenColumns: ['C', 'AA:XFD'],
        protection: { sheet: '1', password: 'CC1A' },
        filter: { range: 'A1:B4', columns: { A: { values: ['1.1'] } } },
      },
      { name: 'Notes', cells: { A1: 'x' }, hidden: true },
      { name: 'Rates', cells: { A1: 2 }, hidden: 'very' },
    ],
  }
  const kept = new Map(book.sheets.map((sheet, i) => [sheetId(i), keptOfSheet(sheet)]))
  const through = (change: (data: IWorkbookData) => void = () => {}) => {
    const data = univerData(book, FACE) as IWorkbookData
    change(data)
    return workbookOf(data, book, FACE, kept)
  }

  it('comes back as it was', () => {
    const again = through()
    expect(again.sheets.map((s) => s.name)).toEqual(['Data', 'Notes', 'Rates'])
    expect(compareWorkbooks(book, again)).toEqual([])
    const first = again.sheets[0]!
    expect(resolveCells(again, first)).toEqual(resolveCells(book, book.sheets[0]!))
    expect(first).toMatchObject({
      hiddenRows: book.sheets[0]!.hiddenRows,
      hiddenColumns: book.sheets[0]!.hiddenColumns,
      protection: book.sheets[0]!.protection,
    })
    expect(again.sheets.map((s) => s.hidden)).toEqual([undefined, true, 'very'])
    expect(again.protection).toEqual(book.protection)
  })

  it('follows a row shown again and a number typed over', () => {
    const again = through((data) => {
      const sheet = data.sheets['sheet-0']!
      sheet.rowData![1]!.hd = 0
      sheet.cellData![0]![0]!.v = 1.2
    })
    expect(again.sheets[0]!.hiddenRows).toEqual(['5:8', '400', '900:1048576'])
    expect(again.sheets[0]!.cells).toMatchObject({ A1: 1.2, A2: { v: 1.5, text: '1.50' } })
  })

  it('keeps native Excel error flags until the cell is edited', () => {
    const withErrors: Workbook = {
      sheets: [
        {
          name: 'Data',
          cells: {
            A1: { v: '#N/A', error: true },
            A2: '#N/A',
            B1: { f: '=1/0', v: '#DIV/0!', error: true },
          },
        },
      ],
    }
    const data = univerData(withErrors, FACE) as IWorkbookData
    const keptMap = new Map(withErrors.sheets.map((sheet, i) => [sheetId(i), keptOfSheet(sheet)]))
    const untouched = workbookOf(data, withErrors, FACE, keptMap)
    expect(untouched.sheets[0]!.cells).toEqual(withErrors.sheets[0]!.cells)
    expect(compareWorkbooks(withErrors, untouched)).toEqual([])

    // Editing A1 to plain text drops the error marker while leaving B1 intact.
    data.sheets['sheet-0']!.cellData![0]![0]!.v = 'fixed'
    const edited = workbookOf(data, withErrors, FACE, keptMap)
    expect(edited.sheets[0]!.cells).toEqual({
      A1: 'fixed',
      A2: '#N/A',
      B1: { f: '=1/0', v: '#DIV/0!', error: true },
    })
  })

  it('keeps 255-char filter values intact and omits over-limit filter columns instead of truncating (#13405)', () => {
    expect(SHEET_LIMITS.filterValue).toBe(255)
    const long255 = 'a'.repeat(255)
    const withLongFilter: Workbook = {
      sheets: [
        {
          name: 'Data',
          cells: { A1: 'Code', A2: long255, A3: '12' },
          filter: { range: 'A1:A3', columns: { A: { values: ['12', long255] } } },
        },
      ],
    }
    const data = univerData(withLongFilter, FACE) as IWorkbookData
    const keptMap = new Map(
      withLongFilter.sheets.map((sheet, i) => [sheetId(i), keptOfSheet(sheet)]),
    )
    const roundTripped = workbookOf(data, withLongFilter, FACE, keptMap)
    expect(roundTripped.sheets[0]!.filter).toEqual(withLongFilter.sheets[0]!.filter)
    expect(parseWorkbook(workbookText(roundTripped))).toHaveProperty('book')

    // Over-limit filter values in grid resources omit that column criterion rather than truncating.
    const tooLong = 'b'.repeat(SHEET_LIMITS.filterValue + 1)
    const overLimitData = structuredClone(data)
    overLimitData.resources = [
      {
        name: 'SHEET_FILTER_PLUGIN',
        data: JSON.stringify({
          'sheet-0': {
            ref: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 },
            filterColumns: [{ colId: 0, filters: { filters: ['12', tooLong] } }],
          },
        }),
      },
    ]
    const readOverLimit = workbookOf(overLimitData, withLongFilter, FACE, keptMap)
    expect(readOverLimit.sheets[0]!.filter).toEqual({ range: 'A1:A3' })
  })

  it.each([255, 256])('saves a whole filter column or omits it (%i characters)', (length) => {
    const values = ['12', 'a'.repeat(length)]
    const again = through((data) => {
      data.resources = [
        {
          name: 'SHEET_FILTER_PLUGIN',
          data: JSON.stringify({
            'sheet-0': {
              ref: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 },
              filterColumns: [{ colId: 0, filters: { filters: values } }],
            },
          }),
        },
      ]
    })
    const range = 'A1:A3'
    expect(again.sheets[0]!.filter).toEqual(
      length === 255 ? { range, columns: { A: { values } } } : { range },
    )
    expect(parseWorkbook(workbookText(again))).toEqual({ book: again })
  })
})
