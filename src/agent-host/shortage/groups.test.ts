import { describe, expect, it } from 'vitest'
import type { ServingProcess } from '../agents'
import { groupProcesses, shellUse, type GroupContext, type ProcessGroup } from './groups'
import type { UsageRow } from './usage'

const APP = '/Applications/Yuyu Code.app/Contents'
const CHROME = '/Applications/Google Chrome.app/Contents'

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
    memory: 100,
    written: null,
    exe: argv[0]!.startsWith('/') ? argv[0]! : `/usr/local/bin/${argv[0]}`,
    argv,
    system: false,
    ...more,
  }
}

const MAIN = row(100, 1, 'main', { exe: `${APP}/MacOS/Yuyu Code`, argv: ['Yuyu Code'] })
const HOST = row(101, 100, 'host', { exe: `${APP}/Frameworks/Helper`, argv: ['Yuyu Code Helper'] })
const LAUNCHD = row(1, 0, '/sbin/launchd', { own: false, system: true })

const agentOf = (from: UsageRow, name = 'Claude Code'): ServingProcess => ({
  agentId: 'claude-code',
  pid: from.pid,
  startedAt: from.startedAt,
  name,
  served: null,
})

function group(rows: UsageRow[], context: Partial<GroupContext> = {}): ProcessGroup[] {
  return groupProcesses([LAUNCHD, MAIN, HOST, ...rows], {
    platform: 'darwin',
    self: HOST.pid,
    parent: MAIN.pid,
    appName: 'Yuyu Code',
    agents: [],
    ...context,
  })
}

const holding = (groups: ProcessGroup[], pid: number): ProcessGroup | undefined =>
  groups.find((item) => item.members.some((member) => member.pid === pid))

const pidsOf = (found: ProcessGroup | undefined): number[] | undefined =>
  found?.members.map(({ pid }) => pid).sort((a, b) => a - b)

describe('rows of the notice', () => {
  it('counts an app’s helpers with it, those macOS started for it too', () => {
    const groups = group([
      row(200, 1, 'chrome', { exe: `${CHROME}/MacOS/Google Chrome` }),
      row(201, 200, 'helper', { exe: `${CHROME}/Frameworks/Tab.app/Contents/MacOS/Tab` }),
      row(202, 1, 'crashpad', { exe: `${CHROME}/Frameworks/crashpad` }),
      row(203, 1, '/System/Library/Frameworks/WebKit.framework/WebContent', {
        system: true,
        responsible: 200,
      }),
    ])
    const chrome = holding(groups, 200)
    expect(pidsOf(chrome)).toEqual([200, 201, 202, 203])
    expect(chrome).toMatchObject({
      kind: 'app',
      name: 'Google Chrome',
      stop: 'confirm',
      bundle: '/Applications/Google Chrome.app',
    })
    // Only the app itself is asked to quit.
    expect(chrome?.roots.map(({ pid }) => pid)).toEqual([200])
  })

  it('asks an app to quit though it was opened from a terminal', () => {
    const groups = group([
      row(210, MAIN.pid, 'zsh', { argv: ['-zsh'] }),
      row(211, 210, 'chrome', { exe: `${CHROME}/MacOS/Google Chrome` }),
    ])
    expect(holding(groups, 211)).toMatchObject({ kind: 'app', stop: 'confirm' })
  })

  it('keeps each simulated device, with all it runs, in a row of its own', () => {
    const device = (id: string): string => `/Users/me/Library/Developer/CoreSimulator/Devices/${id}`
    const one = device('B6F416E2-78D4-4A8F-A4E5-28BF30AC8335')
    const two = device('DA626C17-0C2A-43EC-99D2-83FAC7E4B31E')
    const groups = group([
      row(220, 1, `launchd_sim ${one}/data/var/run/launchd_bootstrap.plist`),
      row(221, 220, '/Library/Developer/CoreSimulator/Runtimes/SpringBoard'),
      row(222, 1, `launchd_sim ${two}/data/var/run/launchd_bootstrap.plist`),
    ])
    expect(holding(groups, 220)).toMatchObject({ kind: 'simulator', stop: 'confirm', device: one })
    expect(pidsOf(holding(groups, 220))).toEqual([220, 221])
    expect(pidsOf(holding(groups, 222))).toEqual([222])
  })

  it('tells an agent from each command it runs', () => {
    const agent = row(300, HOST.pid, 'claude')
    const groups = group(
      [
        agent,
        row(301, 300, 'zsh -c pnpm_dev'),
        row(302, 301, 'node vite.js'),
        row(303, 300, 'npx some-mcp-server'),
        row(304, 303, 'sh -c some-mcp-server'),
      ],
      { agents: [agentOf(agent)] },
    )
    expect(holding(groups, 300)).toMatchObject({ kind: 'agent', name: 'Claude Code', stop: 'now' })
    // Its MCP servers go with the agent.
    expect(pidsOf(holding(groups, 300))).toEqual([300, 303, 304])
    expect(holding(groups, 301)).toMatchObject({ kind: 'command', stop: 'now' })
    expect(pidsOf(holding(groups, 301))).toEqual([301, 302])
    expect(holding(groups, 301)?.agent?.pid).toBe(300)
  })

  it('stops a command of the app’s terminal at once, and one of another terminal after a question', () => {
    const terminal = '/Applications/iTerm.app/Contents/MacOS/iTerm2'
    const groups = group([
      row(400, MAIN.pid, 'zsh', { argv: ['-zsh'] }),
      row(401, 400, 'cargo build'),
      row(410, 1, terminal),
      row(411, 410, 'zsh', { argv: ['-zsh'] }),
      row(412, 411, 'cargo build'),
    ])
    expect(holding(groups, 401)).toMatchObject({
      kind: 'command',
      name: 'cargo build',
      stop: 'now',
    })
    expect(holding(groups, 412)).toMatchObject({ kind: 'command', stop: 'confirm' })
  })

  it('never offers to stop the app, its host or whatever it was started from', () => {
    const groups = group(
      [row(90, 1, 'zsh', { argv: ['-zsh'] }), row(91, 90, 'node pnpm dev', { startedAt: 1 })].map(
        (item) => ({ ...item, startedAt: 500_000 + item.pid }),
      ),
    )
    expect(holding(groups, MAIN.pid)).toMatchObject({ kind: 'self', stop: null })
    expect(pidsOf(holding(groups, HOST.pid))).toEqual([MAIN.pid, HOST.pid])

    const started = groupProcesses(
      [
        LAUNCHD,
        row(90, 1, 'zsh', { argv: ['-zsh'] }),
        row(91, 90, 'node pnpm dev'),
        row(95, 91, 'electron'),
        row(96, 95, 'electron --type=utility'),
      ],
      { platform: 'darwin', self: 96, parent: 95, appName: 'Yuyu Code', agents: [] },
    )
    expect(started.filter(({ stop }) => stop !== null)).toEqual([])
  })

  it('never offers to stop another copy of the app', () => {
    const exe = '/Users/me/Applications/Yuyu Code.app/Contents/MacOS/Yuyu Code'
    const groups = group([
      row(92, 1, 'copy', { exe }),
      row(93, 92, '-zsh'),
      row(94, 93, 'node server.js'),
    ])
    expect(holding(groups, 92)).toMatchObject({ kind: 'self', stop: null })
    expect(holding(groups, 94)).toMatchObject({ kind: 'command', stop: 'confirm' })
  })

  it('never offers to stop a shell at its prompt, or what holds the shells', () => {
    const groups = group([
      row(500, MAIN.pid, 'zsh', { argv: ['-zsh'] }),
      row(501, 1, 'tmux new'),
      row(502, 501, 'fish'),
    ])
    for (const pid of [500, 501, 502]) {
      expect(holding(groups, pid)).toMatchObject({ kind: 'shell', stop: null })
    }
  })

  it('leaves a tmux server alone when the app started it, and asks about what runs in it', () => {
    // It left its parent, but macOS still holds the app responsible for it.
    const from = { responsible: MAIN.pid }
    const groups = group([
      row(510, 1, 'tmux new-session -d -s dev', from),
      row(511, 510, 'node pnpm dev', from),
      row(512, 510, 'zsh', { argv: ['-zsh'], ...from }),
      row(513, 512, 'vim notes.md', from),
      row(514, 1, 'SCREEN -dmS work', from),
    ])
    for (const pid of [510, 512, 514]) {
      expect(holding(groups, pid)).toMatchObject({ kind: 'shell', stop: null })
    }
    for (const pid of [511, 513]) {
      expect(holding(groups, pid)).toMatchObject({ kind: 'command', stop: 'confirm' })
    }
  })

  it('knows a program that holds shells by what runs in it, whatever its name', () => {
    const from = { responsible: MAIN.pid }
    const groups = group([
      row(515, 1, 'tmate new-session -d', from),
      row(516, 515, 'zsh', { argv: ['-zsh'], ...from }),
      row(517, 516, 'node server.js', from),
      row(518, 1, 'node /Users/me/.vscode-server/server-main.js'),
      row(519, 518, 'node ptyHost'),
      row(525, 519, 'bash -i'),
    ])
    for (const pid of [515, 518]) {
      expect(holding(groups, pid)).toMatchObject({ kind: 'command', stop: null, terminals: true })
    }
    expect(holding(groups, 517)).toMatchObject({ kind: 'command', stop: 'confirm' })
  })

  it('asks before it ends an editor with a terminal open in it', () => {
    const rows = [
      row(530, HOST.pid, 'zsh', { argv: ['-zsh'] }),
      row(531, 530, 'nvim notes.md'),
      row(532, 531, 'zsh', { argv: ['zsh'] }),
    ]
    expect(holding(group(rows), 531)).toMatchObject({ stop: 'confirm', terminals: true })
    expect(holding(group(rows, { platform: 'win32' }), 531)).toMatchObject({
      stop: 'confirm',
      own: true,
    })
  })

  it('leaves the desktop alone when it was restarted from its own terminal', () => {
    const explorer = { exe: 'C:\\Windows\\explorer.exe', system: true }
    const groups = group(
      [
        row(535, HOST.pid, 'powershell.exe'),
        row(536, 535, 'explorer', explorer),
        row(537, 536, 'word', { exe: 'C:\\Office\\word.exe', label: 'Microsoft Word' }),
        row(538, 535, 'ping -t example.com', { exe: 'C:\\Windows\\ping.exe', system: true }),
      ],
      { platform: 'win32' },
    )
    expect(holding(groups, 536)).toMatchObject({ kind: 'system', stop: null })
    expect(holding(groups, 537)).toMatchObject({ name: 'Microsoft Word', stop: 'confirm' })
    expect(holding(groups, 538)).toMatchObject({ kind: 'command', stop: 'now' })
  })

  it('keeps what an agent runs on a message bus of its own in one row', () => {
    const agent = row(545, HOST.pid, 'claude')
    const groups = group(
      [
        agent,
        row(546, 545, 'bash -c test'),
        row(547, 546, 'dbus-run-session -- cargo test', { system: true }),
        row(548, 547, 'cargo test'),
      ],
      { platform: 'linux', desktop: true, agents: [agentOf(agent)] },
    )
    expect(pidsOf(holding(groups, 546))).toEqual([546, 547, 548])
    expect(holding(groups, 546)?.stop).toBe('now')
  })

  it('knows the less common shells as well', () => {
    for (const name of ['tcsh', 'nu', 'elvish']) {
      const groups = group([row(520, 1, name, { argv: [`-${name}`] }), row(521, 520, 'make')])
      expect(holding(groups, 520), name).toMatchObject({ kind: 'shell', stop: null })
      expect(pidsOf(holding(groups, 521))).toEqual([521])
    }
  })

  it('stops a command of its own terminal at once, whichever pid is lower', () => {
    const groups = group([
      row(40, 530, 'node server.js', { startedAt: 2_000_000 }),
      row(530, HOST.pid, 'zsh', { argv: ['-zsh'] }),
    ])
    expect(holding(groups, 40)).toMatchObject({ kind: 'command', stop: 'now' })
  })

  it('never offers to stop the daemon, or an agent it runs', () => {
    const folder = '/Users/me/.local/share/yuyu-code/versions/0.2.0'
    const groups = group([
      row(540, 1, `${folder}/node/bin/node ${folder}/daemon/main.cjs run`),
      row(541, 540, `${folder}/node/bin/node ${folder}/daemon/agent-host.cjs`),
      row(542, 541, 'claude'),
    ])
    expect(pidsOf(holding(groups, 540))).toEqual([540, 541, 542])
    expect(holding(groups, 540)).toMatchObject({ kind: 'self', stop: null })
  })

  it('stops what the daemon itself runs, when the daemon is the host', () => {
    const [main, host, terminals] = ['main', 'agent-host', 'terminal-host'].map((name, at) =>
      row(540 + at, at ? 540 : 1, `node /opt/yuyu-code/daemon/${name}.cjs`),
    )
    const groups = group(
      [main!, host!, terminals!, row(545, 542, 'bash -i'), row(546, 545, 'node server.js')],
      { platform: 'linux', self: 541, parent: 540 },
    )
    expect(holding(groups, 542)).toMatchObject({ kind: 'self', stop: null })
    expect(holding(groups, 546)).toMatchObject({ kind: 'command', stop: 'now' })
  })

  it('keeps the services macOS runs for a command out of what starts it', () => {
    const vm = '/System/Library/Frameworks/Virtualization.framework/VirtualMachine'
    const groups = group([
      row(550, 1, '/opt/homebrew/bin/limactl hostagent', { responsible: 550 }),
      row(551, 1, vm, { system: true, responsible: 550 }),
    ])
    const found = holding(groups, 550)
    expect(pidsOf(found)).toEqual([550, 551])
    expect(found?.roots.map(({ pid }) => pid)).toEqual([550])
    expect([...found!.services]).toEqual([551])
  })

  it('says when terminals would close with an app', () => {
    const app = '/Applications/iTerm.app/Contents/MacOS/iTerm2'
    const groups = group([
      row(560, 1, 'iterm', { exe: app }),
      row(561, 560, 'login -fp me', { own: false }),
      row(562, 561, 'zsh', { argv: ['-zsh'] }),
      row(563, 1, 'chrome', { exe: `${CHROME}/MacOS/Google Chrome` }),
    ])
    expect(holding(groups, 560)).toMatchObject({ kind: 'app', stop: 'confirm', terminals: true })
    expect(holding(groups, 563)?.terminals).toBeUndefined()
  })

  it('offers only what each system can ask politely', () => {
    const rows = [
      row(570, 1, '/usr/bin/gimp'),
      row(571, 1, 'node server.js'),
      row(572, 1, '/usr/lib/electron/electron app.asar'),
    ]
    const stops = (context: Partial<GroupContext>) =>
      rows.map(({ pid }) => holding(group(rows, context), pid)?.stop)
    expect(stops({ platform: 'linux', desktop: true })).toEqual([null, 'confirm', null])
    // Without a desktop these are what an agent or a person left running.
    expect(stops({ platform: 'linux', desktop: false })).toEqual(['confirm', 'confirm', 'confirm'])
    expect(stops({ platform: 'win32' })).toEqual(['confirm', null, null])
  })

  it('keeps what a container’s first process took over apart from it', () => {
    const first = row(1, 0, '/usr/bin/tini -- yuyu')
    const groups = groupProcesses([first, MAIN, HOST, row(580, 1, '/srv/target/release/server')], {
      platform: 'linux',
      self: HOST.pid,
      parent: MAIN.pid,
      appName: 'Yuyu Code',
      agents: [],
    })
    expect(holding(groups, 1)?.stop).toBeNull()
    expect(holding(groups, 580)).toMatchObject({ kind: 'command', stop: 'confirm' })
  })

  it('never offers to stop a part of the system', () => {
    const groups = group([
      row(600, 1, '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', {
        system: true,
      }),
    ])
    expect(holding(groups, 600)).toMatchObject({ kind: 'system', stop: null })
  })

  it('lists no process of another user, or one whose user is not known', () => {
    const groups = group([
      row(700, 1, 'postgres', { own: false }),
      row(701, 1, 'mystery', { own: null }),
    ])
    expect(holding(groups, 700)).toBeUndefined()
    expect(holding(groups, 701)).toBeUndefined()
  })

  it('keeps two unrelated programs of one runtime apart', () => {
    const groups = group([row(800, 1, 'node a.js'), row(801, 1, 'node b.js')], {
      platform: 'linux',
    })
    expect(holding(groups, 800)).not.toBe(holding(groups, 801))
  })

  it('does not take a process that got the pid of a parent for that parent', () => {
    const agent = row(900, HOST.pid, 'claude', { startedAt: 9_000_000 })
    const groups = group([agent, row(901, 900, 'cargo build', { startedAt: 1_000_000 })], {
      agents: [agentOf(agent)],
    })
    expect(pidsOf(holding(groups, 900))).toEqual([900])
    expect(holding(groups, 901)).toMatchObject({ kind: 'command', stop: 'confirm' })
  })

  it('survives pids that name each other as parents', () => {
    const at = { startedAt: 1_000_000 }
    const groups = group([row(910, 911, 'a', at), row(911, 910, 'b', at)])
    expect(groups.filter(({ stop }) => stop === 'now')).toEqual([])
  })
})

describe('what a shell does', () => {
  it('tells a prompt from a command', () => {
    const prompt = [['-zsh'], ['bash', '--rcfile', '/tmp/rc', '-i'], ['fish', '-l'], ['cmd.exe']]
    const command = [
      ['bash', '-lc', 'x'],
      ['sh', 'run.sh'],
      ['cmd.exe', '/d', '/c', 'x'],
    ]
    for (const argv of prompt) expect(shellUse(argv), argv.join(' ')).toBe('prompt')
    for (const argv of command) expect(shellUse(argv), argv.join(' ')).toBe('command')
    expect(shellUse(['powershell.exe', '-NoProfile', '-Command', 'x'])).toBe('command')
    expect(shellUse(['pwsh', '-NoExit', '-Command', 'x'])).toBe('prompt')
    expect(shellUse(['powershell', '-ExecutionPolicy', 'Bypass', '-NoLogo'])).toBe('prompt')
    expect(shellUse(['powershell', '-ExecutionPolicy', 'Bypass', '.\\build.ps1'])).toBe('command')
    expect(shellUse(['powershell', '/NoLogo'])).toBe('prompt')
    expect(shellUse(['pwsh', '-CustomPipeName', 'x'])).toBe('prompt')
    expect(shellUse(['pwsh', 'build.ps1'])).toBe('command')
    expect(shellUse(['pwsh', '-enc', 'eA=='])).toBe('command')
    expect(shellUse(['sh', '-s', '--', '-y'])).toBe('command')
    expect(shellUse(['node', '-c'])).toBeNull()
  })
})
