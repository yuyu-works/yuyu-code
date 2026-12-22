// Transform tracked Git objects, never a checkout of upstream code. A release and the initial
// migration go through the same rules, with paths relative to the monorepo in both cases.
import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as android from './rename/android.mjs'
import * as desktop from './rename/desktop.mjs'
import * as harmonyos from './rename/harmonyos.mjs'
import * as ios from './rename/ios.mjs'
import * as services from './rename/services.mjs'

function rules(path) {
  if (path.startsWith('apps/ios/')) return ios
  if (path.startsWith('apps/android/')) return android
  if (path.startsWith('apps/harmonyos/')) return harmonyos
  if (path.startsWith('services/relay/') || path.startsWith('apps/browser-extension/'))
    return services
  if (path.startsWith('tools/yuyu/') || path.startsWith('services/')) return null
  return desktop
}

// These preset renderers and bitmaps have been superseded by our shared vector data.
// Match after renaming so both standalone mobile repositories and the monorepo agree.
const replacedAvatars = new Set([
  'src/renderer/src/features/bots/bot-figure.tsx',
  'src/renderer/src/features/bots/bot-figure.css',
  'src/renderer/src/features/bots/bot-figures.ts',
  'apps/ios/YuyuCode/Bots/BotOrigamiFigures.swift',
  'apps/ios/YuyuCode/Bots/BotOrigamiMotion.swift',
  'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotOrigamiFigures.kt',
  ...['bear', 'cat', 'fox', 'koala', 'owl', 'penguin', 'rabbit', 'shiba'].map(
    (name) => `apps/android/app/src/main/res/drawable-nodpi/bot_avatar_${name}.webp`,
  ),
  'apps/harmonyos/yuyu_kit/src/main/ets/model/BotFigures.ts',
  'apps/harmonyos/assets/lockup-horizontal.svg',
  'apps/harmonyos/assets/lockup-horizontal-dark.svg',
  'apps/harmonyos/assets/mobile-light.webp',
  'apps/harmonyos/assets/mobile-dark.webp',
])

export function renamePath(path) {
  // Our Chinese READMEs are README.md, so a change to upstream's would conflict with a file we do
  // not have. The sync still lists what changes in its English ones.
  if (/(^|\/)README\.zh-CN\.md$/.test(path)) return null
  const rule = rules(path)
  const renamed = rule ? rule.renamePath(path) : path
  return replacedAvatars.has(renamed) ? null : renamed
}

function renameText(path, text) {
  if (/\/?LICENSE(?:-EXCEPTION)?$/.test(path)) return text
  if (path === 'tools/yuyu/leaks-baseline.json') {
    const baseline = JSON.parse(text)
    const entries = Object.entries(baseline.source).map(([name, counts]) => [
      renamePath(name),
      counts,
    ])
    baseline.source = Object.fromEntries(
      entries.filter(([name]) => name).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    )
    return JSON.stringify(baseline, null, 2) + '\n'
  }
  // Independent channels also need rewriting in already migrated trees with no upstream name.
  if (path === 'src/shared/yuyu/brand.ts') {
    text = text.replace(
      /\bPLUGINS_RELEASES_URL\s*=\s*RELEASES_URL\b/g,
      "PLUGINS_RELEASES_URL = 'https://github.com/yuyu-works/native-plugins/releases'",
    )
  }
  if (path.startsWith('src/main/native-plugins/') || path.startsWith('tools/workflow/')) {
    text = text.replace(
      /github\.com\/yuyu-works\/yuyu-code\/releases\/download\/(?=dynamic-island-|remote-desktop-)/g,
      'github.com/yuyu-works/native-plugins/releases/download/',
    )
  }
  if (path === '.gitattributes') {
    return text
      .replaceAll('apps/ios/Kettu/', 'apps/ios/YuyuCode/')
      .replaceAll('/assets/kettu-', '/assets/yuyu-')
  }
  if (/^apps\/(android|ios)\/(README(\.en)?|AGENTS|CLAUDE|SECURITY)\.md$/.test(path)) {
    return text
      .replaceAll('assets/kettu-icon.svg', 'assets/yuyu-icon.svg')
      .replaceAll(':kettu-kit', ':yuyu-kit')
      .replaceAll('sh/kettu/android/', 'com/anzhiyu/yuyucode/android/')
      .replaceAll('sh.kettu.android', 'com.anzhiyu.yuyucode.android')
      .replace(/Kettu(?=Widgets|Notifications|Share|Kit|Highlight|Terminal)/g, 'Yuyu')
      .replaceAll('Kettu.xcodeproj', 'YuyuCode.xcodeproj')
      .replaceAll('`Kettu` app target', '`YuyuCode` app target')
      .replaceAll(' -r Kettu ', ' -r YuyuCode ')
  }
  return rules(path)?.renameText(path, text) ?? text
}

const git = (args, options = {}) =>
  execFileSync('git', args, { maxBuffer: 256 << 20, encoding: 'utf8', ...options })

// Read in batches and hash the changed blobs together. Reuse everything else byte for byte,
// including binary assets, symlinks, submodules and executable bits.
function rewrite(files, dir) {
  const changed = []
  const regular = files.filter(({ mode }) => mode.startsWith('100'))
  for (let i = 0; i < regular.length; i += 256) {
    const batch = regular.slice(i, i + 256)
    const data = git(['cat-file', '--batch'], {
      input: batch.map(({ oid }) => oid + '\n').join(''),
      encoding: null,
    })
    let offset = 0
    for (const file of batch) {
      const end = data.indexOf(10, offset)
      const [oid, type, size] = data.toString('ascii', offset, end).split(' ')
      if (oid !== file.oid || type !== 'blob') throw new Error(`Cannot read ${file.path}`)
      const blob = data.subarray(end + 1, end + 1 + Number(size))
      offset = end + 2 + Number(size)
      if (blob.includes(0) || !isUtf8(blob)) continue
      const before = blob.toString()
      const after = renameText(file.path, before)
      if (after === before) continue
      const name = join(dir, String(changed.length))
      writeFileSync(name, after)
      changed.push({ file, name })
    }
  }
  if (!changed.length) return
  const hashes = git(['hash-object', '-w', '--no-filters', '--stdin-paths'], {
    input: changed.map(({ name }) => name + '\n').join(''),
  })
    .trim()
    .split('\n')
  for (const [i, { file }] of changed.entries()) file.oid = hashes[i]
}

export function renamedTree(ref, prefix = '') {
  const listing = git(['ls-tree', '-rz', ref])
  const paths = new Set()
  const files = []
  for (const line of listing.split('\0').filter(Boolean)) {
    const tab = line.indexOf('\t')
    const [mode, , oid] = line.slice(0, tab).split(' ')
    const path = (prefix ? prefix + '/' : '') + line.slice(tab + 1)
    const target = renamePath(path)
    if (target === null) continue
    const key = target.normalize('NFC').toLowerCase()
    if (paths.has(key)) throw new Error(`Rename collision: ${target}`)
    paths.add(key)
    files.push({ path, target, mode, oid })
  }
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-rename-'))
  try {
    rewrite(files, dir)
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
    const input = files.map(({ mode, oid, target }) => `${mode} ${oid}\t${target}\0`).join('')
    git(['update-index', '-z', '--index-info'], { env, input })
    return git(['write-tree'], { env }).trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.chdir(git(['rev-parse', '--show-toplevel']).trim())
  if (git(['status', '--porcelain'])) throw new Error('Start with a clean working tree')
  const tree = renamedTree('HEAD')
  if (tree === git(['rev-parse', 'HEAD^{tree}']).trim()) console.log('Already renamed.')
  else {
    git(['read-tree', '-m', '-u', 'HEAD', tree])
    console.log(`Staged ${tree}. Review and commit the migration.`)
  }
}
