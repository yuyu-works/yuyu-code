// What the variables of a command stand for, when the command itself says so: `X=…` before they are
// used, or the list of a `for`. A variable that may have got its value otherwise stays as written.

import { ENV_ASSIGN } from '../acp/agy-shell-variables'
import type { ParsedClause } from '../acp/shell-command'

/** Commands that can set any variable, or change how a value is split into words. */
const SETS_ANY =
  /(?:^|[\s;&|(`{])(?:eval|source|read|declare|typeset|local|mapfile|readarray|getopts|let|set|setopt|shopt|trap|alias|function)(?=$|[\s;&|)])|(?:^|[\n;&|({]|\b(?:do|then|else)\s)\s*\.\s|\b(?:IFS|esac)\b|\(\s*\)|\(\(/
/** `set` with options of the shell alone, such as `set -euo pipefail`, which gives nothing a value. */
const OPTIONS =
  /(?<![\w+-])set(?:[ \t]+[-+](?:[A-Za-z]*o[ \t]+[a-z]+|[A-Za-z]+)){1,8}(?=[ \t\r]*(?:$|[;&|\n])|[ \t]+#)/g
const REFERENCE = /\$(?:(\w+)|\{(\w+)\})/g
const LEADS = new Set(['do', 'then', 'else', '{'])
const OPENS = /^(?:for|while|until|select|if)$/
const CLOSES = /^(?:done|fi|\})$/
/** A clause past the words that only begin a block. */
const past = (words: readonly string[]): readonly string[] =>
  words.slice(words.findIndex((word) => !LEADS.has(word)))
/** The most words one word is filled in to. */
const MAX_FILLED = 32
/** The most passes of variable expansion before giving up. */
const MAX_FILL_ROUNDS = 4
/** `..` as a step of a path, not as in `{1..5}`. */
export const UP = /(?<!\.)\.\.(?![\w.])/

/** Always one name: a number, or a variable that has to be set or has a plain name as its default. */
const NAMED = /\$[$#?]|\$\(\([\w\s$+*/%-]*\)\)|\$\{\w+:(?:\?[^{}`$]*|-[\w-]+(?:\.[\w-]+)*)\}/g
/**
 * What a command that prints a name may be given: nothing that makes it print a path or `..`. A
 * variable ends where its name does, or each letter of it could be read as text as well, and every
 * further variable would multiply the time.
 */
const GIVEN =
  /(?: (?:[\w+:,=@"' -]|\.(?=[\w%])|\$(?:\w+\b|\{\w+\})|%[-_^#\d]*(?![EOPZnpt])[A-Za-z])*)?/.source
const GIT =
  /git (?:describe|rev-parse)(?: --(?:abbrev|abbrev-ref|always|dirty|short|tags|verify)(?:=\w+)?)*(?: HEAD)?/
    .source
const PRINTS = `(?:(?:basename|date|hostname|id|uuidgen|whoami)${GIVEN}|${GIT})`
/** One name or nothing: a variable, also with an end cut off, or a command that prints a name. */
const NAME = new RegExp(
  `${/\$(?:\w+|\{\w+(?:(?:##?|%%?)[^{}`$]*)?\})/.source}|\\$\\(${PRINTS}\\)|\`${PRINTS}\``,
  'g',
)

/** A path with a name in place of what always is one. */
export const withNamed = (path: string): string => path.replace(NAMED, 'x')
const asNames = (path: string): string => withNamed(path).replace(NAME, 'x')
/** Whether anything in a path that the text does not tell may be more than a name. */
export const hidesMore = (path: string): boolean => /[$`]/.test(asNames(path))

/** The assignments of a clause that does nothing else. */
function assignments({ words, pipedFromPrev, quotedAssignment }: ParsedClause): string[] {
  const own = past(words)
  const set = own[0] === 'export' ? own.slice(1) : own
  if (pipedFromPrev || quotedAssignment || !set.every((word) => ENV_ASSIGN.test(word))) return []
  return [...set]
}

/** The variable and the list of a `for`. */
function loop({ words }: ParsedClause): { name: string; list: readonly string[] } | null {
  const own = past(words)
  return own[0] === 'for' && own[2] === 'in' && own.length > 3
    ? { name: own[1]!, list: own.slice(3) }
    : null
}

/** How often a text names a variable other than to use its value. */
function mentions(text: string, name: string): number {
  if (new RegExp(`\\$\\{[!#]?${name}[^\\w}]`).test(text)) return Infinity
  return text.match(new RegExp(`(?<![\\w/.$-]|\\$\\{)${name}(?![\\w/.-])`, 'g'))?.length ?? 0
}

/**
 * A value as it can stand in a word: what a substitution gives is a variable nobody set, unless it
 * shows a `..`, and one that is not a single word is empty.
 */
function shown(value: string): string {
  if (!/[\s$`{}\\<>()]/.test(asNames(value))) return value
  if (UP.test(value) && /[$`]/.test(value)) return ''
  const plain = value.replace(/^(?:\$\([^()]*\)|`[^`]*`)(?=$|\/)/, '$_')
  return /[\s`{}\\<>()]/.test(plain) ? '' : plain
}

export class CommandVariables {
  /** Every value the command gives a variable, for those that get one in no other way. */
  private readonly values = new Map<string, string[]>()
  /** Those that have one of these values where the command is now, and in which block. */
  private readonly set = new Map<string, number>()
  /** Those that keep it only while each step before succeeded. */
  private readonly chained = new Set<string>()
  private depth = 0

  constructor(
    text: string,
    private readonly clauses: readonly ParsedClause[],
    inherited: ReadonlyMap<string, string[]> = new Map(),
  ) {
    if (SETS_ANY.test(text.replace(OPTIONS, ''))) return
    for (const [name, values] of inherited) {
      if (mentions(text, name) > 0) continue
      this.values.set(name, values)
      this.set.set(name, 0)
    }
    const given = new Map<string, { values: string[]; times: number }>()
    const give = (name: string, values: readonly string[]): void => {
      const known = given.get(name) ?? { values: [], times: 0 }
      known.values.push(...values.map(shown))
      known.times++
      given.set(name, known)
    }
    for (const clause of clauses) {
      const each = loop(clause)
      if (each) give(each.name, each.list)
      for (const word of assignments(clause)) {
        const name = ENV_ASSIGN.exec(word)![1]!
        if (word[name.length] === '=') give(name, [word.slice(name.length + 1)])
      }
    }
    if (given.size > MAX_FILLED) return
    for (const [name, { values, times }] of given) {
      // Named in any other way, such as by `unset`, it may have another value.
      if (values.length <= MAX_FILLED && /^\w+$/.test(name) && mentions(text, name) === times) {
        this.values.set(name, values)
      }
    }
  }

  /** Moves on to a clause: what was set before it has its value there. */
  at(index: number): void {
    if (this.values.size === 0) return
    const clause = this.clauses[index]!
    if (clause.operator !== '&&' && clause.operator !== '|') {
      for (const name of this.chained) this.set.delete(name)
      this.chained.clear()
    }
    const before = this.clauses[index - 1]
    if (before) this.give(before, clause)
    const lead = clause.words[0] ?? ''
    if (CLOSES.test(lead)) this.leave(--this.depth)
    if (lead === 'else' || lead === 'elif') this.leave(this.depth - 1)
  }

  /** What is set where the command is now. */
  now(): ReadonlyMap<string, string[]> {
    return new Map([...this.values].filter(([name]) => this.set.has(name)))
  }

  private leave(depth: number): void {
    for (const [name, at] of this.set) if (at > depth) this.set.delete(name)
  }

  private give(clause: ParsedClause, next: ParsedClause): void {
    for (const word of clause.words) {
      if (!LEADS.has(word)) break
      if (word === '{') this.depth++
    }
    if (OPENS.test(past(clause.words)[0] ?? '')) this.depth++
    const each = loop(clause)
    if (each && this.values.has(each.name)) this.set.set(each.name, this.depth)
    // In the background, or in a pipe, it is set for that step alone.
    if (next.operator === '&' || next.operator === '|' || clause.operator === '||') return
    if (clause.operator === '&&' && next.operator !== '&&') return
    for (const word of assignments(clause)) {
      const name = ENV_ASSIGN.exec(word)![1]!
      if (!this.values.has(name) || this.set.has(name)) continue
      this.set.set(name, this.depth)
      if (clause.operator === '&&') this.chained.add(name)
    }
  }

  /** The words a word stands for, with the values the command gives; itself when there are none. */
  fill(word: string): string[] {
    if (this.set.size === 0 || !word.includes('$')) return [word]
    let filled = [word]
    let changed = false
    for (let round = 0; round < MAX_FILL_ROUNDS; round++) {
      let roundChanged = false
      const next: string[] = []
      for (const entry of filled) {
        let expanded = ['']
        let lastIndex = 0
        for (const match of entry.matchAll(REFERENCE)) {
          const index = match.index
          const reference = match[0]
          const name = (match[1] ?? match[2])!
          const values = this.set.has(name) ? this.values.get(name) : undefined
          const prefix = entry.slice(lastIndex, index)
          lastIndex = index + reference.length
          if (!values) {
            expanded = expanded.map((text) => text + prefix + reference)
            continue
          }
          // Without a value, or with the root, what follows it is a folder of the root.
          if (values.some((value) => /^\/*$/.test(value))) return ['/']
          if (next.length + expanded.length * values.length > MAX_FILLED) return ['/']
          expanded = expanded.flatMap((text) => values.map((value) => text + prefix + value))
          roundChanged = true
        }
        const suffix = entry.slice(lastIndex)
        if (suffix) expanded = expanded.map((text) => text + suffix)
        if (next.length + expanded.length > MAX_FILLED) return ['/']
        next.push(...expanded)
      }
      filled = next
      if (!roundChanged) break
      changed = true
      if (!filled.some((text) => text.includes('$'))) break
    }
    // What still stands for a value that the command gives, or for more than a name, is not told.
    const untold = (text: string): boolean =>
      hidesMore(text) ||
      [...text.matchAll(REFERENCE)].some((match) => this.set.has((match[1] ?? match[2])!))
    if (changed && filled.some(untold)) return ['/']
    return filled
  }
}

/** Where a step goes and the files it reads, which give no variable a value. */
const PASSING = /\b(?:cd|pushd)[ \t]+[^\s;&|()<>]+|(?<!<)<[ \t]*[^\s;&|()<>]+/g
/** Commands that give none their arguments either, unless something reads what they print. */
const FILES = 'cp|ln|mkdir|mv|rsync|tar'
/**
 * Arguments that only name things, with what is printed left alone or thrown away.
 * Double quotes still allow assignments in parameter expansions.
 */
const NAMES =
  /[ \t](?:[^\n;&|()<>`$"']|"(?:[^"\n;&|()<>`$]|\$(?:\w|\{\w+\}))*"|'[^'\n;&|()<>`$]*'|\$(?:\w|\{\w+\})|>[ \t]*(?:\/dev\/null\b|&[12](?!\d)))*/
    .source
/** A step that is one of them, or a `cat`, which prints what is in the files and not their names. */
const COPYING = new RegExp(
  '(?<=(?:^|[\\n;&|({])\\s*(?:(?:do|then|else)\\s+)?)' +
    `(?:cat${NAMES}(?=$|[\\n;&|<>)])|(?:${FILES})${NAMES}(?=$|[\\n;]|&(?!>)|\\|\\|))`,
  'g',
)
/** What gives them another meaning, or prints where a link leads. */
const CHANGED = new RegExp(
  `(?:[})]|\\bdone|\\bfi|\\besac)[ \\t]*(?:\\d*>|\\|(?!\\|))|<<|\\b(?:alias|function|readlink)\\b|\\b(?:echo|cat|${FILES})\\s*\\(`,
)
/** A literal example on its own line, never input to a pipe, redirection or substitution. */
const NOTE =
  /(?:^|(?<=[;\n]))[ \t]*(?:#[^\n]*|echo[ \t]+(["']?)cp[ \t]+\.\.\/\.\.\1[ \t]*(?=$|[;\n]))/g
/** An earlier step can redirect even a standalone echo. Only discount known sinks. */
const STANDARD_OUTPUT = /(?:\bexec[ \t]+\d*)?[<>]?>(?:[ \t]*\/dev\/null|&[12])(?=$|[\s;&])/g
function withoutExamples(text: string): string {
  if (!text.includes('cp') || /[\\`(){}|]|\$_/.test(text)) return text
  if (/>|\b(?:exec|tee|coproc)\b/.test(text.replace(STANDARD_OUTPUT, ' '))) return text
  // Only a top-level note: never a line in a quoted argument or a here-document.
  let quoted = false
  let end = 0
  return text.replace(NOTE, (note: string, _quote: string | undefined, start: number) => {
    quoted ||= /["']/.test(text.slice(end, start))
    end = start + note.length
    return quoted ? note : note.replace(/\bcp[ \t]+\.\.\/\.\.(?=$|[\s"'])/g, ' ')
  })
}

/** A command without the words that give no variable a value. */
function giving(text: string): string {
  const changed = CHANGED.test(text)
  const rest = (changed ? text : withoutExamples(text)).replace(PASSING, ' ')
  return changed ? rest : rest.replace(COPYING, ' ')
}
/** What gives `$1` and `$@` a value: `set`, a shell with arguments, and a function. */
const ARGUMENTS = /\bset\s|\s-\w*[cs]\b|\(\s*\)|\bfunction\s/

/**
 * Tells of a path whether the command itself may give a variable in it a value with a `..`, in a way
 * that is not followed: `declare V=..`, `read V <<< ..`, `set -- ..`, the argument of a function.
 * Not told: `$_`, which is the last word of the step before, and the paths a set `IFS` splits off.
 */
export function givesUp(command: string): (path: string) => boolean {
  const text = command.replace(/\\\n/g, '').replace(OPTIONS, '')
  const words = UP.test(text)
    ? giving(text)
        .split(/[\s;|&<>()]+/)
        .filter((word) => UP.test(word))
    : []
  const known = new Map<string, boolean>()
  const gives = (name: string): boolean => {
    const own = name.replace(/\W/, '\\$&')
    // A `..` beside the variable is part of the path, which is judged by itself.
    const used = new RegExp(`\\$\\{?${own}(?!\\w|:?=)`)
    const set = /^(?:\d+|\W)$/.test(name)
      ? ARGUMENTS
      : new RegExp(`(?<![\\w/.$-]|\\$\\{[!#]?)${own}(?![\\w/.-])|\\$\\{${own}:?=`)
    return words.some((word) => !used.test(word)) && set.test(text)
  }
  return (path) =>
    words.length > 0 &&
    [...path.matchAll(/\$\{?(\w+|[@*])/g)].some(([, name]) => {
      const up = known.get(name!) ?? gives(name!)
      known.set(name!, up)
      return up
    })
}
