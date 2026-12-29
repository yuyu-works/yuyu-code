import { expect, it } from 'vitest'
import { serverName } from '../marketplace'

it.each(['kettu', 'yuyu', 'yuyu-code', 'yuyu_code'])(
  'reserves %s for the app in the catalog',
  (name) => {
    expect(serverName('example/mcp-' + name, [])).toBe(name + '-2')
  },
)

it('keeps distinct catalog names', () => {
  expect(serverName('example/yuyu-tools', [])).toBe('yuyu-tools')
})
