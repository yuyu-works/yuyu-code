// Draws the mobile apps' boot icon from fish.svg: the white tile of 72 points with its 17-point
// corner and shadow, the 50-point fish inside, on a clear square. iOS shows it on its launch screen
// and on the app's boot screen, Android in its splash screen and the boot screen after it, so the
// icon stays put when the system's screen gives way to the app's. Needs `rsvg-convert` (librsvg);
// run with `node tools/yuyu/brand/boot.mjs` from the repository root.

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const here = import.meta.dirname
const root = resolve(here, '../../..')
const text = readFileSync(join(here, 'fish.svg'), 'utf8')
const FISH = text.slice(text.indexOf('>') + 1, text.lastIndexOf('</svg>'))

const TILE = 72
const RADIUS = 17
const FISH_SIZE = 50

/** The icon in the middle of a clear square `size` points wide. */
function icon(size) {
  const o = (size - TILE) / 2
  const f = o + (TILE - FISH_SIZE) / 2
  const k = FISH_SIZE / 48
  // The design's shadows: a 1-point ring, and one 8 below, blurred 22 and drawn in by 6.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs><filter id="s" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}"><feGaussianBlur stdDeviation="11"/></filter></defs>
<rect x="${o + 6}" y="${o + 14}" width="${TILE - 12}" height="${TILE - 12}" rx="${RADIUS - 6}" fill="rgb(0,90,220)" fill-opacity="0.34" filter="url(#s)"/>
<rect x="${o - 1}" y="${o - 1}" width="${TILE + 2}" height="${TILE + 2}" rx="${RADIUS + 1}" fill="rgb(0,60,160)" fill-opacity="0.07"/>
<rect x="${o}" y="${o}" width="${TILE}" height="${TILE}" rx="${RADIUS}" fill="#FFFFFF"/>
<g transform="translate(${f} ${f}) scale(${k}) translate(-8 -8)">${FISH}</g>
</svg>`
}

function png(markup, pixels, file) {
  mkdirSync(resolve(file, '..'), { recursive: true })
  const out = execFileSync('rsvg-convert', ['-w', String(pixels), '-h', String(pixels)], {
    input: markup,
  })
  writeFileSync(file, out)
}

// iOS: an image set drawn at its point size in the middle of the screen.
const IOS_SIZE = 128
const set = join(root, 'apps/ios/YuyuCode/Resources/Assets.xcassets/BootIcon.imageset')
const images = []
for (const scale of [1, 2, 3]) {
  const name = `boot-icon@${scale}x.png`
  png(icon(IOS_SIZE), IOS_SIZE * scale, join(set, name))
  images.push({ filename: name, idiom: 'universal', scale: `${scale}x` })
}
writeFileSync(
  join(set, 'Contents.json'),
  `${JSON.stringify({ images, info: { author: 'xcode', version: 1 } }, null, 2)}\n`,
)

// Android: the splash screen's icon without a background is drawn 288 dp wide, masked to a circle
// of 192 dp that the tile and its shadow fit in.
const ANDROID_SIZE = 288
const res = join(root, 'apps/android/app/src/main/res')
for (const [dpi, scale] of [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
]) {
  png(icon(ANDROID_SIZE), ANDROID_SIZE * scale, join(res, `drawable-${dpi}/boot_icon.png`))
}
