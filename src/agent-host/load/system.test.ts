import { describe, expect, it } from 'vitest'
import { parseVmStat } from './system'

const PAGE = 16_384

const vmStat = (pages: Record<string, number>): string =>
  [
    `Mach Virtual Memory Statistics: (page size of ${PAGE} bytes)`,
    ...Object.entries(pages).map(([name, count]) => `${`${name}:`.padEnd(40)}${count}.`),
  ].join('\n')

describe('what macOS has left', () => {
  const total = 1_000 * PAGE

  it('counts cached files as free, and what was compressed at the room it takes', () => {
    const text = vmStat({
      'Pages free': 20,
      'Pages purgeable': 10,
      'File-backed pages': 300,
      'Anonymous pages': 410,
      'Pages wired down': 150,
      'Pages stored in compressor': 900,
      'Pages occupied by compressor': 130,
    })
    expect(parseVmStat(text, total)).toBe((1_000 - 400 - 150 - 130) * PAGE)
  })

  it('says nothing when a figure is missing, rather than that nothing is left', () => {
    expect(parseVmStat(vmStat({ 'Anonymous pages': 410 }), total)).toBeNull()
    expect(parseVmStat('', total)).toBeNull()
  })
})
