// @ts-check
// Refuses a color that says something else than what it is used for (docs/colors.md): blue is for
// controls, orange for an agent at work or waiting for the user, green for done, yellow for a
// warning, red for a failure. In the desktop app and the iOS, Android and HarmonyOS apps it checks:
//   - the tokens that carry a meaning, which keep their hue in light and in dark;
//   - the colors drawn for a state: one that a stylesheet names in a selector or a property, and one
//     that TypeScript, Swift, Kotlin or ArkTS names in the condition, the case, the key or the name
//     a color stands under, or in the words or the icon that the color is for. A tone, such as
//     `variant="success"` on a badge or `tone: .fox` in Swift, counts as the color it is drawn in;
//   - what fills a button, whatever state the button stands under: a stylesheet's background,
//     SwiftUI's `tint` and ArkUI's `backgroundColor`;
//   - the ink on a filled blue control in the phone apps.
// A place with a reason to differ gives it in a comment on its line or the line above, or above the
// rule in a stylesheet: `color-role: <reason>`. A comment that excuses nothing is refused as well.
//
// Not followed: a color that reaches its state through a parameter or a variable, and a color with
// no state near it.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseRgba } from './contrast.mjs'
import { locate } from './css-colors.mjs'
import { rulesOf } from './primary-ink.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const STYLES = 'src/renderer/src/styles'
const IOS_PALETTE = 'apps/ios/YuyuCode/Theme/Palette.swift'
const ANDROID = 'apps/android/app/src/main/kotlin'
const ANDROID_PALETTE = `${ANDROID}/com/anzhiyu/yuyucode/android/theme/Palette.kt`
const HARMONY = 'apps/harmonyos/entry/src/main/ets'
const HARMONY_PALETTE = `${HARMONY}/theme/Palette.ets`
/** Upstream's tables of words, kept as they are; yuyu/YuyuBotStatus.ets has the colors for one. */
const UPSTREAM_WORDS = /\/ets\/theme\/\w+Strings\.ets$/

/** @typedef {'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'} Hue */
/** @typedef {Map<string, Set<Hue>>} Hues the hues of each token, one for each theme it has */
/** @typedef {[number, number, number]} Rgb channels from 0 to 255 */

/**
 * The tokens that carry a meaning, by the hue they keep.
 *
 * @type {Record<'desktop' | 'ios' | 'android' | 'harmony', Partial<Record<Hue, string>>>}
 */
const MEANINGS = {
  desktop: {
    blue: '--control-on --switch-on --focus --selection --edit-ring --edit-selection --terminal-selection --terminal-cursor --shell-accent --status-dot-unread --primary-from --primary-foreground',
    orange:
      '--send --thread-fox --attention --attention-dot --pane-fox --pane-agent --pane-asks --pane-asks-ink --artifact-writing --composer-waiting --status-dot-active --status-dot-running --status-dot-waiting --tray-fox',
    green: '--success --status-dot-done --status-dot-live',
    yellow: '--warning --limit-warn --status-dot-warning --tray-warn-ink',
    red: '--danger --limit-bad --status-dot-error',
    gray: '--thread-rail --info',
  },
  ios: {
    blue: 'control primaryBg primaryInk switchOn link selection',
    orange: 'fox att attDot attRing paneAgent paneAsks paneAsksInk',
    green: 'success ok online',
    yellow: 'warning limitWarn',
    red: 'danger dangerStrong limitBad',
    gray: 'threadRail info',
  },
  android: {
    blue: 'control primaryBg primaryInk switchOn selection terminalSelection terminalCursor',
    orange: 'fox att attDot attRing paneAgent paneAsks paneAsksInk',
    green: 'success ok online',
    yellow: 'warning limitWarn',
    red: 'danger dangerStrong limitBad',
    gray: 'threadRail info',
  },
  harmony: {
    blue: 'control primaryBg primaryInk switchOn selection editRing statusDotUnread',
    orange: 'fox att attDot attRing statusDotRunning statusDotActive statusDotWaiting',
    green: 'success ok online statusDotDone',
    yellow: 'warning limitWarn statusDotWarning',
    red: 'danger dangerStrong limitBad statusDotError',
    gray: 'threadRail info',
  },
}

const FOCUSED = "the keyboard's focus"
/**
 * What a state is called in a name or as a label, what a stylesheet's tones call it besides
 * (`[data-tone='run']`, `--run`), what only a label or an icon says, and the hues it takes besides
 * gray. A finished step may keep the purple of GitHub's own marks and the blue of a "Done" button.
 *
 * @type {{ state: string, words?: string, tones?: string, labels?: string, hues: Hue[] }[]}
 */
const STATES = [
  {
    state: 'at work',
    words: 'running|working|streaming|writing|in progress|thinking',
    tones: 'run',
    hues: ['orange'],
  },
  {
    state: 'waiting for the user',
    words:
      'needs (?:you|attention|input|approval|reply)|asks|asking|awaiting(?: \\w+)?|waiting(?: for (?:you|user|approval))?',
    tones: 'ask|wait|needs',
    hues: ['orange'],
  },
  {
    state: 'a choice or something new',
    words: 'recommended|selected|chosen|unread|unseen|caret|update (?:available|ready)',
    tones: 'new|selection|checked',
    hues: ['blue', 'red'],
  },
  {
    state: 'done',
    words: 'done|completed|succeeded|passed',
    tones: 'ok|success',
    hues: ['green', 'blue', 'purple'],
  },
  {
    state: 'a warning',
    words:
      'warn|warning|offline|interrupted|reconnecting|expired|signed out|not signed in|needs (?:sign in|auth|update|setup)|unsupported',
    tones: 'hold|stale',
    hues: ['yellow', 'red'],
  },
  { state: 'a failure', words: 'failed|failure|error', tones: 'bad|fail', hues: ['red', 'yellow'] },
  {
    state: "the app's own work",
    words:
      'checking|connecting|downloading|importing|installing|loading|refreshing|saving|scanning|syncing|uploading',
    hues: ['gray', 'blue'],
  },
  {
    state: 'an action',
    labels:
      'archive|cancel|close|continue|delete|reconnect|refresh|remove|resume|retry|send now|stop|trash|try again|update',
    hues: ['blue', 'red', 'green'],
  },
  { state: FOCUSED, hues: ['blue', 'red'] },
]
/** Words that may follow a state's in a name: `unread-dot`, `runningInk`, `selectedCount`. */
const PARTS =
  'bg|background|badge|bar|chip|color|count|dot|edge|fg|fill|foreground|icon|ink|label|mark|pill|ring|tag|text|tint|tone'
const NONE = '(?!)'
const NAMED = STATES.map(({ words = NONE, tones = NONE, labels = NONE, ...entry }) => ({
  ...entry,
  test: new RegExp(`(?:^| )(?:${words})(?: (?:${PARTS}))*$`),
  tone: new RegExp(`(?:='|="|--|:|\\[(?:data|aria)-)(?:${tones})(?![\\w-])`),
  label: new RegExp(`^(?:${words}|${labels})$`),
  verb: new RegExp(`^(?:${labels})(?: |$)`),
}))
/** The colors of a terminal's text, of code and of the keyboard's focus, which mark no state. */
const APART = /^--(?:ansi|syntax|diff|focus)(?:-|$)/

const blank = (/** @type {string} */ text) => text.replace(/[^\n]/g, ' ')
const CSS_COMMENT = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g
const CODE_COMMENT =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g
/** Blanks the comments, and nothing in a string that looks like one. */
const uncomment = (/** @type {string} */ text, /** @type {RegExp} */ comment) =>
  text.replace(comment, (part) => (part[0] === '/' ? blank(part) : part))

/** @param {Rgb} rgb @returns {Hue} */
export function hueOf([r, g, b]) {
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  if (range < 38) return 'gray'
  const sixth = max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4
  const degrees = (sixth * 60 + 360) % 360
  if (degrees < 11 || degrees >= 345) return 'red'
  if (degrees < 30) return 'orange'
  if (degrees < 70) return 'yellow'
  if (degrees < 175) return 'green'
  return degrees < 250 ? 'blue' : 'purple'
}

/** @param {string} hex the last six digits are the color @returns {Hue} */
const hueOfHex = (hex) =>
  hueOf(/** @type {Rgb} */ ([6, 4, 2].map((back) => parseInt(hex.slice(-back).slice(0, 2), 16))))

/** The arguments of a CSS function. @param {string} text */
function argumentsOf(text) {
  /** @type {string[]} */
  const parts = ['']
  let depth = 0
  for (const char of text) {
    if (char === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += char
    if (char === '(') depth++
    else if (char === ')') depth--
  }
  return parts.map((part) => part.trim())
}

/**
 * The color a CSS value comes to; a mix of a color and a gray counts as that color.
 *
 * @param {string} value
 * @param {Map<string, string>} tokens
 * @param {boolean} dark
 * @param {string[]} [seen] the tokens on the way here
 * @returns {Rgb | null}
 */
function colorOf(value, tokens, dark, seen = []) {
  const literal = parseRgba(value)
  if (literal) return [literal[0], literal[1], literal[2]]
  const call = /^([\w-]+)\(([\s\S]*)\)$/.exec(value.trim())
  if (!call) return null
  const [, name, body] = call
  if (name === 'var') {
    const [token, fallback] = argumentsOf(body)
    const next = seen.includes(token) ? undefined : (tokens.get(token) ?? fallback)
    return next === undefined ? null : colorOf(next, tokens, dark, [...seen, token])
  }
  const from = /^from\s+(var\([^()]*\)|#[\da-f]+)/i.exec(body.trim())
  if (from) return colorOf(from[1], tokens, dark, seen)
  if (name === 'light-dark') return colorOf(argumentsOf(body)[dark ? 1 : 0], tokens, dark, seen)
  if (name !== 'color-mix') return null
  const [first, second] = argumentsOf(body)
    .slice(1)
    .map((part) => {
      const share = /\s+([\d.]+)%$/.exec(part)
      return {
        share: share && Number(share[1]),
        color: colorOf(share ? part.slice(0, share.index) : part, tokens, dark, seen),
      }
    })
  if (!first?.color || !second?.color) return first?.color ?? second?.color ?? null
  if (hueOf(first.color) === 'gray') return second.color
  if (hueOf(second.color) === 'gray') return first.color
  return (first.share ?? 100 - (second.share ?? 50)) < 50 ? second.color : first.color
}

/** @param {(path: string) => string} read @returns {Hues} */
function desktopHues(read) {
  const rules = ['theme.css', 'tokens.css'].flatMap((file) =>
    rulesOf(uncomment(read(`${STYLES}/${file}`), CSS_COMMENT)),
  )
  const block = (/** @type {string[]} */ ...selectors) =>
    rules
      .filter((rule) => rule.selectors.some((selector) => selectors.includes(selector)))
      .flatMap((rule) => rule.declarations.map(({ prop, value }) => ({ prop, value })))
  const light = block("[data-theme='light']")
  const dark = block("[data-theme='dark']")
  const installed = block(':root[data-installed-theme]')
  const mapped = rules.filter((rule) => rule.selectors.length === 0).flatMap((r) => r.declarations)
  const roles = block('[data-theme]')
  /** @type {Hues} */
  const hues = new Map()
  for (const theme of [[], installed]) {
    for (const isDark of [false, true]) {
      const tokens = new Map(
        [...mapped, ...light, ...(isDark ? dark : []), ...theme, ...roles]
          .filter(({ prop }) => prop.startsWith('--'))
          .map(({ prop, value }) => [prop, value]),
      )
      for (const token of tokens.keys()) {
        const color = colorOf(`var(${token})`, tokens, isDark)
        if (color) hues.set(token, (hues.get(token) ?? new Set()).add(hueOf(color)))
      }
    }
  }
  return hues
}

/** @param {string} text @param {RegExp} entry its first group is the name, its second the colors */
function paletteHues(text, entry) {
  /** @type {Hues} */
  const hues = new Map()
  for (const [, name, value] of text.matchAll(entry)) {
    for (const [, hex] of value.matchAll(/(?:0x|#)([\dA-Fa-f]{6,8})\b/g)) {
      hues.set(name, (hues.get(name) ?? new Set()).add(hueOfHex(hex)))
    }
  }
  return hues
}

const OPENS = '([{'
const CLOSES = ')]}'

/** Where the bracket that closes at `end` opens. @param {string} shape @param {number} end */
function opening(shape, end) {
  let depth = 0
  for (let i = end; i > 0; i--) {
    if (CLOSES.includes(shape[i])) depth++
    else if (OPENS.includes(shape[i]) && --depth === 0) return i
  }
  return 0
}

/** Where the bracket that opens at `start` closes. @param {string} shape @param {number} start */
function closing(shape, start) {
  let depth = 0
  for (let i = start; i < shape.length; i++) {
    if (OPENS.includes(shape[i])) depth++
    else if (CLOSES.includes(shape[i]) && --depth === 0) return i
  }
  return shape.length
}

/** The bracket that `at` is in, or 0. @param {string} shape @param {number} at */
function enclosing(shape, at) {
  let i = at - 1
  while (i > 0 && !OPENS.includes(shape[i])) {
    i = (CLOSES.includes(shape[i]) ? opening(shape, i) : i) - 1
  }
  return Math.max(i, 0)
}

/** Whether the line break at `i` ends a statement. @param {string} shape @param {number} i */
function endsStatement(shape, i) {
  const next = /^\s*(\S.?)/.exec(shape.slice(i, i + 200))?.[1] ?? ''
  const last = shape.slice(Math.max(0, i - 200), i).trimEnd()
  return (
    !/^(?:[?.:&|+)\]}]|->)/.test(next) && !/(?:[=([{,:?&|+]|[-=]>|\b(?:return|else|in))$/.test(last)
  )
}

/** The text without what its blocks hold: `Label { ... } icon` as `Label  icon`. @param {string} text */
function withoutBlocks(text) {
  for (let last = ''; last !== text;) [last, text] = [text, text.replace(/\{[^{}]*\}/g, '')]
  return text
}

const isTernary = (/** @type {string} */ shape, /** @type {number} */ i) =>
  shape[i] === '?' && /\s/.test(shape[i - 1] ?? '') && /\s/.test(shape[i + 1] ?? '')

/** The start of the expression, the key or the case before `end`. @param {string} shape @param {number} end */
function startOf(shape, end) {
  let i = end - 1
  for (; i >= 0; i--) {
    if (CLOSES.includes(shape[i])) i = opening(shape, i)
    else if (OPENS.includes(shape[i]) || ',;'.includes(shape[i]) || isTernary(shape, i)) break
    else if (shape[i] === '\n' && endsStatement(shape, i)) break
    else if (shape[i] === ':' && /\s/.test(shape[i + 1])) break
    else if (shape[i] === '>' && /[-=]/.test(shape[i - 1])) break
    else if (shape[i] === '=' && !/[=!<>]/.test(shape[i - 1]) && !/[=>]/.test(shape[i + 1])) break
  }
  return i + 1
}

/** The start of the statement whose block opens at `end`. @param {string} shape @param {number} end */
function headOf(shape, end) {
  let i = end - 1
  for (; i >= 0; i--) {
    if (')]'.includes(shape[i])) i = opening(shape, i)
    else if ('([{};'.includes(shape[i]) || (shape[i] === '\n' && endsStatement(shape, i))) break
  }
  return i + 1
}

/** The `?` that the `:` at `end` answers, or -1. @param {string} shape @param {number} end */
function questionOf(shape, end) {
  let open = 1
  for (let i = end - 1; i > 0; i--) {
    if (CLOSES.includes(shape[i])) i = opening(shape, i)
    else if (OPENS.includes(shape[i]) || ',;'.includes(shape[i])) return -1
    else if (shape[i] === '\n' && endsStatement(shape, i)) return -1
    else if (isTernary(shape, i) && --open === 0) return i
    else if (shape[i] === ':' && /\s/.test(shape[i - 1])) open++
  }
  return -1
}

/** How many lines above a color its reason is looked for. */
const REACH = 8
/** What a block belongs to when it is a function or a computed property: its name. */
const DECLARED =
  /(?:\b(?:func|fun|function|var|val|get)\s+(?:[\w<>]+\.)?|^\s*(?:(?:private|public|static|async)\s+)*)(\w+)\s*(?:\(|:|$)/

/**
 * What the color at `at` stands under, nearest first: the test of a ternary or an `&&`, a case, a
 * branch or a key, the `if` around it and the name it is given to. The test an `else` follows is
 * there with a `!`.
 *
 * @param {string} text
 * @param {string} shape the text with its strings blanked
 * @param {number} at
 * @returns {string[]}
 */
function reasonsFor(text, shape, at) {
  /** @type {string[]} */
  const reasons = []
  const last = at - 1
  let otherwise = false
  let i = last
  while (i > 0 && shape.slice(i, last).split('\n').length <= REACH) {
    const char = shape[i]
    if (CLOSES.includes(char)) {
      const open = opening(shape, i)
      if (char === ')' && /\bif\s*$/.test(shape.slice(Math.max(0, open - 8), open))) {
        reasons.push((otherwise ? '!' : '') + text.slice(open, i + 1))
        otherwise = false
      }
      i = open - 1
    } else if (char === ',') {
      // Past the entries beside it, to the list they are in.
      for (; i > 0 && !OPENS.includes(shape[i]); i--) {
        if (CLOSES.includes(shape[i])) i = opening(shape, i)
      }
    } else if (char === ';' || (char === '\n' && endsStatement(shape, i))) {
      break
    } else if (isTernary(shape, i) || (char === '&' && shape[i - 1] === '&')) {
      const end = char === '?' ? i : i - 1
      const start = startOf(shape, end)
      reasons.push(text.slice(start, end))
      i = start - 1
    } else if (char === ':' && shape[i - 1] !== ':' && /\s/.test(shape[i + 1])) {
      const question = questionOf(shape, i)
      const start = startOf(shape, question === -1 ? i : question)
      reasons.push(question === -1 ? text.slice(start, i) : `!(${text.slice(start, question)})`)
      if (/^case\b/.test(shape.slice(start, i)) && !shape.slice(0, start).trimEnd().endsWith(':'))
        break
      i = start - 1
    } else if (char === '>' && shape[i - 1] === '-') {
      const start = Math.max(shape.lastIndexOf('\n', i), shape.lastIndexOf('{', i)) + 1
      reasons.push(text.slice(start, i - 1))
      break
    } else if (char === '=' && !/[=!<>]/.test(shape[i - 1]) && !/[=>]/.test(shape[i + 1])) {
      const start = startOf(shape, i)
      reasons.push(text.slice(start, i))
      i = start - 1
    } else if (/\belse$/.test(shape.slice(Math.max(0, i - 4), i + 1))) {
      otherwise = true
      i -= 4
    } else if (char === '{') {
      const head = text.slice(headOf(shape, i), i).trim()
      if (head === '' || /(?:[=(:]|[-=]>|\breturn)$/.test(head)) {
        i--
        continue
      }
      const test = /\bif\b([^]*)$/.exec(head)
      const name = DECLARED.exec(head)
      if (test) reasons.push(test[1])
      else if (name) reasons.push(name[1])
      break
    } else {
      i--
    }
  }
  return reasons.map(withoutBlocks)
}

/** The words of a name: `needsYou`, `needs-you` and `NEEDS_YOU` alike. @param {string} name */
const wordsOf = (name) =>
  name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()

const DENIAL =
  /[\w.]+(?:\(\))?\s*===?\s*(?:0|false|null|nil|undefined)\b|!==?\s*|!(?:in|is)\b\s*|!\s*/
/**
 * A condition without what it denies: `!running`, `state != .running`, `asks === 0`.
 *
 * @param {string} text
 * @returns {string}
 */
function affirmed(text) {
  const denial = DENIAL.exec(text)
  if (!denial) return text
  let end = denial.index + denial[0].length
  // After a `!` comes a group, or a name with the calls on it.
  while (denial[0][0] === '!') {
    const part = /^(?:[\w.]+|'[^']*'|"[^"]*"|\()/.exec(text.slice(end))?.[0]
    if (!part) break
    end = part === '(' ? closing(text, end) + 1 : end + part.length
  }
  return `${text.slice(0, denial.index)} ${affirmed(text.slice(end))}`
}

/** The states that the names in `text` say: none when one side of an `||` says none. @param {string} text */
const statesIn = (text) => {
  const sides = text.split('||').map((side) => {
    const names = side.match(/[\w-]+(?!\w|\?\.)/g) ?? []
    const parts = names.flatMap((name) => name.split(/--|__/)).map(wordsOf)
    return NAMED.filter(({ test }) => parts.some((part) => test.test(part)))
  })
  return sides.every((states) => states.length > 0) ? [...new Set(sides.flat())] : []
}
/** The states of an element, a part of a selector. @param {string} text */
const statesOf = (text) => {
  const named = statesIn(text)
  return named.length > 0 ? named : NAMED.filter(({ tone }) => tone.test(text))
}

/** The parts of a selector, the element itself first, each without what it leaves out. */
const compoundsOf = (/** @type {string} */ selector) =>
  selector
    .replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
    .replace(/\[(?:aria-busy|[\w-]+=['"]false)[^\]]*\]/g, '')
    .split(/\s*[>+~]\s*|\s+(?![^[(]*[\])])/)
    .reverse()

/**
 * What is wrong with a color of `hues`, drawn for the nearest reason that names a state, or else for
 * its label. A label that agrees with the color settles it: "Retry" is blue in a failed row too.
 *
 * @param {string[]} reasons
 * @param {Set<Hue> | undefined} hues
 * @param {(text: string) => typeof NAMED} [statesOf]
 * @param {{ states: typeof NAMED, sure: boolean }} [label]
 */
function mistake(reasons, hues, statesOf = statesIn, label = { states: [], sure: false }) {
  const color = [...(hues ?? [])].filter((hue) => hue !== 'gray')
  const fits = (/** @type {typeof NAMED} */ states) =>
    states.some((state) => color.every((hue) => state.hues.includes(hue)))
  if (color.length === 0 || fits(label.states)) return null
  let named = label.sure ? label.states : []
  for (const reason of reasons) {
    const states = statesOf(affirmed(reason))
    if (states.length === 0 && statesOf(reason).length === 0) continue
    named = states
    break
  }
  if (named.length === 0 || fits(named)) return null
  return `${named[0].state}, which is ${named[0].hues.join(' or ')}, not ${color.join(' and ')}`
}

const ACTION = NAMED.filter(({ state }) => state === 'an action')
/** A button, whose words may be in a catalog, the colors of one, and SwiftUI's style of one. */
const BUTTON = /^\s*\w*Button(?:Defaults\.\w+)?\(/
const BUTTON_STYLE = /\.buttonStyle\($/
/**
 * A string, the icon a call draws, such as `YuyuIcon.Stop` or `icon: .stop`, or the name of its
 * words in a catalog, such as `this.strings.retry` or `taskCopy(lang).stopRun`.
 */
const LABEL =
  /"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|(?:\bYuyuIcon|\b(?:icon|image):\s*)\.(\w+)|(?:[Ss]trings|[Cc]opy|[Tt]ext)(?:\([^()]*\))?\.(\w+)(?![\w(])/g

/**
 * The states that the words or the icon say which the color at `at` is for: the strings of the call
 * it is an argument of, and of what that is called on, as in `Text("Retry").foregroundStyle(...)`.
 * `sure` when the call says nothing else, such as the other half of a ternary.
 *
 * @param {string} text
 * @param {string} shape
 * @param {number} at
 */
function labelsOf(text, shape, at) {
  const open = enclosing(shape, at)
  if (shape[open] !== '(') return { states: [], sure: false }
  const from = startOf(shape, open)
  const call = text.slice(from, closing(shape, open))
  const known = [...call.matchAll(LABEL)].map(([, double, single, icon, key]) => {
    if (key)
      return NAMED.filter(({ test, verb }) => test.test(wordsOf(key)) || verb.test(wordsOf(key)))
    const words = icon
      ? wordsOf(icon)
      : (double ?? single).toLowerCase().replace(/\s*(?:\u2026|\([^)]*\))$/, '')
    return NAMED.filter(({ label }) => label.test(words))
  })
  if (BUTTON.test(call) || BUTTON_STYLE.test(text.slice(0, from))) known.push(ACTION)
  return { states: [...new Set(known.flat())], sure: known.every((states) => states.length > 0) }
}

/** @typedef {{ index: number, rule?: number, message: string }} Problem */

/** What fills a button must fit, whatever state the button stands under. */
const FILL = { states: ACTION, sure: true }
/** A button, by its class or its element: `.mx-btn.is-on`, `.mx-tprev__button`, `.btn-primary`. */
const BUTTON_PART = /(?:^|[-_.])(?:btn|button)(?:--?[\w-]+)?(?=[.:[]|$)/
/** The ring around what the keyboard is at, whatever that says. */
const FOCUS = { states: NAMED.filter(({ state }) => state === FOCUSED), sure: true }

/** A color of a stylesheet: a token, or a literal. */
const CSS_COLOR = /var\(\s*(--[\w-]+)|#[\da-f]{3,8}\b|rgba?\([^()]*\)/gi

/** @param {string} css without comments @param {Hues} hues @returns {Problem[]} */
function stylesheetProblems(css, hues) {
  /** @type {Problem[]} */
  const problems = []
  for (const { selectors, declarations } of rulesOf(css)) {
    for (const { prop, value, offset } of declarations) {
      for (const [literal, token = literal] of value.matchAll(CSS_COLOR)) {
        if (APART.test(token)) continue
        const rgb = token === literal ? parseRgba(literal) : null
        const color = rgb ? new Set([hueOf([rgb[0], rgb[1], rgb[2]])]) : hues.get(token)
        const fills = /^background(?:-color)?$/.test(prop)
        const wrong = selectors
          .map((selector) => {
            const parts = compoundsOf(selector)
            if (prop.startsWith('outline'))
              return selector.includes(':focus') ? mistake([], color, statesOf, FOCUS) : null
            if (fills && BUTTON_PART.test(parts[0])) return mistake([], color, statesOf, FILL)
            return mistake(
              [...(prop.startsWith('--') ? [prop.slice(2)] : []), ...parts],
              color,
              statesOf,
            )
          })
          .find(Boolean)
        if (wrong) {
          problems.push({
            index: offset,
            rule: declarations[0].offset,
            message: `${token} marks ${wrong}`,
          })
        }
      }
    }
  }
  return problems
}

/** A color of the desktop's code: `var(--x)`, Tailwind's `bg-(--x)` and its named `bg-x`. */
const DESKTOP_COLOR =
  /(?:var\(\s*|-\(\s*)(?<token>--[\w-]+)|(?<![\w-])(?:bg|text|border(?:-[xytrblse])?|ring|outline|fill|stroke|from|via|to|shadow|decoration|accent|caret)-(?<named>[a-z][\w-]*)/g
/** A color of the phones' code: a token of the palette, or a literal. */
const PHONE_COLOR =
  /\b\w*(?:[Pp]alette|[Cc]olors)(?:\([\w.]*\))?\.(?<token>\w+)|(?:\b0x|'#)(?<hex>(?:[\dA-Fa-f]{2})?[\dA-Fa-f]{6})\b/g

/** The code with its strings blanked. @param {string} text */
const shapeOf = (text) =>
  text.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (string) =>
    string.length < 3 ? string : string[0] + ' '.repeat(string.length - 2) + string[0],
  )

/**
 * @param {string} text without comments
 * @param {RegExp} colors
 * @param {Hues} hues
 * @returns {Problem[]}
 */
function codeProblems(text, colors, hues) {
  const calls = colors === PHONE_COLOR
  const shape = shapeOf(text)
  /** @type {Problem[]} */
  const problems = []
  for (const match of text.matchAll(colors)) {
    const { token, named, hex } = match.groups ?? {}
    const name = token ?? (named ? `--color-${named}` : `#${hex}`)
    const color = hex ? new Set([hueOfHex(hex)]) : hues.get(name)
    if (!color) continue
    // Tailwind's own conditions, such as `data-[state=running]:` or `hover:`.
    const lineStart = text.lastIndexOf('\n', match.index) + 1
    const variant = /(?:[\w-]|\[[^\]\s]*\]|:)*:$/.exec(text.slice(lineStart, match.index))
    const line = text.slice(lineStart, text.indexOf('\n', match.index))
    const string = [...line.matchAll(CODE_COMMENT)].find(
      ({ 0: { length }, index }) =>
        lineStart + index < match.index && match.index < lineStart + index + length,
    )
    const at = string ? lineStart + string.index : match.index
    const wrong = mistake(
      [...(variant ? [variant[0]] : []), ...reasonsFor(text, shape, at)],
      color,
      statesIn,
      calls ? labelsOf(text, shape, at) : undefined,
    )
    if (wrong) problems.push({ index: match.index, message: `${name} marks ${wrong}` })
  }
  return problems
}

/**
 * A button filled with the color of a state. It may stand in the orange card of an answer that an
 * agent waits for: the button that gives the answer is still blue.
 *
 * @param {string} text without comments
 * @param {RegExp} colors
 * @param {Hues} hues
 * @returns {Problem[]}
 */
function fillProblems(text, colors, hues) {
  const shape = shapeOf(text)
  return [...text.matchAll(/\.(?:backgroundColor|tint)\(/g)].flatMap(({ index, 0: call }) => {
    if (!/^\s*\w*Button\b/.test(text.slice(startOf(shape, index), index))) return []
    const open = index + call.length
    const value = text.slice(open, closing(shape, open - 1))
    return [...value.matchAll(colors)].flatMap((match) => {
      const { token = '' } = match.groups ?? {}
      const wrong = mistake([], hues.get(token), statesIn, FILL)
      return wrong ? [{ index: open + match.index, message: `${token} marks ${wrong}` }] : []
    })
  })
}

/** What `on ? a : b` can be, each with its condition; another value has none. @param {string} value */
function choicesOf(value) {
  const [, when, yes, no] = /^([^?]+)\s\?\s([^?:]+)\s:\s([^?:]+)$/.exec(value.trim()) ?? []
  return when
    ? [
        [when, yes],
        [`!${when}`, no],
      ]
    : [['', value]]
}

/** The end of an argument or a chain of modifiers. @param {string} shape @param {number} i */
function endOf(shape, i) {
  while (i < shape.length && !CLOSES.includes(shape[i]) && !',;'.includes(shape[i])) {
    if (shape[i] === '\n' && endsStatement(shape, i)) break
    i = OPENS.includes(shape[i]) ? closing(shape, i) + 1 : i + 1
  }
  return i
}

/** @param {string} value */
function phoneChoices(value) {
  const kotlin = /^if\s*\((.+?)\)\s+(\S+)\s+else\s+(.+)$/.exec(value.trim())
  return kotlin ? choicesOf(kotlin[1] + ' ? ' + kotlin[2] + ' : ' + kotlin[3]) : choicesOf(value)
}

const WHITE =
  /^(?:Color\.White|(?:Color)?\.white|Color\((?:hex:\s*0x[fF]{6}|0x[fF]{8})\)|['"]#(?:[fF]{3}|(?:(?!00)[\da-fA-F]{2})?[fF]{6})['"])$/
const INK =
  /\.(?:foregroundStyle|foregroundColor|fontColor|loadingInk|tint|fill|background(?:Color)?)\(|\b(?:color|contentColor|tint)\s*[:=]\s*/g

/**
 * Look at the element, then its parents. Stop even at an unknown background: an outer
 * control does not tell us which ink a picture or a nested card takes.
 *
 * @param {string} text
 * @param {string} shape
 * @param {number} at
 * @param {string} when
 */
function onControl(text, shape, at, when) {
  for (let level = 0; level < 8 && at > 0; level++) {
    const start = startOf(shape, at)
    const head = shape.slice(start, at)
    if (/\b(?:func|fun|class|struct|build)\b|\b(?:border|stroke|shadow)$/.test(head)) break
    const element = withoutBlocks(text.slice(start, endOf(shape, at)))
    const outline = shapeOf(element)
    if (/\bImage\([\s\S]*\.overlay\b|\.background\b(?!\()/.test(outline)) break
    const ground =
      /\.(?:background(?:Color)?|fill)\(|\bcontainerColor\s*=\s*/.exec(outline) ??
      (/^\s*Surface\(/.test(outline) ? /\bcolor\s*=\s*/.exec(outline) : null) ??
      (outline.includes('.borderedProminent') ? /\.tint\(/.exec(outline) : null)
    if (ground) {
      const from = ground.index + ground[0].length
      const value = element.slice(from, endOf(outline, from))
      return phoneChoices(value).some(
        ([on, color]) =>
          (!on || !when || on.trim() === when.trim()) &&
          /^(?:\w+\.)*\w+(?:\(\))?\.control$/.test(color.trim()),
      )
    }
    at = enclosing(shape, start)
  }
  return false
}

/** @param {string} text without comments @returns {Problem[]} */
function whiteProblems(text) {
  if (!/\.white\b|Color\.White\b|[fF]{3}/.test(text)) return []
  const shape = shapeOf(text)
  /** @type {Problem[]} */
  const problems = []
  for (const match of shape.matchAll(INK)) {
    const from = match.index + match[0].length
    const value = text.slice(from, endOf(shape, from))
    for (const [when, ink] of phoneChoices(value)) {
      if (!WHITE.test(ink.trim())) continue
      // A dot or a minus has its own white fill. Look behind it, at the parent.
      let at = match[0].startsWith('.') ? from - 1 : enclosing(shape, match.index)
      if (/^\.(?:fill|background)/.test(match[0])) {
        const start = startOf(shape, match.index)
        const mark = shape.slice(start, match.index)
        at = enclosing(shape, start)
        // A white card with children is a ground in its own right.
        if (match[0] === '.backgroundColor(' && mark.includes('{')) continue
        if (match[0] === '.background(') {
          if (!/\bModifier\b.*\.(?:size|height)\(/s.test(mark)) continue
          if (/^\s*\{/.test(shape.slice(closing(shape, at) + 1))) continue
          at = enclosing(shape, at)
        }
      }
      if (!onControl(text, shape, at, when)) continue
      problems.push({
        index: from + value.indexOf(ink.trim()),
        message: 'white is only for pictures and dark grounds: on control take onFill',
      })
      break
    }
  }
  return problems
}

/**
 * Words in `primaryInk`, the ink of the light tint, on the filled blue, where they can hardly be
 * read. Both are modifiers of one element, as in SwiftUI and ArkUI.
 *
 * @param {string} text without comments
 * @returns {Problem[]}
 */
function inkProblems(text) {
  const shape = shapeOf(text)
  return [...text.matchAll(/\.(?:fontColor|foregroundStyle)\(/g)].flatMap(({ index, 0: call }) => {
    const open = index + call.length - 1
    const inks = choicesOf(text.slice(open + 1, closing(shape, open))).filter(([, ink]) =>
      /^\s*(?:this\.)?\w*[Pp]alette(?:\(\))?\.primaryInk\s*$/.test(ink),
    )
    if (inks.length === 0) return []
    const end = endOf(shape, open)
    const element = withoutBlocks(text.slice(startOf(shape, index), end))
    const grounds = [...element.matchAll(/\.background(?:Color)?\(/g)].flatMap((ground) => {
      const from = ground.index + ground[0].length
      return choicesOf(element.slice(from, closing(shapeOf(element), from - 1)).split(/,\s/)[0])
    })
    return inks.some(([when]) =>
      grounds.some(
        ([on, ground]) =>
          /[Pp]alette(?:\(\))?\.control\b(?!\.opacity)/.test(ground) &&
          (!on || !when || on === when),
      ),
    )
      ? [{ index: index + 1, message: 'primaryInk is for the light tint: on control take onFill' }]
      : []
  })
}

/**
 * What the desktop's tones and its badges' variants are called, by the color they are drawn in. The
 * others are gray, or have the name of a state, whose color the stylesheets give.
 */
const TONES = /** @type {const} */ ({
  orange: 'attention',
  yellow: 'warning|warn|amber',
  green: 'success|ok|green',
  red: 'error|danger|bad|red',
  blue: 'primary|recommended|blue',
})
/** The same for the iOS app's `Tone`, whose `neutral` is gray. */
const SWIFT_TONES = /** @type {const} */ ({
  orange: 'fox',
  yellow: 'warn',
  green: 'ok',
  red: 'bad',
  blue: 'blue',
  purple: 'violet|merged',
})
/** The names that Android and HarmonyOS give as text, such as `tone = "warn"`. */
const TEXT_TONES = /** @type {const} */ ({
  orange: 'att',
  yellow: 'warn|warning',
  green: 'ok|success',
  red: 'danger',
  blue: 'info',
})
/** @param {Record<string, string>} tones @returns {Hues} */
const huesOf = (tones) =>
  new Map(
    Object.entries(tones).flatMap(([hue, names]) =>
      names.split('|').map((name) => [name, new Set([/** @type {Hue} */ (hue)])]),
    ),
  )
const TONE_HUES = huesOf(TONES)
const SWIFT_TONE_HUES = huesOf(SWIFT_TONES)
const TEXT_TONE_HUES = huesOf(TEXT_TONES)
const TONE = /(?:(?:\b|-)[Tt]one(?:=|\??: *)|<Badge\b[^>]*?\svariant=)(?=(\{?))/g
/** The last part of a translation's key, which names what it says: `t('tasks:state.needsYou')`. */
const KEY = /\bt\w{0,8}\(\s*'(?:[\w-]+[:.])*([\w-]+)'/g

/**
 * The states that the words beside a tone say: those of its element, or of its object.
 *
 * @param {string} text
 * @param {string} shape
 * @param {number} at
 */
function wordsBeside(text, shape, at) {
  let open = at - 1
  while (open > 0 && shape[open] !== '<' && !OPENS.includes(shape[open])) {
    open = CLOSES.includes(shape[open]) ? opening(shape, open) - 1 : open - 1
  }
  const tag = /^<([\w.]+)/.exec(text.slice(open, open + 60))?.[1]
  const end = tag ? text.indexOf(`</${tag}>`, open) : closing(shape, open)
  // Without the elements and the objects in it, which have words of their own.
  const inner = text.slice(open + 1, Math.max(open, end))
  const own = tag
    ? inner.replace(/<([\w.]+)[^>]*>(?:(?!<\1)[^])*?<\/\1>/g, '')
    : withoutBlocks(inner)
  const known = [...own.matchAll(KEY)].map(([, key]) =>
    NAMED.filter(({ test }) => test.test(wordsOf(key))),
  )
  return {
    states: [...new Set(known.flat())],
    sure: known.length > 0 && known.every((states) => states.length > 0),
  }
}

/** The dots of an agent's turn, unless they get another color. `WaitDots` are the gray ones. */
const TURN_DOTS = /<TurnDots\b(?![^>]*\btext-)/g

/** @param {string} text the desktop's code without comments @returns {Problem[]} */
function toneProblems(text) {
  const shape = shapeOf(text)
  const dots = [...text.matchAll(TURN_DOTS)].flatMap(({ index }) => {
    const wrong = mistake(reasonsFor(text, shape, index), TONE_HUES.get('attention'))
    return wrong ? [{ index, message: `TurnDots marks ${wrong}` }] : []
  })
  const tones = [...text.matchAll(TONE)].flatMap((match) => {
    const start = match.index + match[0].length
    let end = match[1] ? closing(shape, start) : start
    while (!match[1] && end < shape.length && !/[,;>)}\]\n]/.test(shape[end])) end++
    return [...text.slice(start, end).matchAll(/'([a-z]+)'|"([a-z]+)"/g)].flatMap((name) => {
      const at = start + name.index
      const tone = name[1] ?? name[2]
      const wrong = mistake(
        reasonsFor(text, shape, at),
        TONE_HUES.get(tone),
        statesIn,
        wordsBeside(text, shape, match.index),
      )
      return wrong ? [{ index: at, message: `The tone ${tone} marks ${wrong}` }] : []
    })
  })
  return [...dots, ...tones]
}

/**
 * Where Swift gives a `Tone`: an argument, such as `tone: .fox`, a value of that type, or the block
 * of what returns one, alone or beside its words, such as `("Update ready", .blue)`.
 */
const SWIFT_TONE =
  /(?:\b|[a-z])[Tt]one: *(?!Tone\b)|(?::|->)\s*(?:Tone|\([^()]*\bTone\b[^()]*\))\??\s*(?:=\s*|(?=\{))/g
/** A name in it: not one that is compared, called, or matched by a `case`. */
const SWIFT_NAME = /(?<![\w)\]?.]|[=!]= )\.([a-z]+)\b(?![(.])/g

/** @param {string} text the iOS app's code without comments @returns {Problem[]} */
function swiftToneProblems(text) {
  const shape = shapeOf(text)
  /** @type {Map<number, string>} */
  const tones = new Map()
  for (const match of text.matchAll(SWIFT_TONE)) {
    const start = match.index + match[0].length
    let end = shape[start] === '{' ? closing(shape, start) : start
    const ends = /one: *$/.test(match[0]) ? `,${CLOSES}` : CLOSES
    while (end < shape.length && !ends.includes(shape[end])) {
      if (shape[end] === '\n' && endsStatement(shape, end)) break
      end = OPENS.includes(shape[end]) ? closing(shape, end) + 1 : end + 1
    }
    for (const { index, 1: name } of shape.slice(start, end).matchAll(SWIFT_NAME)) {
      const at = start + index
      const open = enclosing(shape, at)
      const called = shape[open] === '(' && /\w$/.test(shape.slice(0, open)) && open >= start
      if (!called && !/\bcase\b[^:{}]*$/.test(shape.slice(start, at))) tones.set(at, name)
    }
  }
  return namedToneProblems(text, shape, tones, SWIFT_TONE_HUES)
}

/** Where Android and HarmonyOS give a tone as text: `tone = "ok"`, `t("Off") to "muted"`. */
const TEXT_TONE = /(?:\btone(?: =|\??:)|\bto) (?=[^\n]*["'])/g

/** @param {string} text the code of one of them without comments @returns {Problem[]} */
function textToneProblems(text) {
  /** @type {Map<number, string>} */
  const tones = new Map()
  for (const match of text.matchAll(TEXT_TONE)) {
    const start = match.index + match[0].length
    const line = text.slice(start, text.indexOf('\n', start))
    for (const { index, 2: name } of line.matchAll(/(["'])(\w+)\1/g)) tones.set(start + index, name)
  }
  return namedToneProblems(text, shapeOf(text), tones, TEXT_TONE_HUES)
}

/**
 * @param {string} text
 * @param {string} shape
 * @param {Map<number, string>} tones the names of tones, by where they stand
 * @param {Hues} hues
 * @returns {Problem[]}
 */
function namedToneProblems(text, shape, tones, hues) {
  return [...tones].flatMap(([at, name]) => {
    const wrong = mistake(
      reasonsFor(text, shape, at),
      hues.get(name),
      statesIn,
      labelsOf(text, shape, at),
    )
    return wrong ? [{ index: at, message: `The tone ${name} marks ${wrong}` }] : []
  })
}

/** The pages outside the app, which bring a stylesheet with colors of their own. */
const PAGES = [
  'src/main/browser/external-overlay.ts',
  'src/agent-host/marketplace/oauth-landing.ts',
  'apps/browser-extension/src/background/overlay-script.ts',
  'apps/browser-extension/src/popup/popup.css',
]
/** A stylesheet in a page's code. */
const STYLESHEET = /(?:textContent|STYLE) = \\?`([^`\\]*)/g

/** @param {string} path one of those pages @param {string} text @returns {Problem[]} */
function pageProblems(path, text) {
  const sheets = path.endsWith('.css')
    ? [{ sheet: text, start: 0 }]
    : [...text.matchAll(STYLESHEET)].map(({ index, 0: all, 1: sheet }) => ({
        sheet,
        start: index + all.length - sheet.length,
      }))
  return sheets.flatMap(({ sheet, start }) => {
    const css = uncomment(sheet, CSS_COMMENT)
    /** @type {Hues} */
    const hues = new Map()
    for (const { prop, value } of rulesOf(css).flatMap((rule) => rule.declarations)) {
      const rgb = prop.startsWith('--') ? parseRgba(value) : null
      if (rgb) hues.set(prop, (hues.get(prop) ?? new Set()).add(hueOf([rgb[0], rgb[1], rgb[2]])))
    }
    return stylesheetProblems(css, hues).map(({ index, rule = index, message }) => ({
      index: index + start,
      rule: rule + start,
      message,
    }))
  })
}

const NOTE = /color-role: *(\S.*)/

/**
 * @param {string} path
 * @param {string} text
 * @param {Problem[]} problems
 * @returns {string[]} one `path:line:col message` per problem no note excuses, and per idle note
 */
function report(path, text, problems) {
  const lines = text.split('\n')
  /** @type {Set<number>} */
  const used = new Set()
  /** @type {string[]} */
  const messages = []
  for (const { index, rule, message } of problems) {
    const { line, column } = locate(text, index)
    const first = rule === undefined ? line : locate(text, rule).line
    // The note stands on the line, above it, or above the rule's selector, which can be long.
    const places = [line, line - 1]
    for (let above = first - 1; rule !== undefined && above > 0; above--) {
      places.push(above)
      if (/[;}]\s*$|^\s*$/.test(lines[above - 1])) break
    }
    const note = places.find((place) => NOTE.test(lines[place - 1] ?? ''))
    if (note === undefined) messages.push(`${path}:${line}:${column} ${message}`)
    else used.add(note)
  }
  lines.forEach((content, i) => {
    if (NOTE.test(content) && !used.has(i + 1)) {
      messages.push(`${path}:${i + 1}:1 This color-role note excuses no color: remove it`)
    }
  })
  return messages
}

/** @param {string} root @param {string} dir @param {RegExp} name */
const filesIn = (root, dir, name) =>
  readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .map((file) => `${dir}/${file.replaceAll('\\', '/')}`)
    .filter((file) => name.test(file) && !/\.(?:test|spec)\.|\/node_modules\//.test(file))
    .sort()

/** @param {string} root @returns {string[]} */
export function checkColorRoles(root) {
  const read = (/** @type {string} */ path) => readFileSync(join(root, path), 'utf8')
  const kotlin = read(ANDROID_PALETTE)
  const arkts = read(HARMONY_PALETTE)
  const hues = {
    desktop: desktopHues(read),
    ios: paletteHues(read(IOS_PALETTE), /static let (\w+) = Color\(((?:[^()]|\([^()]*\))*)\)/g),
    android: paletteHues(
      kotlin.slice(kotlin.indexOf('val LightYuyuColors')),
      /(\w+) = (hex\([^)]*\))/g,
    ),
    harmony: paletteHues(arkts.slice(arkts.indexOf('const LIGHT_PALETTE')), /^ +(\w+): ('#\w+')/gm),
  }
  const problems = Object.entries(MEANINGS).flatMap(([client, meanings]) =>
    Object.entries(meanings).flatMap(([hue, tokens]) =>
      tokens.split(' ').flatMap((token) => {
        const has = hues[/** @type {keyof typeof hues} */ (client)].get(token)
        if (!has) return [`${client}: ${token} is not in the palette any more`]
        const other = [...has].filter((one) => one !== hue)
        return other.length
          ? [`${client}: ${token} is ${other.join(' and ')}, but means ${hue}`]
          : []
      }),
    ),
  )
  for (const path of [
    ...filesIn(root, 'src/renderer/src', /\.(?:css|tsx?)$/),
    ...filesIn(root, 'src/shared/theme-components', /\.css$/),
  ]) {
    if (path === `${STYLES}/tokens.css` || path === `${STYLES}/theme.css`) continue
    const text = read(path)
    problems.push(
      ...report(
        path,
        text,
        path.endsWith('.css')
          ? stylesheetProblems(uncomment(text, CSS_COMMENT), hues.desktop)
          : [codeProblems, toneProblems].flatMap((problemsOf) =>
              problemsOf(uncomment(text, CODE_COMMENT), DESKTOP_COLOR, hues.desktop),
            ),
      ),
    )
  }
  for (const path of PAGES) {
    const text = read(path)
    problems.push(...report(path, text, pageProblems(path, text)))
  }
  for (const [client, dir, name] of /** @type {const} */ ([
    ['ios', 'apps/ios/YuyuCode', /\.swift$/],
    ['ios', 'apps/ios/YuyuWidgets', /\.swift$/],
    ['android', ANDROID, /\.kt$/],
    ['harmony', HARMONY, /\.e?ts$/],
  ])) {
    for (const path of filesIn(root, dir, name)) {
      if ([IOS_PALETTE, ANDROID_PALETTE, HARMONY_PALETTE].includes(path)) continue
      if (UPSTREAM_WORDS.test(path)) continue
      const text = read(path)
      problems.push(
        ...report(
          path,
          text,
          [
            codeProblems,
            inkProblems,
            whiteProblems,
            fillProblems,
            client === 'ios' ? swiftToneProblems : textToneProblems,
          ].flatMap((problemsOf) =>
            problemsOf(uncomment(text, CODE_COMMENT), PHONE_COLOR, hues[client]),
          ),
        ),
      )
    }
  }
  return problems
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkColorRoles(ROOT)
  for (const problem of problems) console.log(problem)
  if (problems.length > 0) process.exitCode = 1
}
