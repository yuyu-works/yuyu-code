import { describe, expect, it } from 'vitest'
import {
  parseCsv,
  readCsvWorkbook,
  SHEET_LIMITS,
  type CellInput,
  type Workbook,
} from './artifact-sheet'
import { csvCells, csvOver, sheetCsv } from './sheet-csv'

const read = (csv: string): Workbook => readCsvWorkbook(csv, 'Data').book

/** The CSV file `csv` with its cells changed, saved over it. */
function saved(csv: string, edits: Record<string, CellInput> = {}): string {
  const book = read(csv)
  const sheet = { ...book.sheets[0]!, cells: { ...book.sheets[0]!.cells, ...edits } }
  return csvOver(csv, csvCells({ sheets: [sheet] }, sheet))
}

/** `csv` with its rows put in another order, each cell moved as the grid moves it. */
function reordered(csv: string, order: number[]): string {
  const { cells } = read(csv).sheets[0]!
  const moved = Object.entries(cells).map(([address, cell]) => {
    const [, column, row] = /^([A-Z]+)(\d+)$/.exec(address)!
    return [`${column}${order.indexOf(Number(row)) + 1}`, cell]
  })
  const sheet = { name: 'Data', cells: Object.fromEntries(moved) }
  return csvOver(csv, csvCells({ sheets: [sheet] }, sheet))
}

describe('a CSV file saved over', () => {
  const numbers = 'id,price\n1.10,1.50\n1e10,12e4\n1.0,.5\n5., 7 \n'

  it('keeps how numbers nobody changed are written', () => {
    const rows = parseCsv(saved(numbers, { A6: 'new', B6: 2.5 }))
    expect(rows).toEqual([...parseCsv(numbers), ['new', '2.5']])
    expect(read(numbers).sheets[0]!.cells).toMatchObject({ A2: { v: 1.1 }, B3: { v: 120000 } })
  })

  it('writes a changed number anew, and the old text once it is that number again', () => {
    expect(saved(numbers, { A2: { v: 1.2, text: '1.10' } })).toBe(numbers.replace('1.10', '1.2'))
    expect(saved(numbers, { A2: { v: 1.1, text: '1.10' } })).toBe(numbers)
  })

  it('moves the texts with their numbers', () => {
    expect(reordered('1.1\n1.10\n2.00\n', [3, 2, 1])).toBe('2.00\n1.10\n1.1\n')
  })

  it('is the same byte for byte when nothing changed', () => {
    for (const csv of [
      '\uFEFFa,b\r\n1.10,2\r\n',
      '"a","b"\n"1.10","x ""y"""\n',
      'a;b\n1,5;2\n',
      'a,b\r\n1,2\n3,4\r5,6',
      'a,b,,\n1,,,\n\n\n',
      'a\n\n"two\nlines",TRUE\n=A1+1,\' x\n',
      '',
      '\n',
      '-0,007,+5,9007199254740993\n',
      `=${'x'.repeat(SHEET_LIMITS.formula)}\n`,
    ]) {
      expect(saved(csv)).toBe(csv)
    }
  })

  it('changes only the field that was edited', () => {
    const csv = '\uFEFF"id","note"\r\n"1.10","a, b"\r\n2,plain,\n"3",=1+1'
    expect(saved(csv, { B2: 'c "d"' })).toBe(csv.replace('"a, b"', '"c ""d"""'))
    expect(saved(csv, { A2: 5 })).toBe(csv.replace('"1.10"', '"5"'))
    expect(saved(csv, { B4: { f: '=1+1', v: 2 } })).toBe(csv)
  })

  it('keeps the rows around one added or taken out', () => {
    const csv = '"a",1.0\n"b",2.0\n"c",3.0\n'
    const book = read(csv)
    const rows = csvCells(book, book.sheets[0]!)
    const added = [{ text: 'new', formula: null }]
    expect(csvOver(csv, rows.toSpliced(1, 0, added))).toBe('"a",1.0\nnew,\n"b",2.0\n"c",3.0\n')
    expect(csvOver(csv, rows.toSpliced(1, 1))).toBe('"a",1.0\n"c",3.0\n')
    const narrow = rows.map((row) => row.slice(0, 1))
    expect(csvOver(csv, narrow)).toBe('"a"\n"b"\n"c"\n')
    expect(csvOver('a,b\n1,2', [...rows, ...rows].slice(0, 1))).toBe('a,1.0')
  })

  it('fills the empty rows at its end before it adds any', () => {
    for (const end of ['\n', '\r\n']) {
      const csv = ['a,b', '1,2', ',', ''].join(end)
      expect(saved(csv, { A3: 3 })).toBe(['a,b', '1,2', '3,', ''].join(end))
      expect(saved(csv, { B2: 5, A3: 3, A4: 4 })).toBe(['a,b', '1,5', '3,', '4,', ''].join(end))
    }
    expect(saved('a,b\n1,2\n,\n"",\n,', { A4: 'x' })).toBe('a,b\n1,2\n,\n"x",\n,')
    expect(saved('a,b\n1,2\n\n\n', { A3: 3 })).toBe('a,b\n1,2\n3,\n\n')
    expect(saved('a,b\n1,2\n,\n', { A3: 1, B3: 2 })).toBe('a,b\n1,2\n1,2\n')
    expect(saved(',\n,\n', { A1: 'x' })).toBe('x,\n,\n')
  })

  it('leaves the empty rows at its end alone when a row is put in above the last', () => {
    const csv = 'a,b\n1,2\n3,4\n,\n'
    const book = read(csv)
    const rows = csvCells(book, book.sheets[0]!)
    const row = (...texts: string[]) => texts.map((text) => ({ text, formula: null }))
    const added = rows.toSpliced(1, 0, row('n', ''))
    expect(csvOver(csv, added)).toBe('a,b\nn,\n1,2\n3,4\n,\n')
    expect(csvOver(csv, added.with(3, row('3', '5')))).toBe('a,b\nn,\n1,2\n3,5\n,\n')
    expect(csvOver(csv, [...added, row('5', '')])).toBe('a,b\nn,\n1,2\n3,4\n5,\n')
  })

  it('ends a last line like the file did when rows follow it', () => {
    expect(saved('a,b\r\n1,2', { A3: 'x' })).toBe('a,b\r\n1,2\r\nx,')
  })

  it('keeps @, +, -, =, and control-prefixed CSV cells across full and partial sorts while guarding edits, copies, and computed formulas', () => {
    const oversized = `=${'x'.repeat(SHEET_LIMITS.formula)}`
    const csv = [
      '\uFEFFid,handle,phone,delta,expr,long',
      `2,"@alice",+1-202-555-0100,-foo,=1+1,${oversized}`,
      '1,@bob,+2+2,-bar,=2+2,"\tindented"',
      '3,@carol,+3-3,-baz,"=3+3","\rleading"',
    ].join('\r\n')

    expect(reordered(csv, [1, 3, 2, 4])).toBe(
      [
        '\uFEFFid,handle,phone,delta,expr,long',
        '1,@bob,+2+2,-bar,=2+2,"\tindented"',
        `2,"@alice",+1-202-555-0100,-foo,=1+1,${oversized}`,
        '3,@carol,+3-3,-baz,"=3+3","\rleading"',
      ].join('\r\n'),
    )

    // Partial-column range sort (columns B..C move while column A stays in place).
    const partial = 'ref,handle,note\nR1,@zulu,-2+2\nR2,"@alpha",+3+3\nR3,@lima,"\ttab"\n'
    const partialBook = read(partial)
    const partialCells = { ...partialBook.sheets[0]!.cells }
    for (const col of ['B', 'C']) {
      const tmp = partialCells[`${col}2`]!
      partialCells[`${col}2`] = partialCells[`${col}3`]!
      partialCells[`${col}3`] = tmp
    }
    const partialSheet = { name: 'Data', cells: partialCells }
    expect(csvOver(partial, csvCells({ sheets: [partialSheet] }, partialSheet))).toBe(
      'ref,handle,note\nR1,"@alpha",+3+3\nR2,@zulu,-2+2\nR3,@lima,"\ttab"\n',
    )

    // Extra copies, edited text, literal formulas, and newly computed formula strings stay guarded.
    const base = 'id,handle\n2,"@alice"\n1,plain\n'
    const copiedSheet = {
      name: 'Data',
      cells: { A1: 'id', B1: 'handle', A2: 1, B2: '@alice', A3: 2, B3: '@alice' },
    }
    expect(csvOver(base, csvCells({ sheets: [copiedSheet] }, copiedSheet))).toBe(
      `id,handle\n1,"@alice"\n2,'@alice\n`,
    )
    // A formula read from the CSV keeps its formula when moved even after evaluation.
    const withFormula = 'id,expr\n2,"=CONCAT(""@"", ""a"")"\n1,=1+1\n'
    const evaluatedSorted = {
      name: 'Data',
      cells: {
        A1: 'id',
        B1: 'expr',
        A2: 1,
        B2: { f: '=1+1', v: 2 },
        A3: 2,
        B3: { f: '=CONCAT("@", "a")', v: '@a' },
      },
    }
    expect(csvOver(withFormula, csvCells({ sheets: [evaluatedSorted] }, evaluatedSorted))).toBe(
      'id,expr\n1,=1+1\n2,"=CONCAT(""@"", ""a"")"\n',
    )
    const editedAndComputed = {
      name: 'Data',
      cells: {
        A1: 'id',
        B1: 'handle',
        A2: 1,
        B2: { f: '=CONCAT("@","calc")', v: '@calc' },
        A3: 2,
        B3: { v: '=1+1' },
      },
    }
    expect(csvOver(base, csvCells({ sheets: [editedAndComputed] }, editedAndComputed))).toBe(
      `id,handle\n1,"'@calc"\n2,'=1+1\n`,
    )
    const duplicatedRow = {
      name: 'Data',
      cells: {
        A1: 'id',
        B1: 'handle',
        A2: 1,
        B2: 'plain',
        A3: 2,
        B3: '@alice',
        A4: 2,
        B4: '@alice',
      },
    }
    expect(csvOver(base, csvCells({ sheets: [duplicatedRow] }, duplicatedRow))).toBe(
      `id,handle\n1,plain\n2,"@alice"\n2,'@alice\n`,
    )
  })

  it('round-trips 10,000 random CSV tables across row and range sorts without altering unchanged cells', () => {
    let seed = 0x5f3759df
    const next = () => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return seed >>> 0
    }
    const pick = <T>(list: readonly T[]): T => list[next() % list.length]!
    const pool = [
      '@alice',
      '@SUM(A1:A2)',
      '+1-202-555-0100',
      '+2+2',
      '+0',
      '-foo',
      '-2+2',
      '-007',
      '=1+1',
      '=SUM(A1:B2)',
      '="lit"',
      '\tindented',
      '\rleading',
      "'@quoted",
      '1.10',
      '007',
      '-12.5',
      ' 7 ',
      'plain',
      'a, b',
      'x "y"',
      'two\nlines',
      '',
    ] as const
    const encodeRaw = (value: string, forceQuote: boolean): string => {
      const escaped = value.replace(/"/g, '""')
      const needsQuote = forceQuote || /[",\n\r]/.test(value) || value !== value.trim()
      return needsQuote ? `"${escaped}"` : escaped
    }
    const colLetters = ['A', 'B', 'C', 'D', 'E', 'F'] as const

    for (let trial = 0; trial < 10_000; trial++) {
      const numRows = 2 + (next() % 5)
      const numCols = 1 + (next() % 5)
      const eol = pick(['\n', '\r\n'])
      const bom = next() % 4 === 0 ? '\uFEFF' : ''
      const trailing = next() % 3 !== 0 ? eol : ''

      const grid: string[][] = []
      const lines: string[] = []
      for (let r = 0; r < numRows; r++) {
        const row: string[] = []
        const rawRow: string[] = []
        for (let c = 0; c < numCols; c++) {
          const val = pick(pool)
          row.push(val)
          rawRow.push(encodeRaw(val, next() % 4 === 0))
        }
        grid.push(row)
        lines.push(rawRow.join(','))
      }
      const csv = bom + lines.join(eol) + trailing
      const book = read(csv)
      const sheet = book.sheets[0]!

      const startRow = numRows > 2 && next() % 2 === 0 ? 1 : 0
      const indices = Array.from({ length: numRows - startRow }, (_, i) => startRow + i)
      for (let i = indices.length - 1; i > 0; i--) {
        const j = next() % (i + 1)
        const tmp = indices[i]!
        indices[i] = indices[j]!
        indices[j] = tmp
      }
      const fullRowSort = numCols === 1 || next() % 2 === 0
      const c1 = fullRowSort ? 0 : next() % numCols
      const c2 = fullRowSort ? numCols - 1 : c1 + (next() % (numCols - c1))

      const expectedGrid = grid.map((row) => [...row])
      const movedCells: Record<string, CellInput> = {}
      for (let r = 0; r < numRows; r++) {
        for (let c = 0; c < numCols; c++) {
          const inRange = r >= startRow && c >= c1 && c <= c2
          const srcRow = inRange ? indices[r - startRow]! : r
          expectedGrid[r]![c] = grid[srcRow]![c]!
          const srcAddr = `${colLetters[c]}${srcRow + 1}`
          const dstAddr = `${colLetters[c]}${r + 1}`
          if (Object.hasOwn(sheet.cells, srcAddr)) movedCells[dstAddr] = sheet.cells[srcAddr]!
        }
      }
      const nextSheet = { name: 'Data', cells: movedCells }
      const savedCsv = csvOver(csv, csvCells({ sheets: [nextSheet] }, nextSheet))
      const reopened = parseCsv(savedCsv)

      for (let r = 0; r < numRows; r++) {
        for (let c = 0; c < numCols; c++) {
          const want = expectedGrid[r]![c]!
          const got = reopened[r]?.[c] ?? ''
          if (got !== want) {
            throw new Error(
              `trial ${trial} mismatch at (${r},${c}): want ${JSON.stringify(want)}, got ${JSON.stringify(got)}\noriginal: ${JSON.stringify(csv)}\nsaved: ${JSON.stringify(savedCsv)}`,
            )
          }
        }
      }
    }
  })

  it('never quotes untouched guarded cells on mixed edits when positional saving keeps them', () => {
    // Sequence column incremented across rows.
    expect(saved('1,-,-\n2,-,-\n3,-,-\n', { A1: 2, A2: 3, A3: 4 })).toBe('2,-,-\n3,-,-\n4,-,-\n')

    // Two cells edited while leaving '-' cells untouched.
    expect(saved('1,-,-\n2,-,-\n3,x,y\n', { A1: 2, A2: 5 })).toBe('2,-,-\n5,-,-\n3,x,y\n')

    // Date column shifted by one day next to '@amy'.
    expect(
      saved('01-01,@amy\n01-02,@amy\n01-03,@amy\n', { A1: '01-02', A2: '01-03', A3: '01-04' }),
    ).toBe('01-02,@amy\n01-03,@amy\n01-04,@amy\n')

    // Copying row 2 into row 1 while editing row 2 must still preserve row 2 untouched '@c'.
    expect(saved('1,@a\n2,@b,@c\n', { A1: 2, B1: '@b', C1: '@c', A2: 9, B2: '@z' })).toBe(
      "2,'@b,'@c\n9,'@z,@c\n",
    )

    // Sorting rows and editing one cell still preserves moved guarded rows.
    expect(
      saved('2,@bob\n1,@alice\n3,@carol\n', {
        A1: 1,
        B1: '@alice',
        A2: 2,
        B2: '@bob',
        A3: 9,
      }),
    ).toBe('1,@alice\n2,@bob\n9,@carol\n')
  })

  it('keeps untouched in-place formulas during mixed edits with guarded text', () => {
    // Row 1 keeps =1+1 (evaluated as 2) in place while its other cells change and its old content
    // moves to row 3 alongside +86 138.
    const moved = saved('alice,+86 138,=1+1\nbob,+86 139,=2+2\n', {
      A1: 'dave',
      B1: 'plain',
      C1: { f: '=1+1', v: 2 },
      C2: { f: '=2+2', v: 4 },
      A3: 'alice',
      B3: '+86 138',
      C3: { f: '=1+1', v: 2 },
    })
    expect(parseCsv(moved)[0]![2]).toBe('=1+1')

    // Multi-row range move + copy where row 4 keeps =A1+1 in place next to guarded text rows.
    const file =
      'name,-4,@me\n-abc,"a,b",-abc\n"a,b","q""q","a,b"\n"3.5","-abc",=A1+1\n-b c,hello,+a\n,-b c,=A1+1\n,"q""q",=A1+1\n'
    const toCell = (v: string) =>
      v.startsWith('=')
        ? { text: 'calc', formula: v }
        : v === ''
          ? { text: '', formula: null }
          : { text: v, formula: null, isText: !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v) }
    const want = [
      ['name', '-4', '-abc'],
      ['', '-b c', '=A1+1'],
      ['-abc', 'a,b', '+a'],
      ['a,b', 'q"q', '=A1+1'],
      ['3.5', '-abc', '=A1+1'],
      ['-b c', 'hello', '@me'],
      ['', '-b c', '=A1+1'],
      ['', 'q"q', 'a,b'],
    ].map((row) => row.map(toCell))
    expect(parseCsv(csvOver(file, want))[3]![2]).toBe('=A1+1')
  })

  it('never does worse than positional save across 10,000 random mixed edits and never increases unquoted guarded text counts', () => {
    const pureNumber = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
    const formulaPrefix = /^[=+\-@\t\r]/
    const isGuardedText = (value: string) => formulaPrefix.test(value) && !pureNumber.test(value)

    // Exact origin/dev positional csvOver for direct per-cell comparison.
    const positionalCsvOver = (file: string, cells: ReturnType<typeof csvCells>): string => {
      const bom = file.startsWith('\uFEFF') ? '\uFEFF' : ''
      const source = file.slice(bom.length)
      const rows: { fields: { raw: string; value: string }[]; end: string }[] = []
      let fields: { raw: string; value: string }[] = []
      let val = ''
      let start = 0
      let quoted = false
      const pushField = (at: number) => {
        fields.push({ raw: source.slice(start, at), value: val })
        val = ''
      }
      for (let i = 0; i < source.length; i++) {
        const ch = source[i]!
        if (quoted) {
          if (ch !== '"') val += ch
          else if (source[i + 1] === '"') {
            val += '"'
            i++
          } else quoted = false
        } else if (ch === '"' && val === '') quoted = true
        else if (ch === ',') {
          pushField(i)
          start = i + 1
        } else if (ch === '\n' || ch === '\r') {
          pushField(i)
          const end = ch === '\r' && source[i + 1] === '\n' ? '\r\n' : ch
          rows.push({ fields, end })
          fields = []
          i += end.length - 1
          start = i + 1
        } else val += ch
      }
      if (start < source.length || fields.length > 0) {
        pushField(source.length)
        rows.push({ fields, end: '' })
      }
      const sameField = (
        field: { value: string } | undefined,
        cell: { text: string; formula: string | null } | undefined,
      ) => {
        const text = cell?.text ?? ''
        const formula = cell?.formula ?? null
        const fv = field?.value ?? ''
        if (formula !== null) return fv === formula
        if (fv.startsWith('=') && fv.length <= SHEET_LIMITS.formula) return false
        return fv === text
      }
      const sameR = (
        row: { fields: { value: string }[] },
        line: readonly { text: string; formula: string | null }[],
      ) => {
        for (let i = 0; i < Math.max(row.fields.length, line.length); i++) {
          if (!sameField(row.fields[i], line[i])) return false
        }
        return true
      }
      const trimEnd = <T>(items: readonly T[], empty: (x: T) => boolean) => {
        let n = items.length
        while (n > 0 && empty(items[n - 1]!)) n--
        return n
      }
      const blank = (row: { fields: { value: string }[] }) =>
        row.fields.every((f) => f.value === '')
      const old = rows.slice(0, trimEnd(rows, blank))
      const after = rows.slice(old.length)
      let past = cells.length
      const last = old.at(-1)
      if (last) {
        let at = old.length - 1
        let most = 0
        past = -1
        for (let i = at; i < cells.length; i++) {
          if (sameR(last, cells[i]!)) {
            past = cells.length - 1 - i
            break
          }
          const shared = last.fields.filter(
            (f, c) => f.value !== '' && sameField(f, cells[i]![c]),
          ).length
          if (shared > most) {
            most = shared
            at = i
          }
        }
        if (past < 0) past = Math.max(0, cells.length - 1 - at)
      }
      const kept = cells.length - past
      let head = 0
      while (head < old.length && head < kept && sameR(old[head]!, cells[head]!)) head++
      let tail = 0
      while (
        tail < Math.min(old.length, kept) - head &&
        sameR(old.at(-1 - tail)!, cells[kept - 1 - tail]!)
      ) {
        tail++
      }
      const widest = (counts: number[]) => counts.reduce((m, n) => Math.max(m, n), 0)
      const fileWidth = widest(old.map((r) => r.fields.length))
      const fileFilled = widest(old.map((r) => trimEnd(r.fields, (f) => f.value === '')))
      const width = cells[0]?.length ?? 0
      const wider = Math.max(0, width - fileWidth) - Math.max(0, fileFilled - width)
      const lineEnd = rows.find((r) => r.end !== '')?.end ?? '\r\n'
      const out = cells.map((line, i) => {
        const isPast = i >= kept
        const from = isPast
          ? after[i - kept]
          : i >= kept - tail
            ? old[i - kept + old.length]
            : i < old.length - tail
              ? old[i]
              : undefined
        if (from && blank(from) && line.every((c) => c.text === '' && c.formula === null))
          return from
        const count =
          from && !isPast
            ? Math.max(
                from.fields.length + wider,
                trimEnd(line, (c) => c.text === '' && c.formula === null),
                1,
              )
            : Math.max(width, fileWidth + wider, isPast && from ? from.fields.length : 0)
        const outFields = Array.from({ length: count }, (_, col) => {
          const was = from?.fields[col]
          const cell = line[col] ?? { text: '', formula: null }
          if (was && sameField(was, cell)) return was
          const value = cell.isText && isGuardedText(cell.text) ? `'${cell.text}` : cell.text
          const raw =
            /[",\n\r]/.test(value) || value !== value.trim()
              ? `"${value.replace(/"/g, '""')}"`
              : value
          const quote = was?.raw.startsWith('"') && !raw.startsWith('"')
          return { raw: quote ? `"${raw}"` : raw, value }
        })
        return { fields: outFields, end: from?.end ?? lineEnd }
      })
      const all = [...out, ...after.slice(cells.length - kept)]
      const endless = rows.at(-1)?.end === ''
      return (
        bom +
        all
          .map(
            (r, i) =>
              r.fields.map((f) => f.raw).join(',') +
              (i === all.length - 1 && endless ? '' : r.end || lineEnd),
          )
          .join('')
      )
    }

    let seed = 0x243f6a88
    const next = () => {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      return seed >>> 0
    }
    const pick = <T>(list: readonly T[]): T => list[next() % list.length]!
    const pool = [
      '1',
      '2',
      '3',
      '4',
      '-',
      '-foo',
      '@amy',
      '@bob',
      '+86 138',
      '+2+2',
      '=1+1',
      '=2+3',
      '\tindented',
      'plain',
      'a, b',
      '01-01',
      '01-02',
      '01-03',
      '',
    ] as const
    const encodeRaw = (value: string, forceQuote: boolean): string => {
      const escaped = value.replace(/"/g, '""')
      const needsQuote = forceQuote || /[",\n\r]/.test(value) || value !== value.trim()
      return needsQuote ? `"${escaped}"` : escaped
    }
    const colLetters = ['A', 'B', 'C', 'D', 'E'] as const
    const toCellInput = (value: string): CellInput | undefined => {
      if (value === '') return undefined
      if (value.startsWith('=')) return { f: value, v: 2 }
      return value
    }

    for (let trial = 0; trial < 10_000; trial++) {
      const numRows = 2 + (next() % 5)
      const numCols = 2 + (next() % 4)
      const eol = pick(['\n', '\r\n'])
      const trailing = next() % 2 === 0 ? eol : ''

      const grid: string[][] = []
      const lines: string[] = []
      for (let r = 0; r < numRows; r++) {
        const row: string[] = []
        const rawRow: string[] = []
        for (let c = 0; c < numCols; c++) {
          const val = pick(pool)
          row.push(val)
          rawRow.push(encodeRaw(val, next() % 4 === 0))
        }
        grid.push(row)
        lines.push(rawRow.join(','))
      }
      const csv = lines.join(eol) + trailing
      const book = read(csv)
      const baseSheet = book.sheets[0]!

      // Build editable row array of CellInput maps covering mixed-edit patterns:
      // 0: no sort + edit; 1: copy row + edit; 2: insert row + edit; 3: move row + edit.
      const rowCells: (CellInput | undefined)[][] = Array.from({ length: numRows }, (_, r) =>
        Array.from({ length: numCols }, (_, c) => {
          const cell = baseSheet.cells[`${colLetters[c]}${r + 1}`]
          return cell && typeof cell === 'object' && 'f' in cell && cell.f
            ? { ...cell, v: 2 }
            : cell
        }),
      )
      const mode = trial % 4
      if (mode === 1) {
        const src = next() % numRows
        const dst = next() % numRows
        rowCells[dst] = [...rowCells[src]!]
      } else if (mode === 2) {
        const at = next() % (numRows + 1)
        const inserted = Array.from({ length: numCols }, () => toCellInput(pick(pool)))
        rowCells.splice(at, 0, inserted)
      } else if (mode === 3) {
        const from = next() % numRows
        const [movedRow] = rowCells.splice(from, 1)
        rowCells.splice(next() % (rowCells.length + 1), 0, movedRow!)
      }
      const editCount = 1 + (next() % 4)
      for (let k = 0; k < editCount; k++) {
        const r = next() % rowCells.length
        const c = next() % numCols
        rowCells[r]![c] = toCellInput(pick(pool))
      }

      const nextMap: Record<string, CellInput> = {}
      for (let r = 0; r < rowCells.length; r++) {
        for (let c = 0; c < numCols; c++) {
          const v = rowCells[r]![c]
          if (v !== undefined) nextMap[`${colLetters[c]}${r + 1}`] = v
        }
      }
      const nextSheet = { name: 'Data', cells: nextMap }
      const gridCells = csvCells({ sheets: [nextSheet] }, nextSheet)
      const actualCsv = csvOver(csv, gridCells)
      const posCsv = positionalCsvOver(csv, gridCells)

      const actualRows = parseCsv(actualCsv)
      const posRows = parseCsv(posCsv)
      const origCounts = new Map<string, number>()
      for (const row of parseCsv(csv)) {
        for (const field of row) {
          if (
            isGuardedText(field) &&
            !(field.startsWith('=') && field.length <= SHEET_LIMITS.formula)
          )
            origCounts.set(field, (origCounts.get(field) ?? 0) + 1)
        }
      }
      const actualCounts = new Map<string, number>()

      for (let r = 0; r < gridCells.length; r++) {
        for (let c = 0; c < gridCells[r]!.length; c++) {
          const cell = gridCells[r]![c]!
          const got = actualRows[r]?.[c] ?? ''
          const posGot = posRows[r]?.[c] ?? ''
          if (cell.formula !== null && posGot === cell.formula && got !== cell.formula) {
            throw new Error(
              `trial ${trial} (mode ${mode}) lost formula vs positional at (${r},${c}): want ${JSON.stringify(cell.formula)}, got ${JSON.stringify(got)}\noriginal: ${JSON.stringify(csv)}\nactual: ${JSON.stringify(actualCsv)}\npos: ${JSON.stringify(posCsv)}`,
            )
          }
          if (cell.isText && isGuardedText(cell.text)) {
            if (got === cell.text) {
              actualCounts.set(cell.text, (actualCounts.get(cell.text) ?? 0) + 1)
            }
            if (posGot === cell.text && got !== cell.text) {
              throw new Error(
                `trial ${trial} (mode ${mode}) worse than positional at (${r},${c}): want ${JSON.stringify(cell.text)}, got ${JSON.stringify(got)}\noriginal: ${JSON.stringify(csv)}\nactual: ${JSON.stringify(actualCsv)}\npos: ${JSON.stringify(posCsv)}`,
              )
            }
          }
        }
      }

      // Safety bottom line: unquoted guarded strings in the output never exceed original counts.
      for (const [text, count] of actualCounts) {
        const orig = origCounts.get(text) ?? 0
        if (count > orig) {
          throw new Error(
            `trial ${trial} increased unquoted ${JSON.stringify(text)} from ${orig} to ${count}\noriginal: ${JSON.stringify(csv)}\nactual: ${JSON.stringify(actualCsv)}`,
          )
        }
      }
    }
  })
})

describe('a sheet exported as CSV', () => {
  it('takes each bound from the last content on that axis, ignoring style-only cells', () => {
    const cells = { C1: { f: '=1+1' }, A3: 0, D4: { s: { bold: true } } }
    const sheet = { name: 'Data', cells }
    expect(sheetCsv({ sheets: [sheet] }, sheet)).toBe(',,=1+1\r\n,,\r\n0,,\r\n')
  })

  it('exports and saves a CSV with 150,000 populated cells', () => {
    const csv = `${Array(20).fill('1').join(',')}\r\n`.repeat(7_500)
    const book = read(csv)
    const sheet = book.sheets[0]!
    expect(sheetCsv(book, sheet)).toBe(csv)

    sheet.cells.A1 = 2
    expect(csvOver(csv, csvCells(book, sheet))).toBe(csv.replace('1', '2'))
  })

  it('leaves out hidden rows and columns, which saving back keeps', () => {
    const cells = { A1: 'n', B1: 'secret', C1: 'v', A2: 'x', B2: 1, C2: 2, A3: 'y', C3: 3 }
    const sheet = { name: 'S', cells, hiddenRows: ['2'], hiddenColumns: ['B'] }
    expect(sheetCsv({ sheets: [sheet] }, sheet)).toBe('n,v\r\ny,3\r\n')
    expect(csvCells({ sheets: [sheet] }, sheet)).toHaveLength(3)
    const filter = { range: 'A1:C3', columns: { A: { values: ['x'] } } }
    expect(sheetCsv({ sheets: [] }, { name: 'S', cells, filter })).toBe('n,secret,v\r\nx,1,2\r\n')
  })

  it('prefixes text cells starting with spreadsheet formula triggers while keeping numbers and formulas', () => {
    const sheet = {
      name: 'S',
      cells: {
        A1: { v: '=1+1' },
        B1: '+2+2',
        C1: '-2+2',
        D1: '@SUM(A1:A2)',
        E1: '\tleading',
        F1: '\rleading',
        A2: '-12.5',
        B2: '+3',
        C2: '-1e5',
        D2: -12.5,
        E2: '=SUM(A1:A2)',
        F2: { f: '=1-5', v: -4 },
        A3: { f: '="=1+1"', v: '=1+1' },
        B3: '+1,2',
        C3: "'=already",
        D3: true,
        E3: 'plain',
        F3: { v: -12.5, text: '-12.50' },
      },
    }
    expect(sheetCsv({ sheets: [sheet] }, sheet)).toBe(
      [
        `'=1+1,'+2+2,'-2+2,'@SUM(A1:A2),'\tleading,"'\rleading"`,
        '-12.5,+3,-1e5,-12.5,=SUM(A1:A2),-4',
        `'=1+1,"'+1,2",'=already,TRUE,plain,-12.50`,
        '',
      ].join('\r\n'),
    )
  })

  it('guards only edited text when saving over existing CSV fields', () => {
    const csv = 'label,note\n+2+2,-2+2\n@SUM(A1),"\tindented"\n'
    expect(saved(csv)).toBe(csv)
    expect(saved(csv, { B2: { v: '=1+1' }, A3: '-foo' })).toBe(
      `label,note\n+2+2,'=1+1\n'-foo,"\tindented"\n`,
    )
  })

  it('guards new text and a formula replaced by identical text across saves', () => {
    const edits = {
      A1: { v: '=1+1' },
      B1: '+1-202-555-0100',
      C1: '-2+2',
      D1: '@SUM(A1)',
      A2: -42,
      B2: '+12',
      C2: { f: '=1+1' },
      D2: "'=already",
    }
    const csv = saved('"=1+1"\n', edits)
    expect(csv).toBe(`"'=1+1",'+1-202-555-0100,'-2+2,'@SUM(A1)\n-42,+12,=1+1,'=already\n`)
    const book = read(csv)
    const [texts, values] = csvCells(book, book.sheets[0]!)
    expect(texts!.every((cell) => cell.isText && cell.formula === null)).toBe(true)
    expect(values![2]!.formula).toBe('=1+1')
    expect(saved(csv, edits)).toBe(csv)
    expect(saved(csv)).toBe(csv)
  })
})
