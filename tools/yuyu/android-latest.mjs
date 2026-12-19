// @ts-check
// Writes D/android/latest.json, which the Android app reads to offer an update, for a release's
// signed APK. Its notes are the highlight of the release's notes, in Chinese and in English:
//
//   node tools/yuyu/android-latest.mjs <version> <apk> <notes.md> <published at, ISO 8601> > latest.json
//
// The address is the download service's, which leads to GitHub: the app takes no other host.

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { appCode } from './app-code.mjs'

const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/

/** The version code the Android app has for a version, as apps/android/app/build.gradle.kts counts. */
export function versionCode(/** @type {string} */ version) {
  const parts = VERSION.exec(version)
  if (!parts) throw new Error(`${version} is not X.Y.Z with a minor and patch below 100`)
  const [major, minor, patch] = parts.slice(1).map(Number)
  return major * 10000 + minor * 100 + patch
}

/**
 * The highlight under a heading, such as `### Highlight`, as one line: its bold title, a colon and
 * what follows it.
 * @param {string} notes
 * @param {string} heading
 * @param {string} colon
 */
export function highlightOf(notes, heading, colon) {
  const lines = notes.replace(/<!--[\s\S]*?-->/g, '').split('\n')
  const start = lines.findIndex((line) => line.trim() === `### ${heading}`)
  if (start < 0) throw new Error(`the notes have no ### ${heading}`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^#{1,3} |^<\/?details>|^<summary>/.test(line.trim()))
  const text = (end < 0 ? rest : rest.slice(0, end)).map((line) => line.trim()).filter(Boolean)
  const title = /^\*\*(.+)\*\*$/.exec(text[0] ?? '')?.[1]
  const body = (title ? text.slice(1) : text).join(' ')
  if (!title || !body)
    throw new Error(`### ${heading} is not a bold title with a sentence after it`)
  return `- **${title}**${colon}${body}`
}

/**
 * @param {{ version: string, size: number, sha256: string, publishedAt: Date, notes: string,
 *   downloads: string }} release
 */
export function androidLatest({ version, size, sha256, publishedAt, notes, downloads }) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`${sha256} is not a SHA-256`)
  if (!(size > 0)) throw new Error('the APK is empty')
  if (Number.isNaN(publishedAt.getTime())) throw new Error('the time it was published is not one')
  const zh = highlightOf(notes, '本次重点', '：')
  const en = highlightOf(notes, 'Highlight', ': ')
  return {
    version,
    versionCode: versionCode(version),
    tag: `v${version}`,
    url: `${downloads}/download/v${version}/Yuyu-Code-${version}.apk`,
    publishedAt: publishedAt.getTime(),
    size,
    sha256,
    notes: `## 中文\n\n${zh}\n\n## English\n\n${en}`,
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [version, apk, notesFile, published, ...rest] = process.argv.slice(2)
    if (!version || !apk || !notesFile || !published || rest.length > 0) {
      throw new Error('usage: android-latest.mjs <version> <apk> <notes.md> <published at>')
    }
    const bytes = readFileSync(apk)
    const { DOWNLOADS_URL } = await appCode('src/shared/yuyu/brand.ts')
    const latest = androidLatest({
      version,
      size: statSync(apk).size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      publishedAt: new Date(published),
      notes: readFileSync(notesFile, 'utf8'),
      downloads: DOWNLOADS_URL,
    })
    process.stdout.write(`${JSON.stringify(latest, null, 2)}\n`)
  } catch (error) {
    console.error(`android-latest: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
