// The app takes updates, download lists and manifests only under the keys it has built in, so they
// are ours: Kettu's never come back with a sync, and a file Kettu signed is no better than none.

import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { loadBundledProviderManifest } from '../../agent-host/providers/manifest'
import { ProviderLibrary } from '../../agent-host/providers/library'
import { REGION_KEYS } from '@shared/remote/relay-regions'
import { KETTU_KEYS, KETTU_REGION_KEYS, kettuKeysIn } from '../../../tools/yuyu/kettu-keys.mjs'
import KEYS from '../update-keys.json'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const FILE = 'src/main/update-keys.json'
const MARKET_KEY_FILE = 'src/agent-host/plugins/market-key.json'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-our-keys-'))
  dirs.push(dir)
  return dir
}

describe('the built-in update keys', () => {
  it('are six of our own', () => {
    const keys = Object.values(KEYS).flatMap((pair) => [pair.current, pair.next])
    expect(new Set(keys).size).toBe(6)
    expect(KETTU_KEYS).toHaveLength(6)
    expect(kettuKeysIn(KEYS)).toEqual([])
  })

  it('stay ours when a release of Kettu changes its own', () => {
    const dir = tempDir()
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        stdio: 'pipe',
      })
    }
    const commit = (text: string): void => {
      writeFileSync(path.join(dir, FILE), text)
      git('add', '.')
      git('commit', '-qm', 'keys')
    }
    git('init', '-qb', 'main')
    mkdirSync(path.dirname(path.join(dir, FILE)), { recursive: true })
    copyFileSync(path.join(ROOT, '.gitattributes'), path.join(dir, '.gitattributes'))
    commit('kettu 1\n')
    git('switch', '-qc', 'kettu')
    commit('kettu 2\n')
    git('switch', '-q', 'main')
    commit('ours\n')
    // As sync-upstream.mjs merges.
    const script = readFileSync(path.join(ROOT, 'tools/yuyu/sync-upstream.mjs'), 'utf8')
    expect(script).toContain("'merge.ours.driver=true'")
    git('-c', 'merge.ours.driver=true', 'merge', '-q', '--no-edit', 'kettu')
    expect(readFileSync(path.join(dir, FILE), 'utf8')).toBe('ours\n')
  })

  it('keeps market-key.json protected with merge=ours across upstream sync merges', () => {
    const dir = tempDir()
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        stdio: 'pipe',
      })
    }
    const commit = (text: string): void => {
      writeFileSync(path.join(dir, MARKET_KEY_FILE), text)
      git('add', '.')
      git('commit', '-qm', 'market-key')
    }
    git('init', '-qb', 'main')
    mkdirSync(path.dirname(path.join(dir, MARKET_KEY_FILE)), { recursive: true })
    copyFileSync(path.join(ROOT, '.gitattributes'), path.join(dir, '.gitattributes'))
    commit('{"publicKey":null}\n')
    git('switch', '-qc', 'kettu')
    commit('{"publicKey":null}\n# upstream\n')
    git('switch', '-q', 'main')
    commit('{"publicKey":"ours"}\n')
    git('-c', 'merge.ours.driver=true', 'merge', '-q', '--no-edit', 'kettu')
    expect(readFileSync(path.join(dir, MARKET_KEY_FILE), 'utf8')).toBe('{"publicKey":"ours"}\n')
  })
})

describe('the built-in region list keys', () => {
  /** The id and key pairs of the map that `opening` starts in a phone's source. */
  const builtIn = (file: string, opening: string, pair: RegExp): Record<string, string> => {
    const source = readFileSync(path.join(ROOT, file), 'utf8')
    const start = source.indexOf(opening)
    expect(start, `${file} has no "${opening}"`).toBeGreaterThan(-1)
    const body = source.slice(start + opening.length).split(/^\s*[)\]}];?$/m, 1)[0]!
    return Object.fromEntries([...body.matchAll(pair)].map(([, id, key]) => [id, key]))
  }
  const platforms = {
    desktop: REGION_KEYS,
    ios: builtIn(
      'apps/ios/Packages/YuyuKit/Sources/YuyuKit/Remote/RelayRegions.swift',
      'public static let keys: [String: String] = [',
      /"([^"]+)": "([^"]+)"/g,
    ),
    android: builtIn(
      'apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/remote/RelayRegions.kt',
      'val KEYS: Map<String, String> = mapOf(',
      /"([^"]+)" to "([^"]+)"/g,
    ),
    harmonyos: builtIn(
      'apps/harmonyos/yuyu_kit/src/main/ets/protocol/RelayRegions.ts',
      'export const REGION_SIGNING_KEYS: Record<string, string> = {',
      /'([^']+)': '([^']+)'/g,
    ),
  }

  it('are the same two on the desktop and mobile apps', () => {
    expect(Object.keys(REGION_KEYS)).toEqual(['yr1', 'yr2'])
    expect(new Set(Object.values(REGION_KEYS)).size).toBe(2)
    expect(platforms.ios).toEqual(REGION_KEYS)
    expect(platforms.android).toEqual(REGION_KEYS)
    expect(platforms.harmonyos).toEqual(REGION_KEYS)
  })

  it.each(Object.entries(platforms))('are none of Kettu’s on %s', (_, keys) => {
    expect(KETTU_REGION_KEYS).toHaveLength(2)
    expect(Object.values(keys).filter((key) => KETTU_REGION_KEYS.includes(key))).toEqual([])
  })
})

describe('a download service without a file under our keys', () => {
  const payload = Buffer.from(
    JSON.stringify({ ...loadBundledProviderManifest(), sequence: 1_000_000_000 }),
  )
  const foreign = JSON.stringify({
    payload: payload.toString('base64url'),
    signature: sign(null, payload, generateKeyPairSync('ed25519').privateKey).toString('base64url'),
  })

  it.each([
    ['has none', () => new Response('', { status: 404 })],
    ['has one signed with another key', () => new Response(foreign)],
  ])('leaves the bundled list in force after one request when it %s', async (_, answer) => {
    let asked = 0
    const library = new ProviderLibrary({
      userDataPath: tempDir(),
      saveSecretKey: async () => {},
      fetch: async () => {
        asked++
        return answer()
      },
    })
    await library.load()
    const presets = await library.presets({ refresh: true })
    expect(presets.source).toBe('bundled')
    expect(presets.sequence).toBe(loadBundledProviderManifest().sequence)
    expect(asked).toBe(1)
    library.stop()
  })
})
