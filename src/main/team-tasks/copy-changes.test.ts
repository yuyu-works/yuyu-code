import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ISOLATED_GIT_CONFIG_CONTENT,
  ISOLATED_GIT_CONFIG_SHA256,
} from '../../agent-host/team-isolation/clean-worktree'
import { readCopyChanges } from './copy-changes'

let dir: string, root: string, base: string
const id = '5120ef21-bf31-4a53-874a-767c8c4e1baa'
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const write = (file: string, value: string | Buffer) => writeFileSync(join(root, file), value)
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-copy-'))
  root = join(dir, 'team-isolation', 'runs', id, 'workspace')
  mkdirSync(root, { recursive: true })
  git('init', '-q', '--template=')
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true })
  mkdirSync(join(root, '.git', 'info'), { recursive: true })
  write('.git/config', ISOLATED_GIT_CONFIG_CONTENT)
  write('page name.txt', 'old\n')
  write('.gitignore', 'ignored\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'start')
  base = git('rev-parse', 'HEAD')
  write(
    '../worktree.json',
    JSON.stringify({ baseCommit: base, gitConfigSha256: ISOLATED_GIT_CONFIG_SHA256 }),
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('separates committed and pending work, exports the net result, and leaves the index and files alone', async () => {
  write('page name.txt', 'committed\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'print')
  write('page name.txt', 'staged\n')
  git('add', '.')
  write('page name.txt', 'latest\n')
  write('ignored', 'skip')
  write('new file.txt', 'new\n')
  write('image.bin', Buffer.from([0, 1, 2]))
  const index = readFileSync(join(root, '.git/index'))
  const result = await readCopyChanges(dir, id)
  expect(result.committed[0]?.patch).toContain('+committed')
  expect(result.pending.find((f) => f.path === 'page name.txt')?.patch).toContain('+latest')
  expect(result.pending.find((f) => f.path === 'image.bin')).toMatchObject({
    bytes: 3,
    kind: 'binary',
    patch: null,
  })
  expect(result.fileCount).toBe(3)
  expect(Buffer.from(result.patch!).toString()).not.toContain('ignored')
  expect(readFileSync(join(root, '.git/index'))).toEqual(index)
  expect(git('show', ':page name.txt')).toBe('staged')
  const other = join(dir, 'other')
  git('clone', '-q', '--no-local', root, other)
  git('-C', other, 'checkout', '-q', base)
  execFileSync('git', ['apply', '-'], { cwd: other, input: Buffer.from(result.patch!) })
  expect(readFileSync(join(other, 'page name.txt'), 'utf8')).toBe('latest\n')
  expect(readFileSync(join(other, 'new file.txt'), 'utf8')).toBe('new\n')
  expect(readFileSync(join(other, 'image.bin'))).toEqual(Buffer.from([0, 1, 2]))
})
it('warns about private text, shows only size for large files and reports a clean copy', async () => {
  expect((await readCopyChanges(dir, id)).fileCount).toBe(0)
  write('config', 'token = ' + 'x2'.repeat(12) + '\n')
  write('long.txt', 'w'.repeat(300000))
  const result = await readCopyChanges(dir, id)
  expect(result.sensitive).toBe(true)
  expect(result.pending.find((f) => f.path === 'long.txt')).toMatchObject({
    bytes: 300000,
    kind: 'large',
    patch: null,
  })
})
it('does not read outside registered copies or follow a replacement folder', async () => {
  await expect(readCopyChanges(dir, '../elsewhere')).rejects.toThrow()
  if (process.platform === 'win32') return
  rmSync(root, { recursive: true })
  symlinkSync(dir, root)
  await expect(readCopyChanges(dir, id)).rejects.toThrow()
})
it('limits the list without presenting an incomplete patch as exportable', async () => {
  for (let n = 0; n < 105; n++) write('bill' + n, 'item')
  expect(await readCopyChanges(dir, id)).toMatchObject({ limited: true, patch: null })
})

describe.skipIf(process.platform === 'win32')('slow Git startup', () => {
  it('reads files in parallel with at most six Git processes and preserves order', async () => {
    for (let i = 0; i < 12; i++) write('saved ' + i, 'version ' + i)
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'save')
    for (let i = 0; i < 12; i++) write('pending ' + i, 'draft ' + i)
    const expected = await readCopyChanges(dir, id)
    expect(expected.fileCount).toBe(24)

    const script = [
      '#!/bin/sh',
      'echo start >> "$0.log"',
      'sleep 0.15',
      'PATH="${PATH#*:}" git "$@"',
      'status=$?',
      'echo end >> "$0.log"',
      'exit "$status"',
    ].join('\n')
    writeFileSync(join(dir, 'git'), script, { mode: 0o755 })
    const actual = await readCopyChanges(dir, id, dir + ':' + process.env.PATH)

    let running = 0
    let peak = 0
    for (const event of readFileSync(join(dir, 'git.log'), 'utf8').trim().split('\n')) {
      running += event === 'start' ? 1 : -1
      peak = Math.max(peak, running)
    }
    expect(running).toBe(0)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(6)
    expect(actual.committed).toEqual(expected.committed)
    expect(actual.pending).toEqual(expected.pending)
    expect(Buffer.from(actual.patch!)).toEqual(Buffer.from(expected.patch!))
  }, 60_000)
})
