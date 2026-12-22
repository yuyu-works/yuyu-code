#!/usr/bin/env node
// Writes the text of the host's message templates (src/shared/message-templates.ts) for the phone
// apps, in English and Chinese, so that each says what a computer sends it in its own language. The
// text is the desktop catalogs' with Yuyu Code's name in it, as the desktop loads them. It has a
// file of its own, apart from the string files that a sync with Kettu resets; Android's build
// takes the iPhone's.
//
//   node tools/yuyu/host-messages.mjs          # write them
//   node tools/yuyu/host-messages.mjs --check  # exit 1 while they differ from the desktop's

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { ROOT, useRendererSources } from './bot-figures/loader.mjs'

useRendererSources()
const { marketFailureTemplates, templateRoots } = await import(
  `${ROOT}src/shared/message-templates.ts`
)
const { brandCatalog, brandResources } = await import(`${ROOT}src/shared/yuyu/brand-text.ts`)

const read = (file) => JSON.parse(readFileSync(`${ROOT}${file}`, 'utf8'))
const LANGUAGES = { en: 'en', zh: 'zh-CN' }
// Some params are ids that the apps put into words with these: a paused routine's plan window, the
// status of a session that is busy, and the mode an option switches Claude Code to.
const modes = Object.keys(read('src/shared/locales/en/host.json').claude.mode)
const ids = [
  'planWindow',
  'planWindowInText',
  'session.status',
  ...modes.map((mode) => `claude.mode.${mode}.name`),
]
const roots = { ...templateRoots, host: [...templateRoots.host, ...ids] }
// These leave out why, which the host's own words say, so the apps keep to those.
const lossy = ['bot_start_failed', 'git_status_failed']
const extra = Object.entries(read('src/shared/message-templates.json')).filter(
  ([key]) => !lossy.includes(key),
)
// The Marketplace's refusals come with the service's code, which the apps look up as
// `market.code.<code>`. These say only that something failed, where the host's own words say what.
const vague = ['unexpected', 'invalid', 'failed']
const marketCodes = Object.entries(marketFailureTemplates).filter(([code]) => !vague.includes(code))

/** Every text under a value of a catalog, by its key path. */
function* textsOf(key, value) {
  if (typeof value === 'string') yield [key, value]
  else for (const [name, item] of Object.entries(value)) yield* textsOf(`${key}.${name}`, item)
}

/** The messages in one language, by their key on the wire. */
function messages(locale) {
  const catalogs = Object.keys(roots).map((namespace) => [
    namespace,
    read(`src/shared/locales/${locale}/${namespace}.json`),
  ])
  const branded = brandResources({ [locale]: Object.fromEntries(catalogs) })[locale]
  const table = new Map([
    ...Object.entries(roots).flatMap(([namespace, keys]) =>
      keys.flatMap((root) => {
        const value = root.split('.').reduce((at, name) => at?.[name], branded[namespace])
        if (value === undefined) throw new Error(`${namespace}.json (${locale}) lost ${root}`)
        return [...textsOf(root, value)]
      }),
    ),
    ...Object.entries(
      brandCatalog(Object.fromEntries(extra.map(([key, text]) => [key, text[locale]])), locale),
    ),
  ])
  for (const [code, key] of marketCodes) table.set(`market.code.${code}`, table.get(key))
  return table
}

const texts = Object.entries(LANGUAGES).map(([language, locale]) => [language, messages(locale)])
const keys = [...new Set(texts.flatMap(([, table]) => [...table.keys()]))].sort()
// One message a line, so that a change to one reads as one.
const lines = keys.map((key) => {
  const text = texts.flatMap(([language, table]) =>
    table.has(key) ? [[language, table.get(key)]] : [],
  )
  // Chinese has no singular form.
  if (text.length < texts.length && !key.endsWith('_one'))
    throw new Error(`${key} lacks a language`)
  return `  ${JSON.stringify(key)}: ${JSON.stringify(Object.fromEntries(text))}`
})
const json = `{\n${lines.join(',\n')}\n}\n`

const files = [['apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/HostMessages.json', json]]

const check = process.argv.includes('--check')
for (const [file, content] of files) {
  const path = `${ROOT}${file}`
  if (!check) writeFileSync(path, content)
  else if (!existsSync(path) || readFileSync(path, 'utf8') !== content) {
    console.error(`${file} is behind the desktop's text: run node tools/yuyu/host-messages.mjs`)
    process.exitCode = 1
  }
}
console.log(`${keys.length} messages, ${(Buffer.byteLength(json) / 1024).toFixed(0)} KB`)
