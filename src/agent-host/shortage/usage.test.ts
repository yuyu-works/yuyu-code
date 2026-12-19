import { describe, expect, it } from 'vitest'
import { START_SLACK_MS } from '../process-tree'
import {
  isLinuxSystem,
  isMacSystem,
  listUsage,
  macProgram,
  parseMacPs,
  parseMacUsage,
  parseProcStat,
  parseProcStatus,
  parseWindowsUsage,
} from './usage'

describe('macOS', () => {
  it('reads ps with the user and the command', () => {
    const [first, ...others] = parseMacPs(
      [
        '  501   500   501    02:03   501  12345 /Applications/A B.app/Contents/MacOS/A B --flag',
        'garbage',
      ].join('\n'),
      1_000_000_000,
    )
    expect(others).toEqual([])
    expect(first).toMatchObject({
      pid: 501,
      ppid: 500,
      pgid: 501,
      uid: 501,
      rss: 12345 * 1024,
      args: '/Applications/A B.app/Contents/MacOS/A B --flag',
    })
    expect(first!.startedAt).toBe(1_000_000_000 - 123_000)
  })

  it('reads the footprint and the bytes written out of rusage_info_v2', () => {
    const figures = Buffer.alloc(160)
    figures.writeBigUInt64LE(6_400_000_000n, 72)
    figures.writeBigUInt64LE(123_456n, 152)
    const base64 = figures.toString('base64').slice(0, 216)
    const usage = parseMacUsage(`42\t${base64}\t7\t/opt/x/y\n43\tAAAA\t0\t\n`)
    expect([...usage]).toEqual([
      [42, { memory: 6_400_000_000, written: 123_456, responsible: 7, exe: '/opt/x/y' }],
    ])
  })

  it('finds the app of a Chrome that runs from a copy of itself', () => {
    const args = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --flag'
    const copy =
      '/private/var/folders/0r/x/X/com.google.Chrome.code_sign_clone/code_sign_clone.gQFM4r/Google Chrome.app.bundle/Contents/MacOS/Google Chrome'
    expect(macProgram(copy, args)).toBe(args)
    expect(macProgram('/usr/local/bin/node', 'node x.js')).toBe('/usr/local/bin/node')
    expect(macProgram(null, 'node x.js')).toBeNull()
  })

  it('takes the system’s services for the system, and Safari for an app', () => {
    expect(isMacSystem('/System/Library/CoreServices/WindowServer')).toBe(true)
    expect(isMacSystem('/usr/libexec/trustd')).toBe(true)
    expect(isMacSystem('/System/Applications/Mail.app/Contents/MacOS/Mail')).toBe(false)
    expect(
      isMacSystem('/System/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari'),
    ).toBe(false)
    expect(isMacSystem('/usr/local/bin/node')).toBe(false)
  })
})

describe('Linux', () => {
  it('reads a stat line whose name has spaces and brackets', () => {
    const fields = Array.from({ length: 40 }, (_, index) => String(index))
    fields[0] = 'S'
    expect(parseProcStat(`12 (a) b (c) ${fields.join(' ')}`)).toEqual({
      ppid: 1,
      pgid: 2,
      startTicks: 19,
    })
    expect(parseProcStat('')).toBeNull()
  })

  it('counts a process’s own memory and what was swapped out', () => {
    const status = [
      'Name:\tnode',
      'Uid:\t1000\t1000\t1000\t1000',
      'VmRSS:\t  9000 kB',
      'RssAnon:\t  2000 kB',
      'RssFile:\t  6900 kB',
      'RssShmem:\t  100 kB',
      'VmSwap:\t  400 kB',
    ].join('\n')
    expect(parseProcStatus(status)).toEqual({ uid: 1000, memory: 2500 * 1024 })
    expect(parseProcStatus('')).toBeNull()
  })

  it('tells services and the desktop from the user’s programs', () => {
    const user = '/user.slice/user-1000.slice/user@1000.service'
    expect(isLinuxSystem('0::/system.slice/docker.service')).toBe(true)
    expect(isLinuxSystem(`0::${user}/session.slice/org.gnome.Shell.service`)).toBe(true)
    expect(isLinuxSystem(`0::${user}/app.slice/app-firefox.scope`)).toBe(false)
  })
})

describe('Windows', () => {
  const ROOT = 'C:\\Windows'
  const line = (...fields: (string | number)[]): string => fields.join('\t')

  it('reads whose a process is, its start and its quoted command', () => {
    // 2026-01-01T00:00:00Z in 100 ns since 1601.
    const started = (BigInt(Date.UTC(2026, 0, 1)) + 11_644_473_600_000n) * 10_000n
    const exe = 'C:\\Program Files\\App\\app.exe'
    const [found] = parseWindowsUsage(
      line(10, 4, String(started), 1, 500, 70, exe, 'An App ', 'app.exe', `"${exe}" --open "a b"`),
      ROOT,
    )
    expect(found).toEqual({
      pid: 10,
      ppid: 4,
      pgid: 10,
      startedAt: Date.UTC(2026, 0, 1),
      own: true,
      memory: 500,
      written: 70,
      exe,
      argv: [exe, '--open', 'a b'],
      system: false,
      label: 'An App',
    })
  })

  it('keeps an owner it was not told apart from the user and from another', () => {
    const exe = 'D:\\tool.exe'
    const rows = parseWindowsUsage(
      [1, 0, '']
        .map((owner, at) => line(at + 10, 4, 1, owner, 1, 1, exe, ' ', 'tool.exe', exe))
        .join('\r\n'),
      ROOT,
    )
    expect(rows.map(({ own }) => own)).toEqual([true, false, null])
    expect(rows[0]).not.toHaveProperty('label')
  })

  it('counts what has no path, or sits in the Windows folder, as the system’s', () => {
    const rows = parseWindowsUsage(
      [
        line(4, 0, 0, '', 1, 1, '', '', 'System', ''),
        line(8, 4, 1, 1, 1, 1, 'c:\\windows\\explorer.exe', 'Explorer', 'explorer.exe', ''),
        line(9, 4, 1, 1, 1, 1, 'C:\\WindowsApps\\x.exe', 'X', 'x.exe', ''),
      ].join('\n'),
      ROOT,
    )
    expect(rows.map(({ system }) => system)).toEqual([true, true, false])
    expect(rows.map(({ argv }) => argv)).toEqual([['System'], ['explorer.exe'], ['x.exe']])
  })
})

describe('this computer', () => {
  it.skipIf(process.platform === 'win32')('finds this process with its figures', async () => {
    const rows = await listUsage(process.platform)
    const self = rows.find(({ pid }) => pid === process.pid)
    // On Linux also where the tests run in a service of the system, as they do in CI.
    expect(self).toMatchObject({ ppid: process.ppid, own: true, system: false })
    expect(self!.memory).toBeGreaterThan(10 * 1024 * 1024)
    expect(self!.argv.length).toBeGreaterThan(0)
    const startedAt = Date.now() - process.uptime() * 1000
    expect(Math.abs(self!.startedAt - startedAt)).toBeLessThanOrEqual(START_SLACK_MS)
    expect(rows.find(({ pid }) => pid === 1)?.own).toBe(process.getuid?.() === 0)
  })
})
