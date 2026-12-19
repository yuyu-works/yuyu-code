import { describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import type { ServingProcess } from '../agents'
import type { ProcessControl, runTool } from '../process-tree'
import { ShortageProcesses } from './processes'
import { endScript } from './windows-end'
import type { UsageRow } from './usage'

const MB = 1024 * 1024

const row = (
  pid: number,
  ppid: number,
  command: string,
  more: Partial<UsageRow> = {},
): UsageRow => {
  const argv = command.split(' ')
  return {
    pid,
    ppid,
    pgid: pid,
    startedAt: 1_000_000 + pid * 10,
    own: true,
    memory: 200 * MB,
    written: null,
    exe: argv[0]!.startsWith('/') ? argv[0]! : `/usr/bin/${argv[0]}`,
    argv,
    system: false,
    ...more,
  }
}

const MAIN = row(100, 1, '/opt/yuyu-code/yuyu-code')
const HOST = row(101, 100, '/opt/yuyu-code/yuyu-code --type=utility')
const AGENT = row(110, 101, 'claude')
const BUILD = row(120, 110, 'bash -c cargo_build', { memory: 500 * MB })
const COMPILER = row(121, 120, 'rustc main.rs', { pgid: 120, memory: 2000 * MB })
const BROWSER = row(130, 1, '/usr/lib/firefox/firefox', { memory: 3000 * MB })
const TAB = row(131, 130, '/usr/lib/firefox/firefox -contentproc', { pgid: 130 })

/** A computer whose processes end when they are told to, unless they are stubborn. */
function computer(
  rows: UsageRow[],
  {
    platform = 'linux' as Platform,
    stubborn = [] as number[],
    run = vi.fn<typeof runTool>(async () => ''),
  } = {},
) {
  const state = { rows, now: 0 }
  const sent: [number, NodeJS.Signals][] = []
  const end = (gone: (item: UsageRow) => boolean): void => {
    state.rows = state.rows.filter((item) => !gone(item))
  }
  const control: ProcessControl = {
    platform,
    list: async () => state.rows,
    taskkill: vi.fn(async (pids: number[]) => end(({ pid }) => pids.includes(pid))),
    delay: async (ms) => void (state.now += ms),
    kill: (target, signal) => {
      const meant = ({ pid, pgid }: UsageRow): boolean =>
        target < 0 ? pgid === -target : pid === target
      if (!state.rows.some(meant)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
      if (signal === 0) return
      sent.push([target, signal])
      end((item) => meant(item) && (signal === 'SIGKILL' || !stubborn.includes(item.pid)))
    },
  }
  const agent: ServingProcess = {
    agentId: 'claude-code',
    pid: AGENT.pid,
    startedAt: AGENT.startedAt,
    name: 'Claude Code',
    served: null,
  }
  const stopAgent = vi.fn(async () => end(({ pid }) => pid === AGENT.pid))
  const processes = new ShortageProcesses({
    platform,
    control,
    appName: 'Yuyu Code',
    agents: () => [agent],
    sessionOf: () => ({ id: 's1', title: 'Fix the build', busy: true, others: 0 }),
    stopAgent,
    log: () => {},
    self: HOST.pid,
    parent: MAIN.pid,
    usage: async () => state.rows,
    desktop: async () => true,
    run,
    now: () => state.now,
  })
  const find = async (name: string, short = { memory: true, disk: false }) => {
    const list = await processes.list(short)
    const found = list.find((item) => item.name === name)
    if (!found) throw new Error(`${name} is not in ${list.map((item) => item.name).join(', ')}`)
    return found
  }
  return { state, sent, control, stopAgent, processes, find, run }
}

const SERVER = row(140, 1, 'node server.js', { memory: 700 * MB })
const WORKER = row(141, 140, 'node worker.js', { pgid: 140 })
const ALL = [MAIN, HOST, AGENT, BUILD, COMPILER, BROWSER, TAB]

describe('listing what uses the most', () => {
  it('puts the largest first, with its helpers counted in', async () => {
    const { processes } = computer(ALL)
    const list = await processes.list({ memory: true, disk: false })
    expect(list.map(({ name, memory, count, stop }) => [name, memory / MB, count, stop])).toEqual([
      ['firefox', 3200, 2, null],
      ['rustc main.rs', 2500, 2, 'now'],
      ['Yuyu Code', 400, 2, null],
      ['Claude Code', 200, 1, 'now'],
    ])
    expect(list[1]?.session?.title).toBe('Fix the build')
  })

  it('keeps a row for what can be stopped at once, when other apps fill the list', async () => {
    const apps = Array.from({ length: 8 }, (_, at) =>
      row(200 + at, 1, `/usr/lib/app${at}/app${at}`, { memory: (4000 + at) * MB }),
    )
    const { processes } = computer([...ALL, ...apps])
    const list = await processes.list({ memory: true, disk: false })
    const names = ['app7', 'app6', 'app5', 'app4', 'app3', 'rustc main.rs']
    expect(list.map(({ name }) => name)).toEqual(names)
  })

  it('names a row the same in the next list, though its start reads a second off', async () => {
    const { state, find } = computer(ALL)
    const first = await find('firefox')
    state.rows = state.rows.map((item) => ({ ...item, startedAt: item.startedAt + 900 }))
    expect((await find('firefox')).id).toBe(first.id)
  })

  it('shows for a full disk only what writes a lot and can be stopped', async () => {
    const at = (item: UsageRow, written: number): UsageRow => ({ ...item, written })
    const machine = computer(ALL.map((item) => at(item, 0)))
    machine.control.delay = async (ms) => {
      machine.state.now += ms
      machine.state.rows = [
        at(HOST, 900 * MB),
        at(MAIN, 0),
        at(AGENT, MB),
        at(BUILD, 0),
        at(COMPILER, 60 * MB),
        at(BROWSER, 2 * MB),
      ]
    }
    const list = await machine.processes.list({ memory: false, disk: true })
    expect(list.map(({ name }) => name)).toEqual(['rustc main.rs'])
    expect(list[0]?.writing).toBeCloseTo(20 * MB, -3)
  })
})

describe('stopping a row', () => {
  it('ends a command of the app with everything it started', async () => {
    const { state, sent, processes, find } = computer(ALL)
    const { id } = await find('rustc main.rs')
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(state.rows.map(({ pid }) => pid)).toEqual([100, 101, 110, 130, 131])
    expect(sent.every(([, signal]) => signal === 'SIGTERM')).toBe(true)
  })

  it('kills what does not end by itself, when the app started it', async () => {
    const { state, sent, processes, find } = computer(ALL, { stubborn: [COMPILER.pid] })
    const { id } = await find('rustc main.rs')
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(sent.at(-1)?.[1]).toBe('SIGKILL')
    expect(state.rows.some(({ pid }) => pid === COMPILER.pid)).toBe(false)
  })

  it('ends an agent the way the app does', async () => {
    const { stopAgent, sent, processes, find } = computer(ALL)
    const { id } = await find('Claude Code')
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(stopAgent).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
  })

  it('touches another app only once confirmed, and never forces it', async () => {
    const { sent, processes, find } = computer([...ALL, SERVER], { stubborn: [SERVER.pid] })
    const { id } = await find('node server.js')
    expect(await processes.stop(id, false)).toEqual({ outcome: 'refused' })
    expect(sent).toEqual([])
    expect(await processes.stop(id, true)).toEqual({ outcome: 'asked' })
    expect(sent).toEqual([[SERVER.pid, 'SIGTERM']])
  })

  it('lets a command end what it started, then asks what it left behind', async () => {
    const { state, sent, processes, find } = computer([...ALL, SERVER, WORKER])
    const { id } = await find('node server.js')
    expect(await processes.stop(id, true)).toEqual({ outcome: 'stopped' })
    expect(sent).toEqual([
      [SERVER.pid, 'SIGTERM'],
      [WORKER.pid, 'SIGTERM'],
    ])
    expect(state.rows.some(({ pid }) => pid === WORKER.pid)).toBe(false)
  })

  it('ends what a command started since it was listed, and nothing else that is new', async () => {
    const shell = row(170, HOST.pid, 'bash -i')
    const build = row(171, 170, 'make all', { pgid: 170, memory: 300 * MB })
    const machine = computer([...ALL, shell, build], { platform: 'darwin' })
    const { state, sent, control, processes, find } = machine
    const { id } = await find('make all')
    const late = [
      row(172, 171, 'cc a.c', { pgid: 170 }),
      row(173, 172, 'as a.s', { pgid: 170 }),
      row(174, 170, 'less notes.md', { pgid: 170 }),
    ]
    // They start between the full listing and the quick one before the signal.
    control.list = async () => (state.rows = [...state.rows, ...late.splice(0)])
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(sent.map(([pid]) => pid).sort()).toEqual([171, 172, 173])
  })

  it('compares start times of one clock only, and needs no `ps` on Linux', async () => {
    const { sent, control, processes, find } = computer(ALL)
    const { id } = await find('rustc main.rs')
    control.list = vi.fn(async () => Promise.reject(new Error('no ps')))
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(control.list).not.toHaveBeenCalled()
    expect(sent).toEqual([[-BUILD.pid, 'SIGTERM']])
  })

  it('never says stopped, or ends another row, when start times are misread', async () => {
    const shell = row(175, HOST.pid, 'bash -i')
    const build = row(176, 175, 'make all', { pgid: 175, memory: 300 * MB })
    const daemon = row(177, 176, 'node /opt/yuyu-code/daemon/main.cjs run', { pgid: 175 })
    const machine = computer([...ALL, shell, build, daemon], { platform: 'darwin' })
    const { state, sent, control, processes, find } = machine
    const { id } = await find('make all')
    control.list = async () =>
      state.rows.map((item) =>
        item.pid === daemon.pid ? { ...item, startedAt: item.startedAt + 2100 } : item,
      )
    expect(await processes.stop(id, false)).toEqual({ outcome: 'stopped' })
    expect(sent).toEqual([[build.pid, 'SIGTERM']])

    state.rows = [...state.rows, build]
    const again = await find('make all')
    control.list = async () =>
      state.rows.map((item) => ({ ...item, startedAt: item.startedAt + 2100 }))
    expect(await processes.stop(again.id, false)).toEqual({ outcome: 'failed' })
  })

  it('ends its own command with a terminal in it, once confirmed', async () => {
    const shell = row(160, HOST.pid, 'bash -i')
    const editor = row(161, 160, 'nvim notes.md', { memory: 300 * MB })
    const inside = row(162, 161, 'bash -i')
    const { sent, processes, find } = computer([...ALL, shell, editor, inside], {
      stubborn: [editor.pid],
    })
    const { id } = await find('nvim notes.md')
    expect(await processes.stop(id, false)).toEqual({ outcome: 'refused' })
    expect(sent).toEqual([])
    expect(await processes.stop(id, true)).toEqual({ outcome: 'stopped' })
    expect(sent.map(([, signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL'])
    expect(sent.some(([pid]) => Math.abs(pid) === shell.pid)).toBe(false)
  })

  it('never signals the services macOS runs for a command', async () => {
    const vm = row(142, 1, '/System/VirtualMachine', { system: true, responsible: SERVER.pid })
    const server = { ...SERVER, responsible: SERVER.pid }
    const { sent, processes, find } = computer([...ALL, server, vm], { platform: 'darwin' })
    const { id, memory } = await find('node server.js')
    expect(memory).toBe(900 * MB)
    expect(await processes.stop(id, true)).toEqual({ outcome: 'stopped' })
    expect(sent).toEqual([[SERVER.pid, 'SIGTERM']])
  })

  it('asks only the copy of an app that was confirmed', async () => {
    const exe = '/Applications/Draw.app/Contents/MacOS/Draw'
    const first = row(150, 1, exe, { memory: 800 * MB })
    const run = vi.fn<typeof runTool>(async () => '150')
    const machine = computer([...ALL, first], { platform: 'darwin', run })
    const { id } = await machine.find('Draw')
    machine.state.rows = [...machine.state.rows, row(151, 1, exe, { memory: 800 * MB })]
    await machine.processes.stop(id, true)
    const args = run.mock.lastCall?.[1].slice(4)
    expect(args).toEqual(['150', '/Applications/Draw.app'])
  })

  it('asks a Windows app to close without force', async () => {
    const run = vi.fn<typeof runTool>(async () => '')
    const { processes, find, control } = computer(ALL, { platform: 'win32', run })
    const { id } = await find('firefox')
    expect(await processes.stop(id, true)).toEqual({ outcome: 'asked' })
    const script = Buffer.from(run.mock.lastCall![1].at(-1)!, 'base64').toString('utf16le')
    expect(script).toContain(`'130:`)
    expect(script).not.toContain(`'131:`)
    expect(script).toContain('taskkill.exe" /PID $id')
    expect(script).not.toMatch(/\/F|Kill\(\)/)
    expect(control.taskkill).not.toHaveBeenCalled()
  })

  it('looks up each Windows process by its start in the run that ends it', () => {
    const script = endScript([{ pid: 120, startedAt: 1_000_000 }], true)
    expect(script).toContain(`'120:116444746000000000'`)
    expect(script).toContain('.Kill()')
  })

  it('shuts a simulated device down by its id, under its own name', async () => {
    const udid = 'B6F416E2-78D4-4A8F-A4E5-28BF30AC8335'
    const folder = `/Users/me/Library/Developer/CoreSimulator/Devices/${udid}`
    const sim = row(140, 1, `launchd_sim ${folder}/data/launchd_bootstrap.plist`)
    const run = vi.fn<typeof runTool>(async (file) =>
      file.endsWith('plutil') ? 'iPhone 17 Pro\n' : '',
    )
    const machine = computer([...ALL, sim], { platform: 'darwin', run })
    const { id, kind } = await machine.find('iPhone 17 Pro')
    expect(kind).toBe('simulator')
    expect(await machine.processes.stop(id, false)).toEqual({ outcome: 'refused' })
    await machine.processes.stop(id, true)
    expect(run).toHaveBeenLastCalledWith(
      '/usr/bin/xcrun',
      ['simctl', 'shutdown', udid],
      expect.any(Number),
    )
    expect(machine.sent).toEqual([])
  })

  it('leaves alone a process that took over the pid since', async () => {
    const { state, sent, processes, find } = computer(ALL)
    const { id } = await find('rustc main.rs')
    state.rows = state.rows.map((item) =>
      item.pid === BUILD.pid || item.pid === COMPILER.pid
        ? { ...item, startedAt: item.startedAt + 60_000 }
        : item,
    )
    expect(await processes.stop(id, true)).toEqual({ outcome: 'gone' })
    expect(sent).toEqual([])
  })

  it('refuses what may not be stopped, even confirmed', async () => {
    const { sent, processes, find } = computer(ALL)
    const { id } = await find('Yuyu Code')
    expect(await processes.stop(id, true)).toEqual({ outcome: 'refused' })
    expect(sent).toEqual([])
  })

  it('knows only the rows it offered', async () => {
    const { sent, processes } = computer(ALL)
    await processes.list({ memory: true, disk: false })
    expect(await processes.stop('130-0', true)).toEqual({ outcome: 'gone' })
    expect(await processes.stop('131-1001310', true)).toEqual({ outcome: 'gone' })
    expect(sent).toEqual([])
  })
})
