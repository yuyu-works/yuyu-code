import { expect, it, vi } from 'vitest'
import { SHEET_LIMITS } from '@shared/artifact-sheet'
import { Grid } from '@renderer/viewers/sheet/grid'

it('rejects a paste over capacity as one edit and keeps the previous unsaved change', async () => {
  const width = SHEET_LIMITS.cells / SHEET_LIMITS.rows
  const row = Object.fromEntries(Array.from({ length: width }, (_, i) => [i, { v: 1 }]))
  const cellData = Object.fromEntries(Array.from({ length: SHEET_LIMITS.rows }, (_, i) => [i, row]))
  cellData[0] = { ...row, 0: { v: 7 } }
  const load = vi.fn()
  const rejected = vi.fn()
  const setEditable = vi.fn()
  const grid = Object.create(Grid.prototype) as Grid
  Object.assign(grid, {
    face: 'Inter',
    editable: true,
    kept: {},
    sheetsKept: new Map(),
    sheetIndex: () => 0,
    selection: () => null,
    load,
    book: {
      setEditable,
      save: () => ({
        sheetOrder: ['s'],
        sheets: { s: { id: 's', name: 'Sheet1', cellData } },
      }),
    },
  })
  const before = grid.snapshot()
  expect(before?.sheets[0]?.cells.A1).toBe(7)
  cellData[0] = { ...row, [width]: { v: 2 }, [width + 1]: { v: 3 } }
  const result = grid.snapshot(rejected)
  expect(result?.sheets[0]?.cells.A1).toBe(7)
  expect(result?.sheets[0]?.cells.T10000).toBe(1)
  expect(result?.sheets[0]?.cells.U1).toBeUndefined()
  await Promise.resolve()
  expect(load.mock.calls[0]?.[0]).toBe(before)
  expect(setEditable).toHaveBeenCalledWith(true)
  expect(rejected).toHaveBeenCalledOnce()
})
