// Swift checks typed references against each target's catalogs. Also check the filenames and
// name lookups used at runtime, which can otherwise leave a blank image.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveXcodeTargets } from '../check-privacy.mjs'
import { extensions, iconNames } from './extensions.mjs'

const root = join(import.meta.dirname, '../..')
const names = Object.keys(JSON.parse(readFileSync(join(import.meta.dirname, 'icons.json'), 'utf8')))
const selected = iconNames(names)
for (const [catalog, icons] of Object.entries(extensions)) {
  for (const name of icons) {
    const folder = join(root, 'YuyuCode/Theme', catalog + '.xcassets', name + '.symbolset')
    const { symbols } = JSON.parse(readFileSync(join(folder, 'Contents.json'), 'utf8'))
    if (!names.includes(name) || !readFileSync(join(folder, symbols[0].filename)).length) {
      throw new Error(`Missing extension icon: ${name}`)
    }
  }
}

for (const { name, swiftFiles } of resolveXcodeTargets(root)) {
  if (!['YuyuShare', 'YuyuWidgets'].includes(name)) continue
  const table = readFileSync(join(root, name, 'IconNames.swift'), 'utf8')
  for (const icon of selected[name]) {
    const member = icon.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())
    if (!table.includes(`.${member}: "${icon}",`)) throw new Error(`${name} needs a mapping for ${icon}`)
  }
  for (const file of swiftFiles) {
    const source = readFileSync(file, 'utf8')
    for (const [, icon] of source.matchAll(/\b(?:UIImage\(named:|Image\((?:decorative:)?)\s*"([^"]+)"/g)) {
      if (names.includes(icon) && !selected[name].includes(icon)) throw new Error(`${file} needs ${icon}`)
    }
  }
  console.log(`${name}: checked ${selected[name].length} icons`)
}
