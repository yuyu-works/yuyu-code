import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

// The update keys are the one secret that can put an update on everybody's computer. These make
// throwaway ones, and run the README's own commands, in a home folder and a checkout of their own.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SAMPLES = ['latest-mac.yml', 'install.sh', 'yuyu-daemon-sha256sums.txt']
const NAMES = ['release', 'sources', 'harnesses'].flatMap((family) => [
  `${family}-current.pem`,
  `${family}-next.pem`,
])

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Place {
  home: string
  checkout: string
  keys: string
}

function makePlace(): Place {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'yuyu-update-keys-')))
  dirs.push(dir)
  const home = path.join(dir, 'home')
  const checkout = path.join(dir, 'checkout')
  mkdirSync(home, { mode: 0o700 })
  for (const file of [
    'tools/yuyu/update-keys.mjs',
    'tools/workflow/sign-update-files.mjs',
    'src/main/update-keys.json',
  ]) {
    mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true })
    copyFileSync(path.join(ROOT, file), path.join(checkout, file))
  }
  mkdirSync(path.join(checkout, 'release'))
  for (const name of SAMPLES) writeFileSync(path.join(checkout, 'release', name), name)
  return { home, checkout, keys: path.join(home, '.yuyu-code-keys') }
}

function run({ home, checkout }: Place, command: string, args: string[], env = {}) {
  const options = { cwd: checkout, env: { ...process.env, HOME: home, ...env } }
  return spawnSync(command, args, { ...options, encoding: 'utf8' })
}

const makeKeys = (place: Place, args: string[] = [], env = {}) =>
  run(place, process.execPath, ['tools/yuyu/update-keys.mjs', ...args], env)

function readmeBlocks(replacing = false): string[] {
  const readme = readFileSync(path.join(ROOT, 'tools/yuyu/README.md'), 'utf8')
  const keys = readme.slice(readme.indexOf('\n## Update keys\n'))
  const section = keys.split('\n### Replacing a key\n')[replacing ? 1 : 0]!
  return [...section.matchAll(/^( *)```sh\n([\s\S]*?)^ *```$/gm)].map(([, indent, body]) =>
    body!.replaceAll(new RegExp(`^${indent}`, 'gm'), ''),
  )
}

function readmeCommands(text: string, replacing = false): string {
  return readmeBlocks(replacing).find((block) => block.includes(text))!
}

function snapshot(dir: string) {
  return readdirSync(dir)
    .sort()
    .map((name) => [
      name,
      createHash('sha256')
        .update(readFileSync(path.join(dir, name)))
        .digest('hex'),
    ])
}

function preload(source: string) {
  return { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(source)}` }
}

function publicKey(file: string): string {
  const { x } = createPublicKey(readFileSync(file)).export({ format: 'jwk' })
  return Buffer.from(x!, 'base64url').toString('base64')
}

describe.runIf(process.platform === 'darwin')('the update keys', () => {
  it('are six files only their owner can open, with the public keys alone printed', () => {
    const place = makePlace()
    const { status, stdout, stderr } = makeKeys(place)
    expect(status, stderr).toBe(0)
    expect(readdirSync(place.home)).toEqual(['.yuyu-code-keys'])
    expect(readdirSync(place.keys).sort()).toEqual([...NAMES, 'update-keys.json'].sort())
    expect(statSync(place.keys).mode & 0o777).toBe(0o700)
    const keys = JSON.parse(stdout)
    for (const name of NAMES) {
      const file = path.join(place.keys, name)
      expect(statSync(file).mode & 0o777).toBe(0o600)
      const [family, slot] = path.basename(name, '.pem').split('-')
      expect(keys[family!][slot!]).toBe(publicKey(file))
      expect(stdout + stderr).not.toContain(readFileSync(file, 'utf8').split('\n')[1])
    }
  })

  it('stay out of Time Machine, which would copy them as they are', () => {
    const place = makePlace()
    expect(makeKeys(place).status).toBe(0)
    const attributes = execFileSync('xattr', [place.keys], { encoding: 'utf8' })
    expect(attributes).toContain('com.apple.metadata:com_apple_backup_excludeItem')
  })

  it.each(NAMES)('are replaced one at a time: %s', (name) => {
    const place = makePlace()
    const before = JSON.parse(makeKeys(place).stdout)
    const replaced = path.basename(name, '.pem')
    const [family, slot] = replaced.split('-') as [string, string]
    const { status, stdout, stderr } = makeKeys(place, ['--replace', replaced])
    expect(status, stderr).toBe(0)
    const after = JSON.parse(stdout)
    expect(after[family].next).not.toBe(before[family].next)
    const current = slot === 'current' ? before[family].next : before[family].current
    expect(after).toEqual({ ...before, [family]: { current, next: after[family].next } })
    expect(readFileSync(path.join(place.keys, 'update-keys.json'), 'utf8')).toBe(stdout)
    const [retired] = readdirSync(place.home).filter((entry) => entry.includes('.until-'))
    for (const file of NAMES) {
      const [ofFamily, ofSlot] = path.basename(file, '.pem').split('-') as [string, string]
      expect(publicKey(path.join(place.keys, file))).toBe(after[ofFamily][ofSlot])
      expect(statSync(path.join(place.keys, file)).mode & 0o777).toBe(0o600)
      expect(publicKey(path.join(place.home, retired!, file))).toBe(before[ofFamily][ofSlot])
    }
  })

  it('are replaced with those kept in the backup alone left there', () => {
    const place = makePlace()
    makeKeys(place)
    for (const name of NAMES) if (!name.startsWith('release-')) rmSync(path.join(place.keys, name))
    expect(makeKeys(place, ['--replace', 'release-current']).status).toBe(0)
    expect(readdirSync(place.keys).sort()).toEqual([
      'release-current.pem',
      'release-next.pem',
      'update-keys.json',
    ])
  })

  it('keep both backups when recovering two lost keys in the same second', () => {
    const place = makePlace()
    expect(makeKeys(place).status).toBe(0)
    for (const slot of ['current', 'next']) rmSync(path.join(place.keys, `release-${slot}.pem`))
    const clock = preload(`globalThis.Date = class extends Date {
      constructor() { super('2026-01-02T03:04:05Z') }
      static now() { return new Date().getTime() }
    }`)
    const original = snapshot(place.keys)
    const next = makeKeys(place, ['--replace', 'release-next'], clock)
    expect(next.status, next.stderr).toBe(0)
    const interim = snapshot(place.keys)
    const current = makeKeys(place, ['--replace', 'release-current'], clock)
    expect(current.status, current.stderr).toBe(0)
    expect(JSON.parse(current.stdout).release.current).toBe(JSON.parse(next.stdout).release.next)
    const backups = readdirSync(place.home)
      .filter((name) => name.startsWith('.yuyu-code-keys.until-'))
      .map((name) => snapshot(path.join(place.home, name)))
    expect(backups).toHaveLength(2)
    expect(backups).toEqual(expect.arrayContaining([original, interim]))
  })

  it.each(['restore', 'fail', 'occupied'])('protect the originals on swap failure (%s)', (mode) => {
    const place = makePlace()
    const folder = path.join(place.home, "signer's keys")
    expect(makeKeys(place, [folder]).status).toBe(0)
    const original = snapshot(folder)
    const failure = preload(`import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const rename = fs.renameSync
let calls = 0
fs.renameSync = (from, to) => {
  if (++calls === 2) {
    if ('${mode}' === 'occupied') fs.mkdirSync(to)
    throw new Error('failed swap')
  }
  if (calls === 3 && '${mode}' === 'fail') throw new Error('failed restore')
  return rename(from, to)
}
syncBuiltinESMExports()`)
    const result = makeKeys(place, ['--replace', 'release-next', folder], failure)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('failed swap')
    if (mode !== 'restore') {
      const backup = readdirSync(place.home).find((name) => name.includes('.until-'))!
      const retired = path.join(place.home, backup)
      expect(snapshot(retired)).toEqual(original)
      expect(result.stderr).toContain(retired)
      if (mode === 'occupied') {
        expect(readdirSync(folder)).toEqual([])
        rmSync(folder, { recursive: true })
      }
      const command = result.stderr.match(/^mv .+$/m)?.[0]
      expect(command).toBeDefined()
      expect(run(place, 'zsh', ['-c', command!]).status).toBe(0)
    }
    expect(readdirSync(place.home)).toEqual([path.basename(folder)])
    expect(snapshot(folder)).toEqual(original)
  })

  it('stay as they are when one cannot be replaced', () => {
    const place = makePlace()
    makeKeys(place)
    const next = path.join(place.keys, 'release-next.pem')
    copyFileSync(path.join(place.keys, 'sources-next.pem'), next)
    const wrong = makeKeys(place, ['--replace', 'release-current'])
    expect(wrong.stderr).toContain('release-next.pem is not the key')
    rmSync(next)
    const missing = makeKeys(place, ['--replace', 'release-current'])
    expect(missing.stderr).toContain('put it back from the backup')
    expect(wrong.status! + missing.status!).toBe(2)
    expect(readdirSync(place.home)).toEqual(['.yuyu-code-keys'])
    expect(makeKeys(place, ['--replace', 'release']).stderr).toContain('Usage')
    expect(makeKeys(place, ['']).stderr).toContain('Usage')
  })

  it('are not made where a folder takes over an access control list', () => {
    const place = makePlace()
    const rule = 'everyone allow list,search,readattr,read,file_inherit,directory_inherit'
    execFileSync('chmod', ['+a', rule, place.home])
    const { status, stdout, stderr } = makeKeys(place)
    expect(status).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toContain('access control list')
    expect(readdirSync(place.home)).toEqual([])
  })

  it('are not made in a folder that is there, such as one with such a list', () => {
    const place = makePlace()
    mkdirSync(place.keys, { mode: 0o700 })
    execFileSync('chmod', ['+a', 'everyone allow read,file_inherit', place.keys])
    expect(makeKeys(place).stderr).toContain('already there')
    expect(readdirSync(place.keys)).toEqual([])
  })

  it('are not made behind a link, the folder or one above it', () => {
    const place = makePlace()
    const elsewhere = path.join(place.checkout, 'elsewhere')
    mkdirSync(elsewhere, { mode: 0o700 })
    symlinkSync(elsewhere, place.keys)
    expect(makeKeys(place).status).toBe(1)
    const { status, stderr } = makeKeys(place, [path.join(place.keys, 'keys')])
    expect(status).toBe(1)
    expect(stderr).toContain('leads through a link')
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('are not made where others can put another folder in their place', () => {
    const place = makePlace()
    const open = path.join(place.home, 'open')
    mkdirSync(path.join(open, 'mine'), { recursive: true, mode: 0o700 })
    chmodSync(open, 0o777)
    const { status, stderr } = makeKeys(place, [path.join(open, 'mine', 'keys')])
    expect(status).toBe(1)
    expect(stderr).toContain(`Others can change ${open}`)
    expect(readdirSync(path.join(open, 'mine'))).toEqual([])
  })

  it('never join what a folder holds, a broken link included', () => {
    const place = makePlace()
    mkdirSync(place.keys, { mode: 0o700 })
    symlinkSync('missing', path.join(place.keys, 'harnesses-next.pem'))
    expect(makeKeys(place).status).toBe(1)
    expect(readdirSync(place.keys)).toEqual(['harnesses-next.pem'])
  })

  it('are all there or none, so a run that failed half way can be run again', () => {
    const place = makePlace()
    const failing = `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const write = fs.writeFileSync
let left = 3
fs.writeFileSync = (...args) => {
  if (left-- === 0) throw new Error('the disk is full')
  return write(...args)
}
syncBuiltinESMExports()`
    const { status, stdout, stderr } = makeKeys(place, [], preload(failing))
    expect(status).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toContain('the disk is full')
    expect(readdirSync(place.home)).toEqual([])
    expect(makeKeys(place).status).toBe(0)
  })
})

describe.runIf(process.platform === 'darwin')("the README's commands", () => {
  it.each(['bash', 'zsh'])('sign without printing the key while %s traces', (shell) => {
    const place = makePlace()
    const [generate, , ...firstUse] = readmeBlocks()
    expect(run(place, shell, ['-c', generate!]).status).toBe(0)
    for (const name of NAMES)
      if (name !== 'release-current.pem') rmSync(path.join(place.keys, name))
    // Capture the public table at build time without building Electron in the fixture.
    const build = 'pnpm() { test "$1" = build && cp src/main/update-keys.json built-keys.json; }'
    const traced = run(place, shell, ['-exc', [build, ...firstUse].join('\n')])
    expect(traced.status, traced.stderr).toBe(0)
    const built = JSON.parse(readFileSync(path.join(place.checkout, 'built-keys.json'), 'utf8'))
    expect(built).toEqual(
      JSON.parse(readFileSync(path.join(place.keys, 'update-keys.json'), 'utf8')),
    )
    const current = createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(built.release.current, 'base64').toString('base64url'),
      },
      format: 'jwk',
    })
    for (const name of SAMPLES) {
      const file = path.join(place.checkout, 'release', name)
      const message = Buffer.concat([Buffer.from(`${name}\n`), readFileSync(file)])
      const signature = Buffer.from(readFileSync(`${file}.sig`, 'utf8'), 'base64')
      expect(verify(null, message, current, signature), name).toBe(true)
    }
    const key = readFileSync(path.join(place.keys, 'release-current.pem'), 'utf8').split('\n')[1]
    expect(traced.stdout + traced.stderr).not.toContain(key)
  })

  it('keep the public keys when the keys are made a second time', () => {
    const place = makePlace()
    const command = readmeCommands('node tools/yuyu/update-keys.mjs\n')
    const first = run(place, 'zsh', ['-c', command])
    expect(first.status).toBe(0)
    expect(run(place, 'zsh', ['-c', command]).status).toBe(1)
    const kept = readFileSync(path.join(place.keys, 'update-keys.json'), 'utf8')
    expect(kept).toBe(first.stdout)
  })

  it('replace the release key, which signs once its public key is current', () => {
    const place = makePlace()
    const file = path.join(place.checkout, 'src/main/update-keys.json')
    const old = JSON.parse(makeKeys(place).stdout)
    writeFileSync(file, JSON.stringify(old))
    const replaced = run(place, 'zsh', ['-c', readmeCommands('--replace release-current', true)])
    expect(replaced.status, replaced.stderr).toBe(0)
    const sign = () => run(place, 'zsh', ['-c', readmeCommands('sign-update-files.mjs')])
    expect(sign().stderr).toContain('current release key does not accept')
    expect(run(place, 'zsh', ['-c', readmeCommands('cp ~/.yuyu-code-keys', true)]).status).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).release.current).toBe(old.release.next)
    expect(sign().status).toBe(0)
  })
})
