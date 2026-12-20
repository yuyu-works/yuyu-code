// Builds Yuyu Code's icons and pictures from the fish in this folder, in place of the Kettu ones
// upstream builds with tools/brand: the macOS icon (an Icon Composer document), the Windows and
// Linux icons, the selectable app icons (each the fish for now), the tray's images, the renderer's
// icon and mark, the web app's and the browser extension's icons, the onboarding's pictures, the
// macOS disk image's backgrounds, the iOS app's icons and welcome pictures, the Android app's
// icons and welcome pictures, and the HarmonyOS app's icons and welcome picture. fish.svg and
// fish-mono.svg are the logo on its 64-unit grid, mascot.png the 3D mascot. Run with
// `pnpm exec electron tools/yuyu/brand/build.mjs`, adding `--only=harmonyos` (or icons, tray,
// onboarding, dmg, ios, android) for one part.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { app, BrowserWindow, nativeImage } from 'electron'
import { DMG_LAYOUT } from '../../brand/dmg-layout.mjs'

// File names for every icon variant that an existing installation may select.
const APP_ICON_VARIANTS = [
  'yuyu',
  'ink',
  'paper',
  'orange-flat',
  'ink-sheets',
  'paper-sheets',
  'origami-yuyu',
  'origami-warm',
  'origami-orange',
  'origami-ink',
  'origami-paper',
  'origami-night',
  'origami-sage',
  'origami-indigo',
  'origami-rose',
]

const here = import.meta.dirname
const root = resolve(here, '../../..')

const TILE = '#FFFFFF'
const BLUE = '#007AFF'
const DEEP = '#003CFC'
// Apple's continuous corner comes close to a radius of this share of the tile.
const CORNER = 0.2237
// The logo's grid: the fish takes the middle 48 units of 64, three quarters of the tile.
const GRID = 64

const n = (v) => +v.toFixed(3)

/** The paths inside an SVG file, without its root element. */
function inner(file) {
  const text = readFileSync(join(here, file), 'utf8')
  return text.slice(text.indexOf('>') + 1, text.lastIndexOf('</svg>'))
}
const FISH = inner('fish.svg')
const FISH_MONO = inner('fish-mono.svg')

function svg(width, height, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}">${body}</svg>`
}

/** The fish on its 64-unit grid, `size` wide at x, y; `color` draws it in one color. */
function fish(x, y, size, color) {
  const body = color ? FISH_MONO.replaceAll('currentColor', color) : FISH
  return `<svg x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" viewBox="0 0 ${GRID} ${GRID}">${body}</svg>`
}

/** The fish alone, cropped to its 48 units, `size` wide at x, y. */
function mark(x, y, size, color) {
  const body = color ? FISH_MONO.replaceAll('currentColor', color) : FISH
  return `<svg x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" viewBox="8 8 48 48">${body}</svg>`
}

/** The white tile with the fish, `size` wide at x, y, with a hairline so it holds on white. */
function tile(x, y, size, { hairline = true } = {}) {
  const r = size * CORNER
  const line = hairline
    ? `<rect x="${n(x + 0.5)}" y="${n(y + 0.5)}" width="${n(size - 1)}" height="${n(size - 1)}" rx="${n(r - 0.5)}" fill="none" stroke="#000" stroke-opacity="0.08"/>`
    : ''
  return (
    `<rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="${n(r)}" fill="${TILE}"/>` +
    line +
    fish(x, y, size)
  )
}

/** The renderer's icon: the tile on a 1024 canvas with a 32 px margin, as upstream frames it. */
function tileSvg() {
  return `${svg(1024, 1024, tile(32, 32, 960, { hairline: false }) + `<rect x="32.5" y="32.5" width="959" height="959" rx="${n(960 * CORNER - 0.5)}" fill="none" stroke="#000" stroke-opacity="0.06"/>`)}\n`
}

/** Linux's icon, on Apple's grid before Liquid Glass: an 824 px tile on 1024 px with a soft shadow. */
function linuxIcon(size) {
  const k = size / 1024
  const t = 824 * k
  const body = `
<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="${n(10 * k)}" stdDeviation="${n(12 * k)}" flood-color="#000" flood-opacity="0.3"/></filter></defs>
<g filter="url(#s)">${tile((size - t) / 2, (size - t) / 2, t, { hairline: false })}</g>`
  return svg(size, size, body)
}

/** The Windows icon, and others the system shows as they are: the tile filling the canvas. */
function filledIcon(size) {
  return svg(size, size, tile(0, 0, size, { hairline: size >= 24 }))
}

/** A square icon the system rounds itself (iOS, maskable web icons): white to the edges. */
function squareIcon(size, share = 1) {
  const f = size * share
  return svg(
    size,
    size,
    `<rect width="${size}" height="${size}" fill="${TILE}"/>` +
      fish((size - f) / 2, (size - f) / 2, f),
  )
}

let window

async function load(markup, width, height, background = 'transparent') {
  window.setContentSize(width, height)
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:${background};overflow:hidden">${markup}</body></html>`
  await window.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`)
  const frames = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))'
  await window.webContents.executeJavaScript(
    `${frames}.then(() => Promise.all([document.fonts.ready, ...[...document.images].map((img) => img.decode())])).then(() => ${frames})`,
  )
}

/** The markup drawn `width` by `height`, as a PNG. */
async function render(markup, width, height) {
  await load(markup, width, height)
  const image = await window.webContents.capturePage({ x: 0, y: 0, width, height })
  const { width: w, height: h } = image.getSize()
  if (w !== width || h !== height)
    throw new Error(`Captured ${w}x${h}, expected ${width}x${height}`)
  return image.toPNG()
}

/** A PNG made again as WebP by the page's canvas, which Electron's images cannot write. */
async function webp(png, width, height, quality = 0.9) {
  await load('', width, height)
  const url = await window.webContents.executeJavaScript(`(async () => {
    const img = new Image()
    img.src = 'data:image/png;base64,${png.toString('base64')}'
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = ${width}
    canvas.height = ${height}
    canvas.getContext('2d').drawImage(img, 0, 0)
    return canvas.toDataURL('image/webp', ${quality})
  })()`)
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

/** An .ico holding each size as a PNG, which Windows reads from Vista on. */
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(pngs.length, 4)
  let offset = header.length
  pngs.forEach(({ size, data }, i) => {
    const entry = 6 + 16 * i
    header.writeUInt8(size >= 256 ? 0 : size, entry)
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(data.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...pngs.map((p) => p.data)])
}

async function icoOf(draw, sizes) {
  const pngs = []
  for (const size of sizes) pngs.push({ size, data: await render(draw(size), size, size) })
  return ico(pngs)
}

/** The tray's fish on a `canvas`-wide square, `share` of it wide; one color, or the logo's. */
function trayGlyph(size, { color, share = 1 } = {}) {
  const f = size * share
  return svg(size, size, mark((size - f) / 2, (size - f) / 2, f, color))
}

/** The macOS Icon Composer document: the fish over a white background, neither in glass. */
async function iconComposer(dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'Assets'), { recursive: true })
  writeFileSync(
    join(dir, 'Assets', 'fish.png'),
    await render(svg(1024, 1024, fish(0, 0, 1024)), 1024, 1024),
  )
  writeFileSync(
    join(dir, 'Assets', 'background.png'),
    await render(svg(1024, 1024, `<rect width="1024" height="1024" fill="${TILE}"/>`), 1024, 1024),
  )
  const layer = (name) => ({
    layers: [{ glass: false, 'image-name': `${name}.png`, name }],
    shadow: { kind: 'none', opacity: 0.5 },
  })
  const document = {
    groups: [layer('fish'), layer('background')],
    'supported-platforms': { squares: 'shared' },
  }
  writeFileSync(join(dir, 'icon.json'), `${JSON.stringify(document, null, 2)}\n`)
}

const WINDOWS_SIZES = [16, 24, 32, 48, 64, 128, 256]

async function appIcons() {
  const build = join(root, 'build')
  await iconComposer(join(build, 'icon.icon'))
  writeFileSync(join(build, 'icon.png'), await render(linuxIcon(1024), 1024, 1024))
  const linuxDir = join(build, 'icons')
  rmSync(linuxDir, { recursive: true, force: true })
  mkdirSync(linuxDir, { recursive: true })
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    writeFileSync(join(linuxDir, `${size}x${size}.png`), await render(linuxIcon(size), size, size))
  }
  const windows = await icoOf(filledIcon, WINDOWS_SIZES)
  writeFileSync(join(build, 'icon.ico'), windows)

  // Preferences keep upstream's IDs. appIconFileName maps them to these files.
  const linux512 = await render(linuxIcon(512), 512, 512)
  const appIconsDir = join(root, 'resources', 'app-icons')
  const renderer = join(root, 'src/renderer/src/assets')
  for (const variant of APP_ICON_VARIANTS) {
    writeFileSync(join(appIconsDir, `${variant}.png`), linux512)
    writeFileSync(join(appIconsDir, `${variant}.ico`), windows)
    const name = variant === 'yuyu' ? 'yuyu-icon.svg' : `yuyu-icon-${variant}.svg`
    writeFileSync(join(renderer, name), tileSvg())
  }
  // The mark without its tile.
  writeFileSync(join(renderer, 'yuyu-mark.svg'), `${svg(1024, 1024, mark(0, 0, 1024))}\n`)
  writeFileSync(join(renderer, 'yuyu-favicon.ico'), await icoOf(filledIcon, [16, 32, 48]))
  writeFileSync(
    join(renderer, 'yuyu-apple-touch-icon.png'),
    await render(squareIcon(180), 180, 180),
  )

  const web = join(root, 'src/renderer/web/public/icons')
  for (const size of [192, 512]) {
    const pad = size * 0.04
    writeFileSync(
      join(web, `icon-${size}.png`),
      await render(svg(size, size, tile(pad, pad, size - 2 * pad)), size, size),
    )
    // Maskable icons keep what matters in the middle 80 per cent.
    writeFileSync(
      join(web, `icon-maskable-${size}.png`),
      await render(squareIcon(size, 0.8), size, size),
    )
  }

  const extension = join(root, 'apps/browser-extension/public/icons')
  for (const size of [16, 32, 48, 128]) {
    writeFileSync(join(extension, `${size}.png`), await render(filledIcon(size), size, size))
  }
}

async function trayImages() {
  // Read by src/main/tray.ts. The macOS menu bar's template image and its colored twin on an
  // 18 pt canvas, masks Windows tints, and the glyph in the logo's colors, black and white for
  // Windows (.ico, filling the square) and Linux (PNG, on a 20 pt canvas).
  const tray = join(root, 'resources', 'tray')
  rmSync(tray, { recursive: true, force: true })
  mkdirSync(tray, { recursive: true })
  for (const [scale, suffix] of [
    [1, ''],
    [2, '@2x'],
  ]) {
    const size = 18 * scale
    writeFileSync(
      join(tray, `tray-menubar${suffix}.png`),
      await render(trayGlyph(size, { color: '#000', share: 16 / 18 }), size, size),
    )
    writeFileSync(
      join(tray, `tray-menubar-brand${suffix}.png`),
      await render(trayGlyph(size, { share: 16 / 18 }), size, size),
    )
  }
  for (const [size, suffix] of [
    [16, ''],
    [32, '@2x'],
    [48, '@3x'],
  ]) {
    writeFileSync(
      join(tray, `tray-mask${suffix}.png`),
      await render(trayGlyph(size, { color: '#fff' }), size, size),
    )
  }
  const TRAY_SIZES = [16, 20, 24, 32, 40, 48]
  for (const [name, color] of [
    ['brand', undefined],
    ['black', '#000'],
    ['white', '#fff'],
  ]) {
    writeFileSync(
      join(tray, `tray-${name}.ico`),
      await icoOf((size) => trayGlyph(size, { color }), TRAY_SIZES),
    )
    for (const [size, suffix] of [
      [24, ''],
      [48, '@2x'],
    ]) {
      writeFileSync(
        join(tray, `tray-${name}${suffix}.png`),
        await render(trayGlyph(size, { color, share: 16 / 20 }), size, size),
      )
    }
  }
  await trayFish()
}

/** The fish's paths as src/shared/yuyu/tray-fish.ts, for the tray glyphs Settings draws itself. */
async function trayFish() {
  const text = readFileSync(join(here, 'fish.svg'), 'utf8')
  const paths = (id) => {
    const group = text.match(new RegExp(`<g id="${id}"[^>]*>([\\s\\S]*?)</g>`))[1]
    return [...group.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]).join(' ')
  }
  const entries = ['body', 'eye', 'splash'].map((id) => `  ${id}: '${paths(id)}',\n`)
  const module = `// Made from tools/yuyu/brand/fish.svg by build.mjs beside it; run that again rather than change
// this file.

/**
 * The fish's body, eye and splash on the logo's 64-unit grid, for the tray glyphs Settings draws
 * and tints itself.
 */
export const TRAY_FISH_PATHS = {
${entries.join('')}} as const

/** Sets the fish's middle 48 units 16 wide on the tray glyph's 18, as the menu bar image has it. */
export const TRAY_FISH_TRANSFORM = 'translate(1 1) scale(0.333333) translate(-8 -8)'
`
  const file = join(root, 'src', 'shared', 'yuyu', 'tray-fish.ts')
  const prettier = await import('prettier')
  const options = await prettier.resolveConfig(file)
  writeFileSync(file, await prettier.format(module, { ...options, filepath: file }))
}

/**
 * The mascot with the specks its cut-out left around it taken away: any patch of pixels that are
 * not see-through, smaller than a droplet of its splash, goes.
 */
async function cleanMascot() {
  const source = readFileSync(join(here, 'mascot.png')).toString('base64')
  await load('', 64, 64)
  const url = await window.webContents.executeJavaScript(`(async () => {
    const img = new Image()
    img.src = 'data:image/png;base64,${source}'
    await img.decode()
    const w = img.naturalWidth, h = img.naturalHeight
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, w, h)
    const px = data.data
    const seen = new Int32Array(w * h).fill(-1)
    const sizes = []
    const queue = new Int32Array(w * h)
    for (let start = 0; start < w * h; start++) {
      if (seen[start] !== -1 || px[start * 4 + 3] < 24) continue
      const label = sizes.length
      let head = 0, tail = 0
      queue[tail++] = start
      seen[start] = label
      while (head < tail) {
        const p = queue[head++]
        const x = p % w, y = (p - x) / w
        for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
          if (q < 0 || seen[q] !== -1 || px[q * 4 + 3] < 24) continue
          seen[q] = label
          queue[tail++] = q
        }
      }
      sizes.push(tail)
    }
    for (let p = 0; p < w * h; p++) {
      const label = seen[p]
      if (label === -1 || sizes[label] < 4000) px[p * 4 + 3] = 0
    }
    ctx.putImageData(data, 0, 0)
    return canvas.toDataURL('image/png')
  })()`)
  return url.slice(url.indexOf(',') + 1)
}

const SKY = {
  day:
    'radial-gradient(circle 520px at 88% -8%, rgba(255,255,255,.95), rgba(255,255,255,0) 70%),' +
    'linear-gradient(180deg, #cfe3fa 0%, #e6f0fc 55%, #f5f9fe 100%)',
  night:
    'radial-gradient(circle 420px at 84% -6%, rgba(120,160,255,.28), rgba(120,160,255,0) 70%),' +
    'linear-gradient(180deg, #0b1630 0%, #13244a 60%, #1c3160 100%)',
}

/** A few stars in the top of a night sky, placed the same on every build. */
function stars(width, height) {
  let seed = 7
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const dots = []
  for (let i = 0; i < 70; i++) {
    const r = 0.6 + random() * 1.6
    dots.push(
      `<circle cx="${n(random() * width)}" cy="${n(random() * height * 0.55)}" r="${n(r)}" fill="#fff" opacity="${n(0.35 + random() * 0.5)}"/>`,
    )
  }
  return `<svg style="position:absolute;left:0;top:0" width="${width}" height="${height}">${dots.join('')}</svg>`
}

/**
 * The mascot standing on the foot of a `width` by `height` picture, a little smaller than it so
 * what surrounds the welcome's fox keeps its room, as a PNG.
 */
function standingMascot(mascot, width, height) {
  const size = Math.round(Math.min(width, height) * 0.84)
  return render(
    `<img src="data:image/png;base64,${mascot}" style="position:absolute;left:${n((width - size) / 2)}px;top:${n(height - size)}px;width:${size}px;height:${size}px">`,
    width,
    height,
  )
}

/** A sign-in scene without the fox: the sky of the `time` of day over upstream's drift, as a PNG. */
function scene(drift, time, width, height) {
  const markup =
    `<div style="position:absolute;inset:0;background:${SKY[time]}"></div>` +
    (time === 'night' ? stars(width, height) : '') +
    `<img src="${drift}" style="position:absolute;left:0;bottom:0;width:${width}px">`
  return render(markup, width, height)
}

async function onboarding() {
  // The welcome's pictures stood a fox on the drift; the mascot stands there now, resting on the
  // picture's foot as the fox's shadow did. The sign-in scenes showed the fox in the snow; they
  // keep the sky and the drift without it. The drifts themselves stay upstream's.
  const dir = join(root, 'src/renderer/src/assets/onboarding')
  const mascot = await cleanMascot()
  for (const [name, w, h] of [
    ['fox-waving', 1200, 1358],
    ['fox-looking-up', 1024, 1026],
  ]) {
    writeFileSync(join(dir, `${name}.webp`), await webp(await standingMascot(mascot, w, h), w, h))
  }
  for (const [name, w, h] of [
    ['scene-account', 1680, 946],
    ['scene-self-hosted', 1680, 560],
  ]) {
    for (const time of ['day', 'night']) {
      const drift = readFileSync(join(dir, `snow-drift-${time}.webp`)).toString('base64')
      const png = await scene(`data:image/webp;base64,${drift}`, time, w, h)
      writeFileSync(join(dir, `${name}-${time}.webp`), await webp(png, w, h, 0.86))
    }
  }
}

// The first-launch lines of a build that is not signed with a Developer ID, as upstream words them.
const FIRST_LAUNCH_LINES = [
  {
    question: 'Blocked on first launch? ',
    steps: ['System Settings', 'Privacy & Security', 'Open Anyway'],
  },
  {
    question: '首次打开被阻止？',
    steps: ['系统设置', '隐私与安全性', '仍要打开'],
  },
]
const SHIELD_ICON =
  `<svg width="18" height="18" viewBox="0 0 18 18">` +
  `<path d="M9 1.6 L15.2 3.9 V8.4 C15.2 12.3 12.6 15.3 9 16.5 C5.4 15.3 2.8 12.3 2.8 8.4 V3.9 Z" fill="none" stroke="${BLUE}" stroke-width="1.6" stroke-linejoin="round"/>` +
  `<path d="M9 5.6 V9.4" stroke="${BLUE}" stroke-width="1.7" stroke-linecap="round"/>` +
  `<circle cx="9" cy="12" r="1.05" fill="${BLUE}"/></svg>`

const escapeHtml = (text) => text.replaceAll('&', '&amp;')

/** The Inter the interface is set in, embedded so the page needs no font on the machine. */
function interFaceRule() {
  const file = createRequire(import.meta.url).resolve(
    '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  )
  const data = readFileSync(file).toString('base64')
  return `@font-face{font-family:'Inter Variable';font-weight:100 900;src:url(data:font/woff2;base64,${data}) format('woff2')}`
}

function firstLaunchCard() {
  const lines = FIRST_LAUNCH_LINES.map(({ question, steps }) => {
    const path = steps
      .map((step) => `<b>${escapeHtml(step)}</b>`)
      .join('<span class="sep"> › </span>')
    return `<span><span class="guide__q">${escapeHtml(question)}</span>${path}</span>`
  }).join('')
  return `<div class="guide">${SHIELD_ICON}<div class="guide__lines">${lines}</div></div>`
}

/** Bubbles rising from the app icon toward Applications, where upstream had a fox's paw prints. */
function bubbleTrail(width, height, cy) {
  const xs = [258, 287, 316, 345, 374]
  const bubbles = xs
    .map((x, i) => {
      const t = i / (xs.length - 1)
      const y = cy + 4 - 10 * Math.sin(Math.PI * t) + (i % 2 ? 4 : -4)
      const r = 3.2 + 2.6 * t
      return (
        `<circle cx="${x}" cy="${n(y)}" r="${n(r)}" fill="${BLUE}" fill-opacity="${n(0.1 + 0.18 * t)}" stroke="${BLUE}" stroke-opacity="${n(0.35 + 0.5 * t)}" stroke-width="1.2"/>` +
        `<circle cx="${n(x - r * 0.35)}" cy="${n(y - r * 0.35)}" r="${n(r * 0.28)}" fill="#fff" fill-opacity=".9"/>`
      )
    })
    .join('')
  return `<svg class="lyr" style="left:0;top:0;z-index:2" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bubbles}</svg>`
}

/** Soft waves along the foot of the window, in the logo's blues. */
function waves(width, height) {
  const wave = (y, amp, color, opacity) =>
    `<path d="M0 ${y} C ${width * 0.2} ${y - amp}, ${width * 0.35} ${y + amp}, ${width * 0.55} ${y} S ${width * 0.85} ${y - amp}, ${width} ${y} V ${height} H 0 Z" fill="${color}" fill-opacity="${opacity}"/>`
  return `<svg class="lyr" style="left:0;top:0" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${wave(height - 70, 14, BLUE, 0.07)}${wave(height - 46, 10, DEEP, 0.06)}${wave(height - 24, 8, BLUE, 0.08)}</svg>`
}

/**
 * The disk image's background at `scale` pixels to the point, drawn for the Finder window in
 * DMG_LAYOUT: a pale blue sky, a light behind the icon row, waves along the foot and bubbles
 * between the icons. `firstLaunch` adds the card that tells how to open a build macOS does not
 * trust yet.
 */
function dmgBackground(scale, firstLaunch) {
  const { width, height, app: icon } = DMG_LAYOUT
  const css =
    (firstLaunch ? interFaceRule() : '') +
    `*{box-sizing:border-box}` +
    `body{-webkit-font-smoothing:antialiased}` +
    `.dmg{position:relative;width:${width}px;height:${height}px;overflow:hidden;isolation:isolate;zoom:${scale};background:linear-gradient(180deg,#e3effd 0%,#f3f8fe 58%,#ffffff 100%)}` +
    `.lyr{position:absolute;pointer-events:none}` +
    `.veil{inset:0;background:radial-gradient(ellipse 330px 120px at 320px 196px,rgba(255,255,255,.8),rgba(255,255,255,0) 72%)}` +
    `.guide{position:absolute;z-index:2;left:50%;top:312px;transform:translateX(-50%);display:flex;align-items:center;gap:11px;padding:9px 16px 9px 12px;border-radius:13px;font:450 11px/15px 'Inter Variable','PingFang SC',sans-serif;letter-spacing:-.003em;white-space:nowrap;color:#2f3340;background:rgba(255,255,255,.8);backdrop-filter:blur(6px);box-shadow:0 0 0 .5px rgba(20,60,140,.16),0 4px 14px rgba(20,60,140,.10)}` +
    `.guide svg{flex:none}` +
    `.guide b{font-weight:620}` +
    `.guide .sep{opacity:.45;padding:0 1px}` +
    `.guide__lines{display:grid;gap:2px}` +
    `.guide__q{color:#6a7080}`
  return (
    `<style>${css}</style>` +
    `<div class="dmg">` +
    `<div class="lyr veil"></div>` +
    waves(width, height) +
    bubbleTrail(width, height, icon.y) +
    (firstLaunch ? firstLaunchCard() : '') +
    `</div>`
  )
}

/**
 * A PNG made again without its alpha channel, as iOS wants of app icons and upstream's pictures
 * are; what was see-through comes out black, so only opaque drawings go through here.
 */
function opaque(png) {
  const image = nativeImage.createFromBuffer(png)
  const { width, height } = image.getSize()
  const bgra = image.toBitmap()
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4
      const to = row + 1 + x * 3
      rows[to] = bgra[from + 2]
      rows[to + 1] = bgra[from + 1]
      rows[to + 2] = bgra[from]
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length)
    head.write(type, 4, 'ascii')
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])))
    return Buffer.concat([head, data, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bits per channel
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

async function widgetIcons() {
  const dir = join(root, 'apps/ios/YuyuWidgets/Assets.xcassets/YuyuIcon.imageset')
  for (const scale of [1, 2, 3]) {
    const size = 56 * scale
    writeFileSync(join(dir, `yuyu-icon@${scale}x.png`), await render(squareIcon(size), size, size))
  }
}

async function ios() {
  const iosApp = join(root, 'apps/ios/YuyuCode')
  // The Home Screen icon, an Icon Composer document like the macOS one.
  await iconComposer(join(iosApp, 'AppIcon.icon'))
  await widgetIcons()
  // The selectable icons also stand for the app beside its messages.
  const assets = join(iosApp, 'Resources/Assets.xcassets')
  const icon = opaque(await render(squareIcon(1024), 1024, 1024))
  const preview = {}
  for (const size of [120, 180]) preview[size] = opaque(await render(squareIcon(size), size, size))
  for (const entry of readdirSync(assets)) {
    if (entry.startsWith('AppIcon-') && entry.endsWith('.appiconset')) {
      writeFileSync(join(assets, entry, 'icon.png'), icon)
    } else if (entry.startsWith('AppIconPreview-') && entry.endsWith('.imageset')) {
      writeFileSync(join(assets, entry, 'preview@2x.png'), preview[120])
      writeFileSync(join(assets, entry, 'preview@3x.png'), preview[180])
    }
  }

  // The welcome's fox: the mascot in its place, standing on the picture's foot as on the desktop.
  const welcome = join(assets, 'Onboarding')
  const mascot = await cleanMascot()
  for (const [set, file, w, h] of [
    ['OnboardingFox', 'yuyu-fish.png', 1024, 1024],
    ['OnboardingFoxLookingUp', 'fox-looking-up.png', 1024, 1026],
    ['OnboardingFoxWaving', 'fox-waving.png', 1024, 1158],
    ['OnboardingSiteFox', 'site-fox.png', 128, 128],
  ]) {
    writeFileSync(join(welcome, `${set}.imageset`, file), await standingMascot(mascot, w, h))
  }
  // The sign-in scenes showed the fox in the snow; they keep a sky and upstream's drift without it.
  for (const [set, file, w, h] of [
    ['OnboardingSceneAccount', 'scene-account', 1500, 844],
    ['OnboardingSceneLocal', 'scene-local', 1500, 500],
  ]) {
    for (const time of ['day', 'night']) {
      const drift = readFileSync(
        join(welcome, 'OnboardingSnowDrift.imageset', `drift-${time}.png`),
      ).toString('base64')
      const png = await scene(`data:image/png;base64,${drift}`, time, w, h)
      writeFileSync(
        join(welcome, `${set}.imageset`, `${file}-${time}.jpg`),
        nativeImage.createFromBuffer(png).toJPEG(86),
      )
    }
  }
}

// Android's densities, as pixels to the dp.
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }

async function android() {
  const res = join(root, 'apps/android/app/src/main/res')
  for (const [density, scale] of Object.entries(DENSITIES)) {
    // The launcher's adaptive icon: its layers are 108 dp, of which the mask shows the middle 72,
    // so the fish's grid takes those 72 and the fish three quarters of them, as on iOS. The
    // monochrome layer is the fish in one color for themed icons; the single-layer icon, which
    // launchers before adaptive icons show, is the tile.
    const dir = join(res, `mipmap-${density}`)
    const layer = 108 * scale
    const f = 72 * scale
    const at = (layer - f) / 2
    writeFileSync(
      join(dir, 'ic_launcher_background.png'),
      opaque(
        await render(
          svg(layer, layer, `<rect width="${layer}" height="${layer}" fill="${TILE}"/>`),
          layer,
          layer,
        ),
      ),
    )
    writeFileSync(
      join(dir, 'ic_launcher_foreground.png'),
      await render(svg(layer, layer, fish(at, at, f)), layer, layer),
    )
    writeFileSync(
      join(dir, 'ic_launcher_monochrome.png'),
      await render(svg(layer, layer, fish(at, at, f, '#000')), layer, layer),
    )
    const legacy = 48 * scale
    const pad = legacy / 32
    writeFileSync(
      join(dir, 'ic_launcher.png'),
      await render(svg(legacy, legacy, tile(pad, pad, legacy - 2 * pad)), legacy, legacy),
    )
    // The status bar's icon: the fish alone in white, which the system tints.
    const glyph = 24 * scale
    writeFileSync(
      join(res, `drawable-${density}`, 'ic_notification_icon.png'),
      await render(svg(glyph, glyph, mark(0, 0, glyph, '#fff')), glyph, glyph),
    )
  }

  // The selectable icons keep upstream's names, each the fish, like the desktop's and iOS's; their
  // previews also stand for the app in its own screens.
  const pictures = join(res, 'drawable-nodpi')
  const icon = opaque(await render(squareIcon(1024), 1024, 1024))
  const preview = opaque(await render(squareIcon(180), 180, 180))
  for (const entry of readdirSync(pictures)) {
    if (entry.startsWith('ic_launcher_') && entry.endsWith('.png')) {
      writeFileSync(join(pictures, entry), icon)
    } else if (entry.startsWith('app_icon_preview_') && entry.endsWith('.png')) {
      writeFileSync(join(pictures, entry), preview)
    }
  }
  // The store's icon, framed as upstream frames it.
  writeFileSync(
    join(root, 'apps/android/store_icon.png'),
    await render(svg(512, 512, tile(16, 16, 480)), 512, 512),
  )

  // The welcome's fox and the sign-in scenes, as on iOS; the night scenes sit in their own folder.
  const mascot = await cleanMascot()
  for (const [name, w, h] of [
    ['onboarding_fox', 1024, 1024],
    ['onboarding_fox_looking_up', 1024, 1026],
    ['onboarding_fox_waving', 1024, 1158],
    ['onboarding_site_fox', 128, 128],
  ]) {
    writeFileSync(join(pictures, `${name}.png`), await standingMascot(mascot, w, h))
  }
  for (const [name, w, h] of [
    ['onboarding_scene_account', 1500, 844],
    ['onboarding_scene_local', 1500, 500],
  ]) {
    for (const [time, folder] of [
      ['day', 'drawable-nodpi'],
      ['night', 'drawable-night-nodpi'],
    ]) {
      const drift = readFileSync(join(res, folder, 'onboarding_snow_drift.png')).toString('base64')
      const png = await scene(`data:image/png;base64,${drift}`, time, w, h)
      writeFileSync(join(res, folder, `${name}.jpg`), nativeImage.createFromBuffer(png).toJPEG(86))
    }
  }
}

async function harmonyos() {
  const appMedia = join(root, 'apps/harmonyos/AppScope/resources/base/media')
  const entryMedia = join(root, 'apps/harmonyos/entry/src/main/resources/base/media')
  const icon = opaque(await render(squareIcon(1024), 1024, 1024))
  writeFileSync(join(appMedia, 'app_icon.png'), icon)
  writeFileSync(join(entryMedia, 'layered_image.png'), icon)
  writeFileSync(join(entryMedia, 'startIcon.png'), icon)
  writeFileSync(
    join(entryMedia, 'start_window_icon.png'),
    await render(svg(1024, 1024, fish(0, 0, 1024)), 1024, 1024),
  )
  const mascot = await cleanMascot()
  writeFileSync(join(entryMedia, 'onboarding_fox.png'), await standingMascot(mascot, 1024, 1024))
}

async function dmgBackgrounds() {
  // The Chinese line is set in PingFang SC, which only macOS has; elsewhere the files stay as is.
  if (process.platform !== 'darwin') {
    console.warn('Left the disk image backgrounds as they are: they are drawn on macOS only.')
    return
  }
  const build = join(root, 'build')
  for (const [name, firstLaunch] of [
    ['dmg-background', true],
    ['dmg-background-signed', false],
  ]) {
    for (const scale of [1, 2]) {
      const { width, height } = DMG_LAYOUT
      const png = await render(dmgBackground(scale, firstLaunch), width * scale, height * scale)
      writeFileSync(join(build, `${name}${scale === 1 ? '' : '@2x'}.png`), png)
    }
  }
}

async function main() {
  window = new BrowserWindow({
    show: false,
    transparent: true,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true },
  })
  const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7)
  if (!only || only === 'icons') await appIcons()
  if (!only || only === 'tray') await trayImages()
  if (!only || only === 'onboarding') await onboarding()
  if (!only || only === 'dmg') await dmgBackgrounds()
  if (!only || only === 'ios') await ios()
  if (only === 'widgets') await widgetIcons()
  if (!only || only === 'android') await android()
  if (!only || only === 'harmonyos') await harmonyos()
}

app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.dock?.hide()
app
  .whenReady()
  .then(main)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    },
  )
