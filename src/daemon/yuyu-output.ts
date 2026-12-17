// Yuyu Code's name in what the daemon's command line prints. Upstream's text says `kettu pair` and
// "Kettu daemon"; it becomes `yuyu pair` and "Yuyu Code daemon" on its way out, so the daemon's
// files keep upstream's wording and a sync does not conflict on it.

import { CLI_NAME } from '@shared/yuyu/brand'
import { brandCommand, brandText } from '@shared/yuyu/brand-text'

// A row of a two-column list, as in --help: the indented first column, the gap, the rest.
const ROW = /^( +\S(?:\S| (?! ))*)( {2,})(\S.*)$/

// A row of `kettu status`: an unindented label ending in a colon, padded to the value.
const LABEL_ROW = /^([A-Z]\S*(?: \S+)*:)( +)(\S.*)$/

// The account's sync back end, by the id `sync backend` takes; it takes both.
const CLOUD = /(?<![\w./\\@#:$-])kettu-cloud(?![\w/\\@-])/g

const brand = (text: string): string =>
  brandCommand(brandText(text)).replace(CLOUD, `${CLI_NAME}-cloud`)

/**
 * The text in Yuyu Code's name. In a two-column row, the gap takes up what the first column
 * gained or lost, so the second column stays where the others are.
 */
export function brandCli(text: string): string {
  if (!text.includes('ettu')) return text
  return text
    .split('\n')
    .map((line) => {
      const row = ROW.exec(line) ?? LABEL_ROW.exec(line)
      if (!row) return brand(line)
      const [, first = '', gap = '', rest = ''] = row
      const ours = brand(first)
      const width = Math.max(ROW.test(line) ? 2 : 1, first.length + gap.length - ours.length)
      return `${ours}${' '.repeat(width)}${brand(rest)}`
    })
    .join('\n')
}

/** Makes what is written to `stream` as text say Yuyu Code's name; bytes pass as they are. */
export function brandWrites(stream: NodeJS.WriteStream): void {
  const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean
  stream.write = ((chunk: unknown, ...rest: unknown[]) =>
    write(typeof chunk === 'string' ? brandCli(chunk) : chunk, ...rest)) as typeof stream.write
}
