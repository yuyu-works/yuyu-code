import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { packageDaemon } from '../../tools/daemon/package.mjs'

it.each(['linux', 'darwin'] as const)('packs the %s clients and runtime', async (platform) => {
  const root = mkdtempSync(path.join(tmpdir(), 'daemon-package-'))
  const write = (file: string) => {
    const target = path.join(root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, '{}')
  }
  try {
    for (const file of [
      'LICENSE',
      'node/LICENSE',
      'node/bin/node',
      'out/daemon/main.cjs',
      'out/daemon/plugin-host.cjs',
      'out/daemon/quickjs.wasm',
      'out/web/index.html',
      'out/web/assets/shared.js',
      'out/viewers/document.js',
      'out/helpers/bridge',
      'node_modules/node-pty/build/Release/pty.node',
      'node_modules/node-pty/lib/index.js',
      'node_modules/node-pty/LICENSE',
      'node_modules/agent-device/dist/src/index.js',
      'node_modules/agent-device/dist/src/index.d.ts',
      'node_modules/@expo/serve-sim/dist/serve-sim.js',
      'node_modules/@expo/serve-sim/Sources/build.sh',
      'node_modules/@expo/serve-sim/src/index.ts',
    ]) {
      write(file)
    }
    for (const name of ['node-pty', 'agent-device', 'node-datachannel', '@expo/serve-sim']) {
      write(`node_modules/${name}/package.json`)
    }
    for (const target of ['linux-arm64-gnu', 'linux-arm64-musl', 'darwin-arm64']) {
      write(`node_modules/@node-datachannel/${target}/package.json`)
      write(`node_modules/@node-datachannel/${target}/node_datachannel.node`)
    }
    const { archive } = await packageDaemon({
      root,
      build: path.join(root, 'out'),
      out: path.join(root, 'dist'),
      node: path.join(root, 'node'),
      platform,
      arch: 'arm64',
    })
    const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
    const target = platform === 'linux' ? 'linux-arm64-gnu' : 'darwin-arm64'
    expect(files).toContain(`@node-datachannel/${target}/node_datachannel.node`)
    expect(files.match(/node_datachannel\.node/g)).toHaveLength(1)
    expect(files).toContain('web/assets/shared.js')
    expect(files).toContain('viewers/document.js')
    expect(files).toContain('agent-device/dist/src/index.js')
    expect(files).not.toContain('index.d.ts')
    expect(files.includes('serve-sim/dist/serve-sim.js')).toBe(platform === 'darwin')
    expect(files).not.toMatch(/serve-sim\/(Sources|src)\//)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
