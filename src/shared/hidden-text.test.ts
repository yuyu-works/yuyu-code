import { describe, expect, it } from 'vitest'
import { hidesText, markHidden } from './hidden-text'

describe('hidesText', () => {
  it.each([
    ['a bidirectional override', 'ls \u202e/tmp'],
    ['a bidirectional isolate', 'ls \u2066/tmp\u2069'],
    ['a right-to-left mark', 'ls \u200f/tmp'],
    ['a zero width space', 'ls\u200b /tmp'],
    ['a joiner between letters', 'l\u200ds'],
    ['a tag character', 'ls \u{e0041}'],
    ['a selector after a letter', 'ls\ufe0f'],
    ['a bare selector after a digit without keycap', '1\ufe0f'],
    ['a bare selector after # without keycap', '#\ufe0f'],
    ['a bare selector after * without keycap', '*\ufe0f'],
    ['a filler that draws nothing', 'ls \u3164'],
    ['an escape', 'ls \u001b[8m/tmp'],
    ['a carriage return', 'ls\rrm'],
    ['a line separator', 'ls\u2028rm'],
    ['half of a character', 'ls \ud83d'],
    ['a long run of spaces', `ls${' '.repeat(16)}/tmp`],
    ['a long run of wide spaces', `ls${'\u3000'.repeat(16)}/tmp`],
  ])('finds %s', (_, text) => {
    expect(hidesText(text)).toBe(true)
  })

  it.each([
    ['plain words', 'pnpm test --filter login'],
    ['a few spaces and a tab', `ls${' '.repeat(14)}\t/tmp`],
    ['joined emoji', 'echo \u{1f468}\u200d\u{1f469}\u200d\u{1f467}'],
    ['a joined emoji with a selector', 'echo \u2764\ufe0f\u200d\u{1f525}'],
    ['a joined emoji with a skin tone', 'echo \u{1f469}\u{1f3fd}\u200d\u{1f4bb}'],
    ['a keycap', 'echo 1\ufe0f\u20e3'],
    ['info emoji with selector', 'echo \u2139\ufe0f'],
    ['double exclamation emoji with selector', 'echo \u203c\ufe0f'],
    ['left-right arrow emoji with selector', 'echo \u2194\ufe0f'],
    ['Arabic', 'echo \u0645\u0631\u062d\u0628\u0627'],
    ['Hebrew', 'echo \u05e9\u05dc\u05d5\u05dd'],
    ['Chinese', 'echo \u4f60\u597d'],
  ])('leaves %s alone', (_, text) => {
    expect(hidesText(text)).toBe(false)
  })
})

describe('markHidden', () => {
  it('replaces line breaks with ↵ so text cannot spoof a second line', () => {
    expect(markHidden('MacBook · 读取\n+ notes')).toBe('MacBook · 读取↵+ notes')
    expect(markHidden('line1\r\nline2\rline3')).toBe('line1↵line2↵line3')
  })

  it('explicitly marks bidi, zero-width, control, tag, and hiding whitespace characters', () => {
    expect(markHidden('ls \u202e/tmp')).toBe('ls [U+202E]/tmp')
    expect(markHidden('safe\u200bname')).toBe('safe[U+200B]name')
    expect(markHidden('l\u200ds')).toBe('l[U+200D]s')
    expect(markHidden('rm\u00ad -rf')).toBe('rm[U+00AD] -rf')
    expect(markHidden('\ufeffecho ok')).toBe('[U+FEFF]echo ok')
    expect(markHidden('a\u{e0041}b')).toBe('a[U+E0041]b')
    expect(markHidden('\u{1f469}\u{1f3fd}\u200d\u{1f4bb}\u202e')).toBe(
      '\u{1f469}\u{1f3fd}\u200d\u{1f4bb}[U+202E]',
    )
    expect(markHidden(`a${' '.repeat(20)}b`)).toBe('a[×20␣]b')
    expect(markHidden(`ls${'\u3000'.repeat(16)}/tmp`)).toBe('ls[×16␣]/tmp')
    for (const raw of [
      'Mac · 读取\n+ notes',
      'a\u202eb\u2066c\u2069',
      'ls \u200f/tmp',
      'a\u200bb\u200dc',
      'rm\u00ad -rf',
      '\ufeffecho ok',
      'ls\ufe0f',
      'ls \u3164',
      'a\u001b[8mb',
      'a\u2028b',
      'a\ud83db',
      `a${' '.repeat(16)}b`,
      `ls${'\u3000'.repeat(16)}/tmp`,
    ]) {
      expect(hidesText(raw)).toBe(true)
      const marked = markHidden(raw)
      expect(marked).not.toMatch(/[\r\n]/)
      expect(hidesText(marked)).toBe(false)
    }
  })

  it('keeps plain text, scripts, tabs, and valid joined emoji intact', () => {
    for (const text of [
      'MacBook Pro',
      '/Users/me/code/app',
      'col1\tcol2',
      '你好 世界',
      '\u0645\u0631\u062d\u0628\u0627',
      '\u05e9\u05dc\u05d5\u05dd',
      'echo \u2764\ufe0f',
      'echo \u{1f468}\u200d\u{1f469}\u200d\u{1f467}',
      '\u{1f469}\u{1f3fd}\u200d\u{1f4bb}',
      '\u2764\ufe0f\u200d\u{1f525}',
      '1\ufe0f\u20e3 2\ufe0f\u20e3',
      'echo \u2139\ufe0f \u203c\ufe0f \u2194\ufe0f',
    ]) {
      expect(markHidden(text)).toBe(text)
    }
    expect(markHidden('1\ufe0f #\ufe0f *\ufe0f')).toBe('1[U+FE0F] #[U+FE0F] *[U+FE0F]')
  })
})
