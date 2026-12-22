#!/usr/bin/env node
// Writes the plush set's felt for the phone apps: for each shape, the desktop app's own painter
// (felt-paint.ts) draws its pair of gray images in headless Chrome, a mask the body color shows
// through and the light and shade laid over it. The apps color the mask themselves, so one pair
// serves every palette. Canvas drawing differs a little between machines, so this is run by hand
// when the felt or a shape changes, not checked in CI.
//
//   node tools/yuyu/bot-felt.mjs [path to Chrome]

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { ROOT, useRendererSources } from './bot-figures/loader.mjs'

useRendererSources()
const { BOT_AVATAR_PRESETS } = await import(`${ROOT}src/shared/bots.ts`)

const CHROME = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const yuyu = `${ROOT}src/renderer/src/features/bots/yuyu/`
const IOS = `${ROOT}apps/ios/YuyuCode/Resources/Assets.xcassets/BotFelt`
const ANDROID = `${ROOT}apps/android/app/src/main/assets/bot-felt`
const HARMONYOS = `${ROOT}apps/harmonyos/entry/src/main/resources/rawfile/bot-felt`

const transpile = (file) =>
  ts.transpileModule(readFileSync(`${yuyu}${file}`, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText

/** The tokens the painter reads from the page, as the light theme defines them first. */
function tokens() {
  const css = readFileSync(`${ROOT}src/renderer/src/styles/tokens.css`, 'utf8')
  const out = {}
  for (const name of ['--bot-figure-light', '--bot-figure-ink', '--bot-figure-felt-shade']) {
    const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css)
    if (!m) throw new Error(`tokens.css lost ${name}`)
    out[name] = m[1].trim()
  }
  return out
}

// Runs in the page: the painter's modules from data URLs, every shape painted to the end, and each
// image read back as base64.
const PAGE = async (rig, painter, presets, vars) => {
  for (const [name, value] of Object.entries(vars)) {
    globalThis.document.documentElement.style.setProperty(name, value)
  }
  // A quote would end the import's string, and encodeURIComponent leaves quotes as they are.
  const url = (code) => `data:text/javascript,${encodeURIComponent(code).replace(/'/g, '%27')}`
  const { paint } = await import(url(painter.replace("from './rig'", `from '${url(rig)}'`)))
  const base64 = async (blobUrl) => {
    const bytes = new Uint8Array(await (await fetch(blobUrl)).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    }
    return btoa(text)
  }
  const out = {}
  for (const preset of presets) {
    const steps = paint(preset)
    let step = steps.next()
    while (!step.done) step = steps.next()
    if (!step.value) throw new Error(`No felt for ${preset}`)
    const felt = await step.value
    out[preset] = { dye: await base64(felt.dye), shade: await base64(felt.shade) }
  }
  return JSON.stringify(out)
}

async function chrome() {
  const profile = mkdtempSync(join(tmpdir(), 'bot-felt-'))
  const child = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  // Chrome's helpers keep writing to the profile for a moment after it is told to quit.
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await exited
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  try {
    const port = await new Promise((resolve, reject) => {
      let text = ''
      child.stderr.on('data', (chunk) => {
        text += chunk
        const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(text)
        if (m) resolve(m[1])
      })
      child.on('exit', () => reject(new Error(`Chrome quit: ${text}`)))
    })
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const page = pages.find((p) => p.type === 'page')
    if (!page) throw new Error('Chrome has no page')
    return { socket: page.webSocketDebuggerUrl, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

function evaluate(socketUrl, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl)
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      )
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data)
      if (message.id !== 1) return
      socket.close()
      const { result, exceptionDetails } = message.result ?? {}
      if (exceptionDetails || !result) {
        reject(new Error(JSON.stringify(exceptionDetails ?? message.error)))
      } else resolve(result.value)
    }
    socket.onerror = () => reject(new Error('Lost Chrome'))
  })
}

const args = [transpile('rig.ts'), transpile('felt-paint.ts'), BOT_AVATAR_PRESETS, tokens()]
const browser = await chrome()
let felts
try {
  felts = JSON.parse(await evaluate(browser.socket, `(${PAGE})(...${JSON.stringify(args)})`))
} finally {
  await browser.stop()
}

const info = { author: 'xcode', version: 1 }
const json = (value) => `${JSON.stringify(value, null, 2)}\n`
rmSync(IOS, { recursive: true, force: true })
rmSync(ANDROID, { recursive: true, force: true })
rmSync(HARMONYOS, { recursive: true, force: true })
mkdirSync(IOS, { recursive: true })
mkdirSync(ANDROID, { recursive: true })
mkdirSync(HARMONYOS, { recursive: true })
writeFileSync(`${IOS}/Contents.json`, json({ info }))
let bytes = 0
for (const [preset, felt] of Object.entries(felts)) {
  for (const kind of ['dye', 'shade']) {
    const png = Buffer.from(felt[kind], 'base64')
    const name = `${preset}-${kind}.png`
    const set = `${IOS}/bot-felt-${preset}-${kind}.imageset`
    mkdirSync(set)
    writeFileSync(`${set}/${name}`, png)
    writeFileSync(
      `${set}/Contents.json`,
      json({ images: [{ filename: name, idiom: 'universal' }], info }),
    )
    writeFileSync(`${ANDROID}/${name}`, png)
    writeFileSync(`${HARMONYOS}/${name}`, png)
    bytes += png.length
  }
}
console.log(`${Object.keys(felts).length} shapes, ${(bytes / 1024).toFixed(0)} KB per app`)
