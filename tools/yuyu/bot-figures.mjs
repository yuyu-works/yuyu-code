#!/usr/bin/env node
// Writes the Bot avatar figures for the phone apps from the desktop app's own: every set, preset,
// state and outfit as the desktop renders it at rest, compiled to fills and strokes in the figure's
// grid, and each palette's colors. A figure's colors name the palette's part they take (its body,
// accent or badge) or the theme's tertiary text, so each app colors them itself; the plush set's
// felt is an image pair that bot-felt.mjs exports, laid in where the desktop lays it. The names of
// the sets, characters and outfits go from the desktop's catalogs into each app's own strings.
//
//   node tools/yuyu/bot-figures.mjs          # write them
//   node tools/yuyu/bot-figures.mjs --check  # exit 1 while they differ from the desktop's

import { readFileSync, writeFileSync } from 'node:fs'
import { ROOT, useRendererSources } from './bot-figures/loader.mjs'
import { colorReader, compileFigure, writeColor } from './bot-figures/svg.mjs'

const module = (source) => `data:text/javascript,${encodeURIComponent(source)}`
// The felt is drawn in a page; here it only marks where the images go. The turn dots belong to the
// corner marks, which the phone apps draw their own way.
const FELT = module("export function useFelt() { return { dye: 'felt:dye', shade: 'felt:shade' } }")
const DOTS = module('export const TurnDots = () => null')
useRendererSources((specifier, importer) => {
  if (specifier === './felt' && importer.endsWith('blob.tsx')) return FELT
  if (specifier === '@renderer/features/session/turn-dots') return DOTS
  return null
})

const yuyu = `${ROOT}src/renderer/src/features/bots/yuyu/`
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const { BotFigure } = await import(`${yuyu}monster.tsx`)
const { FELT_PAD } = await import(`${yuyu}felt-paint.ts`)
const { FIGURE_ACCENT, FIGURE_BADGE, FIGURE_PAPER } = await import(`${yuyu}palette.ts`)
const { BOT_AVATAR_OUTFITS, BOT_AVATAR_PALETTES, BOT_AVATAR_PRESETS, BOT_AVATAR_SETS } =
  await import(`${ROOT}src/shared/bots.ts`)

const read = (file) => readFileSync(`${ROOT}${file}`, 'utf8')

/** The tokens' first values: the light theme's, which the figures' colors do not change from. */
function tokens() {
  const out = {}
  for (const [, name, value] of read('src/renderer/src/styles/tokens.css').matchAll(
    /(--[\w-]+):\s*([^;]+);/g,
  )) {
    out[name] ??= value.trim()
  }
  return out
}

/** The rules of monster.css that change how a figure looks at rest. */
function figureCss() {
  const css = read('src/renderer/src/features/bots/yuyu/monster.css')
  const rule = (selector, property) => {
    const at = css.indexOf(`${selector} {`)
    if (at < 0) throw new Error(`monster.css lost ${selector}`)
    const body = css.slice(at, css.indexOf('}', at))
    const m = new RegExp(`(?:^|[\\s;{])${property}:\\s*([^;]+);`).exec(body)
    if (!m) throw new Error(`monster.css lost ${property} in ${selector}`)
    return m[1].trim()
  }
  const felt = ['left', 'top', 'width', 'height'].map(
    (side) => Number(rule('.ym-felt', side).replace('%', '')) / 100,
  )
  return {
    fill: rule('.ym-figure svg', 'fill'),
    plush: rule(".ym-figure[data-set='blob']", '--ym-plush'),
    pausedFade: Number(rule(".ym-figure[data-state='paused'] .ym-fig", 'opacity')),
    slump: rule('.ym-slump[data-slump]', 'transform'),
    text: rule('.ym-z', 'color'),
    white: rule('.ym-white', 'background'),
    felt,
    dye: rule('.ym-felt--dye', 'background-color'),
  }
}

const theme = tokens()
const css = figureCss()
const color = colorReader({
  tokens: theme,
  roles: {
    '--c': 'body',
    '--ym-accent': 'accent',
    '--ym-badge': 'badge',
    '--text-tertiary': 'text',
  },
  defined: { '--ym-plush': css.plush },
})

const STATES = ['idle', 'working', 'needs', 'paused', 'done', 'unread']
/** The sizes the desktop draws differently: a full figure, and up to 30 px only its face. */
const SIZES = { l: 64, s: 30 }

const paths = new Map()
const layers = new Map()
const intern = (table, key) => {
  if (!table.has(key)) table.set(key, table.size)
  return table.get(key)
}
const layerOf = (ops) =>
  intern(
    layers,
    JSON.stringify(
      ops.map(({ d, c, ...rest }) => ({
        ...(d === undefined ? {} : { d: intern(paths, d) }),
        ...rest,
        ...(c
          ? { c: c.map(([path, eo]) => (eo ? [intern(paths, path), 1] : [intern(paths, path)])) }
          : {}),
      })),
    ),
  )

const figures = {}
for (const set of BOT_AVATAR_SETS) {
  for (const preset of BOT_AVATAR_PRESETS) {
    for (const state of STATES) {
      for (const [size, px] of Object.entries(SIZES)) {
        // Only full geometric monsters wear an outfit.
        const outfits = set === 'geo' && size === 'l' ? BOT_AVATAR_OUTFITS : ['none']
        for (const outfit of outfits) {
          const html = renderToStaticMarkup(
            createElement(BotFigure, {
              preset,
              set,
              outfit,
              state,
              size: px,
              marks: false,
              quiet: false,
            }),
          )
          const figure = compileFigure(html, { color, css, feltPad: FELT_PAD })
          figures[`${set}/${preset}/${state}/${outfit}/${size}`] = {
            v: figure.view,
            ...(figure.fade === null ? {} : { fade: figure.fade }),
            fig: figure.fig.map(layerOf),
            over: figure.over.map(layerOf),
          }
        }
      }
    }
  }
}

const hexOf = (token) => writeColor(color(token))
const palettes = Object.fromEntries(
  BOT_AVATAR_PALETTES.map((palette) => [
    palette,
    {
      body: hexOf(FIGURE_PAPER[palette]),
      accent: hexOf(FIGURE_PAPER[FIGURE_ACCENT[palette]]),
      badge: hexOf(FIGURE_PAPER[FIGURE_BADGE[palette]]),
    },
  ]),
)

const catalog = (lang) => JSON.parse(read(`src/shared/locales/${lang}/yuyu.json`)).avatar
const en = catalog('en')
const zh = catalog('zh-CN')
const monsters = JSON.parse(read('src/shared/yuyu/monster-names.json'))
const both = (pick) => {
  const pair = [pick(en), pick(zh)]
  if (pair.some((value) => typeof value !== 'string')) throw new Error('A label is missing')
  return pair
}
const byId = (ids, pick) => Object.fromEntries(ids.map((id) => [id, both((c) => pick(c, id))]))
const text = {
  set: both((c) => c.set),
  sets: byId(BOT_AVATAR_SETS, (c, id) => c.sets[id]),
  outfit: both((c) => c.outfit),
  outfits: byId(BOT_AVATAR_OUTFITS, (c, id) => c.outfits[id]),
  noOutfit: both((c) => c.noOutfit),
  names: {
    geo: Object.fromEntries(
      BOT_AVATAR_PRESETS.map((id) => [id, [monsters[id].en, monsters[id].zh]]),
    ),
    blob: byId(BOT_AVATAR_PRESETS, (c, id) => c.plush[id]),
  },
}

const data = {
  // Bump when the operations change meaning, so an app can refuse a file it cannot draw.
  version: 1,
  grid: 512,
  feltPad: FELT_PAD,
  palettes,
  paths: [...paths.keys()],
  layers: [...layers.keys()].map((json) => JSON.parse(json)),
  figures,
}
const json = `${JSON.stringify(data)}\n`

const OUT = [
  'apps/ios/YuyuCode/Bots/BotFigures.json',
  'apps/android/app/src/main/assets/bot-figures.json',
]
// The iOS app's own string table, keeping its other entries where they are.
const STRINGS = 'apps/ios/YuyuCode/Resources/Yuyu.xcstrings'
const strings = JSON.parse(read(STRINGS))
const entry = ([english, chinese]) => ({
  extractionState: 'manual',
  localizations: {
    en: { stringUnit: { state: 'translated', value: english } },
    'zh-Hans': { stringUnit: { state: 'translated', value: chinese } },
  },
})
const iosText = {
  'bot.avatar.set': text.set,
  ...Object.fromEntries(
    Object.entries(text.sets).map(([id, pair]) => [`bot.avatar.sets.${id}`, pair]),
  ),
  'bot.avatar.outfit': text.outfit,
  ...Object.fromEntries(
    Object.entries(text.outfits).map(([id, pair]) => [`bot.avatar.outfits.${id}`, pair]),
  ),
  'bot.avatar.noOutfit': text.noOutfit,
  ...Object.fromEntries(
    Object.entries(text.names.geo).map(([id, pair]) => [`bot.avatar.${id}`, pair]),
  ),
  ...Object.fromEntries(
    Object.entries(text.names.blob).map(([id, pair]) => [`bot.avatar.plush.${id}`, pair]),
  ),
}
for (const [key, pair] of Object.entries(iosText)) strings.strings[key] = entry(pair)
// The Android app's, in English and Chinese as YuyuStrings picks them.
const kotlinPair = ([english, chinese]) =>
  `${JSON.stringify(english)} to ${JSON.stringify(chinese)}`
const kotlinMap = (entries, indent) =>
  `mapOf(\n${Object.entries(entries)
    .map(([id, value]) => `${indent}    "${id}" to ${value},`)
    .join('\n')}\n${indent})`
const pairs = (entries, indent) =>
  kotlinMap(
    Object.fromEntries(Object.entries(entries).map(([id, pair]) => [id, `(${kotlinPair(pair)})`])),
    indent,
  )
const kotlin = `// Generated by node tools/yuyu/bot-figures.mjs. Do not edit.
package com.anzhiyu.yuyucode.android.ui.bots

/** The Bot avatar sets, outfits and characters as the desktop names them, in English and Chinese. */
internal object BotFigureText {
    val set = ${kotlinPair(text.set)}
    val outfit = ${kotlinPair(text.outfit)}
    val noOutfit = ${kotlinPair(text.noOutfit)}
    val sets: Map<String, Pair<String, String>> = ${pairs(text.sets, '    ')}
    val outfits: Map<String, Pair<String, String>> = ${pairs(text.outfits, '    ')}
    val names: Map<String, Map<String, Pair<String, String>>> = ${kotlinMap(
      Object.fromEntries(
        Object.entries(text.names).map(([set, names]) => [set, pairs(names, '        ')]),
      ),
      '    ',
    )}
}
`
const files = [
  ...OUT.map((file) => [file, json]),
  [STRINGS, `${JSON.stringify(strings, null, 2)}\n`],
  [
    'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotFigureText.kt',
    kotlin,
  ],
]

const check = process.argv.includes('--check')
for (const [file, content] of files) {
  if (!check) writeFileSync(`${ROOT}${file}`, content)
  else if (read(file) !== content) {
    throw new Error(`Regenerate ${file} with node tools/yuyu/bot-figures.mjs`)
  }
}
console.log(
  `${Object.keys(figures).length} figures, ${data.layers.length} layers, ${data.paths.length} paths, ${(json.length / 1024).toFixed(0)} KB`,
)
