// Writes dist-release/latest.json and dist-release/SHA256SUMS for the zips `pnpm build:release`
// made. The desktop app reads latest.json from the download service to offer unpacked installs an
// update (parseMirrorExtensionManifest in src/shared/browser-extension-updates.ts).

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const releaseDir = path.join(root, 'dist-release')
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

const assets = {}
const sums = []
for (const target of ['chrome', 'edge']) {
  const name = `yuyu-code-browser-connector-${version}-${target}.zip`
  const bytes = readFileSync(path.join(releaseDir, name))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const url = `https://yuyu-code-download.anzhiyu.com/extension/${version}/${name}`
  assets[target] = { name, url, size: bytes.length, sha256 }
  sums.push(`${sha256}  ${name}\n`)
}

const manifest = {
  version,
  tag: `v${version}`,
  publishedAt: new Date().toISOString(),
  notes: readFileSync(path.join(root, 'release-notes.md'), 'utf8').trim(),
  // Left out, the app would link a GitHub release tag that does not exist. There is no githubUrl
  // for the same reason: the app never asks GitHub for the extension.
  releaseUrl: 'https://code.anzhiyu.com/download/#extension',
  assets,
}

writeFileSync(path.join(releaseDir, 'SHA256SUMS'), sums.join(''))
writeFileSync(path.join(releaseDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Wrote latest.json and SHA256SUMS for ${version} -> ${releaseDir}`)
