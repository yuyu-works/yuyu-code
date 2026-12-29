// Generates HarmonyOS icon path data + agent mark SVGs from the Android sources.
// Usage: node tools/generate-android-assets.mjs <path to Yuyu Code for Android> <path to this repo>
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [android, harmony] = process.argv.slice(2)
const theme = join(android, 'app/src/main/kotlin/com/anzhiyu/yuyucode/android/theme')

// ---- Hugeicons ----
const ICONS = ['Back', 'Check', 'CheckCircle', 'ChevronDown', 'ChevronRight', 'Close', 'External', 'Globe',
  'Language', 'Link', 'Lock', 'Scan', 'ShieldCheck',
  // Home shell, session rows and the You / settings screen
  'Sessions', 'Bot', 'Artifacts', 'Usage', 'Plus', 'Edit', 'Layers', 'ChevronUp', 'Overview', 'Search', 'User',
  'Folder', 'Branch', 'Chat', 'Stop', 'Filter', 'Phone', 'Bell', 'Appearance', 'Apps', 'Database', 'Relay',
  'Bug', 'Help', 'Sparkles', 'Download', 'Info', 'Computer', 'Github', 'Star', 'StarFill', 'Marketplace', 'Routines',
  'Settings', 'Alert', 'Pin', 'More', 'Activity', 'Copy', 'Doc', 'Refresh', 'Shield', 'Eye', 'Bolt', 'Sliders', 'XCircle', 'FolderOpen', 'ScreenRotate', 'PrivacyScreen']
const iconsSrc = readFileSync(join(theme, 'YuyuIcons.kt'), 'utf8').split(String.fromCharCode(13)).join('')
const out = []
const keys = []
for (const name of ICONS) {
  const line = iconsSrc.split('\n').find((l) => l.startsWith(`    ${name}("`))
  if (!line) throw new Error(`icon ${name} missing`)
  const key = name === 'StarFill' ? 'star-filled' : line.match(/\("([a-z-]+)"/)[1]
  keys.push(key)
  const paths = [...line.matchAll(/IconPathData\("([^"]+)"([^)]*)\)/g)].map((m) => {
    const sw = m[2].match(/strokeWidth = ([\d.]+)f/)
    const filled = /filled = true/.test(m[2])
    return `{ d: '${m[1]}', strokeWidth: ${sw ? sw[1] : '1.8'}, filled: ${filled} }`
  })
  out.push(`  ['${key}', [\n    ${paths.join(',\n    ')},\n  ]],`)
}
writeFileSync(join(harmony, 'entry/src/main/ets/theme/YuyuIconData.ets'),
`// Generated from Yuyu Code for Android YuyuIcons.kt (Hugeicons, 24x24 viewport). Do not edit by hand.

export interface IconPathData {
  d: string;
  strokeWidth: number;
  filled: boolean;
}

export type YuyuIconKey = ${keys.map((key) => "'" + key + "'").join(' | ')};

export const YUYU_ICON_PATHS: Map<string, IconPathData[]> = new Map<string, IconPathData[]>([
${out.join('\n')}
]);
`)

// ---- Agent marks ----
const marksSrc = readFileSync(join(theme, 'AgentMarkArt.kt'), 'utf8').split(String.fromCharCode(13)).join('')
const MARKS = { 'claude-code': 'claudeCode', codex: 'codex', copilot: 'copilot', deveco: 'deveco', gemini: 'gemini', openclaw: 'openclaw', opencode: 'opencode', pi: 'pi' }
const INK = { light: '#1F1F1F', dark: '#E9E9EA' }
const hex = (v) => '#' + v.slice(4, 10)
for (const [harness, ident] of Object.entries(MARKS)) {
  const start = marksSrc.indexOf(`private val ${ident}: MarkArt`)
  const body = marksSrc.slice(start, marksSrc.indexOf('\n    }\n', start))
  const vars = Object.fromEntries([...body.matchAll(/val (p\d+) = "([^"]+)"/g)].map((m) => [m[1], m[2]]))
  const vb = ['vbX', 'vbY', 'vbW', 'vbH'].map((k) => body.match(new RegExp(`${k} = ([\\d.-]+)f`))[1])
  const colorBlock = body.slice(body.indexOf('color = listOf('), body.indexOf('mono = listOf('))
  for (const mode of ['light', 'dark']) {
    const defs = []
    const layers = [...colorBlock.matchAll(/MarkLayer\(d = (p\d+), paint = (.+?)(, evenOdd = true)?\),\n/g)].map((m, i) => {
      const [, pv, paint, eo] = m
      let fill
      if (paint === 'MarkPaint.Ink') fill = INK[mode]
      else if (paint.startsWith('MarkPaint.Solid')) {
        const c = paint.match(/MarkColor\((0x[0-9A-F]+)L, (0x[0-9A-F]+)L/)
        fill = hex(mode === 'light' ? c[1] : c[2])
      } else if (paint.startsWith('MarkPaint.Grad')) {
        const stops = [...paint.matchAll(/MarkStop\(MarkColor\((0x[0-9A-F]+)L, (0x[0-9A-F]+)L, [\d.]+f\), ([\d.]+)f\)/g)]
        const pts = paint.match(/points = floatArrayOf\(([^)]+)\)/)[1].split(',').map((s) => s.trim().replace(/f$/, ''))
        defs.push(`<linearGradient id="g${i}" gradientUnits="userSpaceOnUse" x1="${pts[0]}" y1="${pts[1]}" x2="${pts[2]}" y2="${pts[3]}">${stops
          .map((s) => `<stop offset="${s[3]}" stop-color="${hex(mode === 'light' ? s[1] : s[2])}"/>`).join('')}</linearGradient>`)
        fill = `url(#g${i})`
      } else throw new Error(`${harness}: unsupported paint ${paint}`)
      return `<path d="${vars[pv]}" fill="${fill}"${eo ? ' fill-rule="evenodd"' : ''}/>`
    })
    if (layers.length === 0) throw new Error(`${harness}: no layers`)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}" width="${vb[2]}" height="${vb[3]}">${defs.length ? `<defs>${defs.join('')}</defs>` : ''}${layers.join('')}</svg>\n`
    const file = `agent_${harness.replace(/-/g, '_')}${mode === 'dark' ? '_dark' : ''}.svg`
    writeFileSync(join(harmony, 'entry/src/main/resources/base/media', file), svg)
  }
}
console.log('ok')
