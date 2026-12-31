import { expect, it } from 'vitest'
import { SHEET_LIMITS } from '@shared/artifact-sheet'
import { Grid } from '@renderer/viewers/sheet/grid'
import { univerData } from '@renderer/viewers/sheet/univer-data'

it('keeps every editable sheet in the save when Add is pressed twice at the limit', () => {
  const names = Array.from({ length: SHEET_LIMITS.sheets - 1 }, (_, i) => `Page${i + 1}`)
  const sheet = (name: string) => ({
    getSheetName: () => name,
    getSheetId: () => name,
    isSheetHidden: () => name === 'Page2',
  })
  const grid = Object.create(Grid.prototype) as Grid
  Object.assign(grid, {
    locale: 'en',
    face: 'Inter',
    kept: {},
    sheetsKept: new Map(),
    book: {
      getSheets: () => names.map(sheet),
      getActiveSheet: () => sheet(names[0]!),
      insertSheet: (name: string) => names.push(name),
      save: () => univerData({ sheets: names.map((name) => ({ name, cells: {} })) }, 'Inter'),
    },
  })

  grid.addSheet()
  expect(names).toHaveLength(SHEET_LIMITS.sheets)
  // The second click can arrive before the window sees the new list of tabs.
  grid.addSheet()
  expect(grid.snapshot()?.sheets.map((s) => s.name)).toEqual(grid.sheetNames())
  expect(names).toHaveLength(SHEET_LIMITS.sheets)
})
