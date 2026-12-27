// @ts-check
// Use the host architecture, as the other macOS helpers do. The executable
// starts on Electron's minimum macOS and reports unsupported below 14.2.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const destination = process.argv[2]
const test = destination === '--test'
const name = 'computer-window'

if (process.platform === 'darwin') {
  if (!destination) throw new Error('usage: node build.mjs <destination directory> | --test')
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch
  if (arch !== 'arm64' && arch !== 'x86_64') throw new Error('Unsupported Mac architecture')
  const work = mkdtempSync(join(tmpdir(), name + '-'))
  try {
    const output = join(work, name)
    execFileSync(
      'xcrun',
      [
        '--sdk',
        'macosx',
        'swiftc',
        '-parse-as-library',
        '-module-cache-path',
        join(work, 'modules'),
        '-swift-version',
        '5',
        '-target',
        arch + '-apple-macos13.0',
        '-O',
        '-o',
        output,
        join(here, 'Sources/Window.swift'),
        join(here, 'Sources/SystemShortcuts.swift'),
        ...(test
          ? []
          : [join(here, 'Sources/Input.swift'), join(here, 'Sources/SystemKeys.swift')]),
        join(here, test ? 'Tests/WindowTests.swift' : 'Sources/Capture.swift'),
      ],
      { stdio: 'inherit' },
    )
    if (test) {
      execFileSync(output, { stdio: 'inherit' })
    } else {
      const target = resolve(destination, name)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(output, target)
      chmodSync(target, 0o755)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
