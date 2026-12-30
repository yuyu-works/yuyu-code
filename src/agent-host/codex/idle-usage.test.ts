import { describe, expect, it } from 'vitest'
import type { UsageRow } from '../shortage/usage'
import { hasIdleResources } from './idle-usage'

const run = { pid: 100, startedAt: 100_000 }
const limit = 600 * 1024 * 1024

function row(pid: number, ppid: number, argv: string[], memory = 0): UsageRow {
  return {
    pid,
    ppid,
    pgid: pid,
    startedAt: run.startedAt,
    own: true,
    argv,
    memory,
    exe: null,
    written: null,
    system: false,
  }
}

const server = row(100, 1, ['/bin/codex', 'app-server'])
const commands = new Set(['npx', '/opt/bin/my-server'])

describe('idle Codex resource check', () => {
  it('recognizes a configured stdio server under this app-server only', async () => {
    const rows = [
      server,
      row(101, 100, ['unrelated', 'npx'], limit + 1),
      row(102, 1, ['codex', 'app-server'], limit + 1),
      row(103, 102, ['/opt/bin/my-server']),
      { ...row(104, 100, ['npx']), startedAt: run.startedAt - 60_000 },
    ]
    const check = () => hasIdleResources('linux', run, commands, async () => rows)
    expect(await check()).toBe(false)
    rows.push(row(105, 100, ['/opt/bin/my-server']))
    expect(await check()).toBe(true)
  })

  it('counts npm exec for npx and follows Windows batch launchers', async () => {
    const rows = [server, row(101, 100, ['npm', 'exec', 'some-server'])]
    expect(await hasIdleResources('darwin', run, commands, async () => rows)).toBe(true)
    const windows = [
      row(100, 1, ['cmd.exe', '/c', 'codex.cmd', 'app-server']),
      row(101, 100, ['node.exe', 'codex.js', 'app-server']),
      row(102, 101, ['codex.exe', 'app-server']),
    ]
    const check = () => hasIdleResources('win32', run, new Set(['NPX.cmd']), async () => windows)
    expect(await check()).toBe(false)
    windows.push(
      row(103, 102, ['cmd.exe', '/c', 'npx.cmd', 'some-server']),
      row(104, 103, ['node.exe', 'C:\\npm\\bin\\npx-cli.js', 'some-server']),
    )
    expect(await check()).toBe(true)
  })

  it('checks the native server behind a Node launcher, excluding the launcher itself', async () => {
    const native = row(101, 100, ['/opt/bin/codex', 'app-server'], limit)
    const rows = [row(100, 1, ['node', '/bin/codex', 'app-server']), native]
    const check = () => hasIdleResources('darwin', run, new Set(['node']), async () => rows)
    expect(await check()).toBe(false)
    native.memory++
    expect(await check()).toBe(true)
  })

  it('does not count resources held by a reused pid', async () => {
    const other = { ...server, startedAt: run.startedAt + 60_000, memory: limit + 1 }
    expect(await hasIdleResources('linux', run, commands, async () => [other])).toBe(false)
  })

  it('relies on the caller’s idle checks when process inspection is unavailable', async () => {
    const unavailable = async () => {
      throw new Error('No process listing')
    }
    expect(await hasIdleResources('linux', run, commands, unavailable)).toBe(true)
    expect(await hasIdleResources('win32', run, commands, async () => [])).toBe(true)
  })
})
