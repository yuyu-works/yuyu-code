// Prepare the released plugin service, host bridge and sync engine for plugin-list.test.ts.
// The test scaffolding is shared, but even @shared imports must resolve inside the release.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

const release = 'bebae28de5fd6065d23bc0a9c415d78d95336357' // v0.2.13
const root = 'out/plugin-0.2.13'
const archive = execFileSync(
  'git',
  [
    'archive',
    release,
    'src/main',
    'src/agent-host',
    'src/shared',
    'src/remote-host/sync-relay.ts',
    'apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/BotPromptTags.json',
  ],
  { maxBuffer: 128 << 20 },
)
mkdirSync(root, { recursive: true })
execFileSync('tar', ['-x', '-C', root], { input: archive })
for (const file of ['src/agent-host/plugins/sync-fixture.ts', 'src/main/sync/test-plugins.ts']) {
  copyFileSync(file, join(root, file))
}
for (const file of readdirSync(join(root, 'src'), { recursive: true })) {
  if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
  const path = join(root, 'src', file)
  const text = readFileSync(path, 'utf8')
  if (!text.includes('@shared/')) continue
  const toShared = relative(dirname(file), 'shared').split(sep).join('/') || '.'
  writeFileSync(path, text.replaceAll('@shared/', `${toShared}/`))
}
