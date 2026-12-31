import { expect, it } from 'vitest'
import { MARKET_NAME, serverName, type MarketServer } from '../marketplace'

it.each(['kettu', 'yuyu', 'yuyu-code'])('reserves %s for the app in the catalog', (name) => {
  expect(serverName('example/mcp-' + name, [])).toBe(name + '-2')
})

it('keeps distinct catalog names', () => {
  expect(serverName('example/yuyu-tools', [])).toBe('yuyu-tools')
})

it.each([
  ['kettu_notes', 'notes'],
  ['yuyu_x', 'x'],
  ['kettu_', 'server'],
  ['kettu_kettu_a', 'a'],
  ['kettu_yuyu', 'yuyu-2'],
  ['yuyu_code', 'code'],
  ['kettu_-yuyu_x', 'x'],
])('suggests a free catalog name for %s', { timeout: 1000 }, (name, expected) => {
  const first = serverName('example/mcp-' + name, [])
  expect(first).toBe(expected)
  const next = serverName(name, [{ name: first } as MarketServer])
  expect(next).toMatch(MARKET_NAME)
  expect(next).not.toMatch(/^(kettu|yuyu)(_|$)/)
  expect(next).not.toBe(first)
})
