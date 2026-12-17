import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { HELP, PROXY_HELP } from './args'
import { brandCli, brandWrites } from './yuyu-output'

describe('brandCli', () => {
  it("says Yuyu Code's name and command where the daemon says Kettu's", () => {
    expect(brandCli('kettu: Kettu daemon is not running. Run kettu --help for usage.\n')).toBe(
      'yuyu: Yuyu Code daemon is not running. Run yuyu --help for usage.\n',
    )
  })

  it('keeps the second column of a two-column row where the others are', () => {
    const rows = [
      '  relay kettu [on|off]         Enable or disable the Kettu relay',
      '  relay own [on|off]           Enable or disable your own saved relay',
    ].join('\n')
    const [kettu = '', own = ''] = brandCli(rows).split('\n')
    expect(kettu).toBe('  relay yuyu [on|off]          Enable or disable the official relay')
    expect(kettu.indexOf('Enable')).toBe(own.indexOf('Enable'))
  })

  it('keeps the values of the status rows lined up when a label gains letters', () => {
    const rows = ['Direct connections: off', 'Kettu relay:        connected'].join('\n')
    const [direct = '', relay = ''] = brandCli(rows).split('\n')
    expect(relay).toBe('Official relay:     connected')
    expect(relay.indexOf('connected')).toBe(direct.indexOf('off'))
  })

  it('leaves the help with no command of Kettu’s and its columns lined up', () => {
    for (const help of [HELP, PROXY_HELP]) {
      const ours = brandCli(help)
      expect(ours).not.toMatch(/(?<![\w./\\@#:$-])kettu(?![\w/\\.:@])/)
      expect(ours).not.toMatch(/\bKettu\b(?!-)/)
      expect(ours).toContain('Usage: yuyu ')
    }
    const commands = brandCli(HELP).split('\n\n')[2] ?? ''
    const starts = commands
      .split('\n')
      .slice(1)
      .filter((line) => /^ {2}\S.*? {2,}\S/.test(line))
      .map((line) => /^( {2}\S(?:\S| (?! ))*) {2,}/.exec(line)?.[0].length)
    expect(new Set(starts).size).toBe(1)
  })

  it('returns text without Kettu as it is', () => {
    const text = 'Devices:  2\n  lines  with gaps\n'
    expect(brandCli(text)).toBe(text)
  })
})

describe('brandWrites', () => {
  it('brands text written to the stream and passes bytes as they are', () => {
    const stream = new PassThrough() as unknown as NodeJS.WriteStream & PassThrough
    const chunks: string[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
    brandWrites(stream)
    stream.write('Run kettu pair\n')
    stream.write(Buffer.from('kettu bytes\n'))
    expect(chunks).toEqual(['Run yuyu pair\n', 'kettu bytes\n'])
  })
})
