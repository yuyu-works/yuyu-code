// The check a build's What to Test has to pass, for the TestFlight workflow's first step and for
// tools/testflight.mjs. App Store Connect refuses such notes only once the build is uploaded and
// processed. On Node.js 24 or later:
//
//   node tools/testflight-notes.mjs en-US=notes.en.txt zh-Hans=notes.zh.txt

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const MAX_LENGTH = 4000

/// The characters App Store Connect is known to refuse, besides control characters. Add one here
/// when its answer names another ("Text for whatsNew contains invalid characters").
export const REFUSED = ['<', '>', '⟨', '⟩']

const isControl = (char) => char !== '\n' && /\p{Cc}/u.test(char)

function nameOf(char) {
  const code = `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`
  return isControl(char) ? `the control character ${code}` : `"${char}" (${code})`
}

/// What is wrong with a note, one line for each character refused and one for its length; empty
/// when App Store Connect should take it.
export function noteProblems(locale, text) {
  const found = new Map()
  text.split('\n').forEach((line, index) => {
    for (const char of line) {
      if (!REFUSED.includes(char) && !isControl(char)) continue
      if (!found.has(char)) found.set(char, new Set())
      found.get(char).add(index + 1)
    }
  })
  const problems = [...found].map(([char, lines]) => {
    const where = `line${lines.size > 1 ? 's' : ''} ${[...lines].join(', ')}`
    return `What to Test (${locale}) has ${nameOf(char)} on ${where}, which App Store Connect refuses`
  })
  const length = text.trim().length
  if (length > MAX_LENGTH)
    problems.push(`What to Test (${locale}) has ${length} characters, more than ${MAX_LENGTH}`)
  return problems
}

/// Reads `<locale>=<file>` entries, with every line ending as "\n". Throws with all their problems.
export function readNotes(entries) {
  const notes = entries.map((entry) => {
    const at = entry.indexOf('=')
    if (at < 1) throw new Error(`Notes are given as <locale>=<file>, not ${entry}`)
    const text = readFileSync(entry.slice(at + 1), 'utf8').replaceAll('\r\n', '\n')
    return { locale: entry.slice(0, at), text }
  })
  const problems = notes.flatMap(({ locale, text }) => noteProblems(locale, text))
  if (problems.length > 0) throw new Error(problems.join('\n'))
  return notes.map(({ locale, text }) => ({ locale, whatsNew: text.trim() }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const { locale, whatsNew } of readNotes(process.argv.slice(2)))
      console.log(`What to Test (${locale}): ${whatsNew.length} characters, fine`)
  } catch (error) {
    // Each line of its own, as an annotation ends with its line.
    const mark = process.env.GITHUB_ACTIONS ? '::error::' : ''
    for (const line of error.message.split('\n')) console.error(`${mark}${line}`)
    process.exitCode = 1
  }
}
