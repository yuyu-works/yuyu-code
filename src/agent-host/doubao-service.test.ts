// Doubao CLI's clients share a service, a child of the client that started first. On a made-up
// computer where that was the app's, the app's goes and the user's keeps the service.

import { describe, expect, it } from 'vitest'
import { AgentTrees } from './agent-trees'
import { sparingDoubaoService, stopAgentTrees, treeRoot } from './doubao-service'
import { terminateTrees, type ProcessControl, type ProcessRow } from './process-tree'
import { parseAgentProcessesFile, type AgentProcessesFile, type JsonFile } from './storage'

type Desktop = 'darwin' | 'linux' | 'win32'

const APP = { pid: 16, startedAt: 10_000 }
const APP_CLIENT = 23
const APP_MCP_SERVER = 30
const SERVICE = 41
const SERVICE_COMMAND = 45
const USER = 90
const USER_CLIENT = 97
/** What must outlive the app's Doubao: the service, what it runs, and the user's Doubao. */
const KEPT = [SERVICE, SERVICE_COMMAND, USER, USER_CLIENT]
/** Another agent of the app's, whose command was a first client too. */
const CLAUDE = { pid: 50, startedAt: 10_000 }
const CLAUDE_SERVICE = 51

const PROGRAM: Record<Desktop, string> = {
  darwin: '/Users/u/Library/Application Support/doubao_cli/app/current/doubao',
  linux: '/home/u/.local/share/doubao_cli/app/current/doubao',
  win32: '"C:\\Users\\u\\AppData\\Local\\doubao_cli\\app\\current\\doubao.exe"',
}

/** Runs what the system lists with Doubao CLI 2.41.1, and ends what a real computer would. */
class Computer {
  private rows: ProcessRow[]
  /** The tools that ran, by name. */
  readonly ran = new Set<string>()
  readonly control: ProcessControl

  constructor(
    private readonly platform: Desktop,
    withClaude = false,
  ) {
    const program = PROGRAM[platform]
    const row = (pid: number, ppid: number, group: number, command: string): ProcessRow => ({
      pid,
      ppid,
      pgid: platform === 'win32' ? pid : group,
      startedAt: pid < USER ? 10_000 : 60_000,
      command,
    })
    this.rows = [
      row(APP.pid, 1, APP.pid, 'node /usr/local/bin/doubao acp serve'),
      row(APP_CLIENT, APP.pid, APP.pid, `${program} acp serve`),
      row(APP_MCP_SERVER, APP_CLIENT, APP.pid, 'node server.js --type=service'),
      row(SERVICE, APP_CLIENT, SERVICE, `${program} --type=service`),
      row(SERVICE_COMMAND, SERVICE, SERVICE_COMMAND, 'npm run dev'),
      ...(withClaude
        ? [
            row(CLAUDE.pid, 1, CLAUDE.pid, 'claude'),
            row(CLAUDE_SERVICE, CLAUDE.pid, CLAUDE.pid, `${program} --type=service`),
          ]
        : []),
      row(USER, 1, USER, 'node /usr/local/bin/doubao acp serve'),
      row(USER_CLIENT, USER, USER, `${program} acp serve`),
    ]
    this.control = {
      platform,
      list: async () => {
        this.ran.add('list')
        return this.rows.map(({ pid, ppid, pgid, startedAt }) => ({ pid, ppid, pgid, startedAt }))
      },
      listWithCommand: async () => {
        this.ran.add('listWithCommand')
        return this.rows
      },
      kill: (target, signal) => {
        const hit = this.rows.filter((one) =>
          target < 0 ? one.pgid === -target : one.pid === target,
        )
        if (hit.length === 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
        if (signal !== 0) this.end(hit.map((one) => one.pid))
      },
      taskkill: async (pids) => {
        this.ran.add('taskkill')
        const tree = [...pids]
        for (const pid of tree) {
          tree.push(...this.rows.filter((one) => one.ppid === pid).map((one) => one.pid))
        }
        this.end(tree)
      },
      delay: async () => {},
    }
  }

  get running(): number[] {
    return this.rows.map((row) => row.pid)
  }

  end(pids: number[]): void {
    this.rows = this.rows
      .filter((row) => !pids.includes(row.pid))
      // Only Windows leaves an orphan the pid of the parent it had.
      .map((row) =>
        this.platform !== 'win32' && pids.includes(row.ppid) ? { ...row, ppid: 1 } : row,
      )
  }
}

/** The record on disk, as the next host reads it. */
function recordFile(): JsonFile<AgentProcessesFile> {
  let text = '{"processes":[]}'
  return {
    load: async () => parseAgentProcessesFile(JSON.parse(text) as Record<string, unknown>),
    save: (data: AgentProcessesFile) => (text = JSON.stringify(data)),
    flush: async () => {},
  } as unknown as JsonFile<AgentProcessesFile>
}

const treesOn = (computer: Computer, file = recordFile()): AgentTrees =>
  new AgentTrees({ file, control: computer.control, graceMs: 0, log: () => {} })

const DOUBAO = treeRoot('doubao', APP)

describe.each<Desktop>(['darwin', 'linux', 'win32'])(
  "stopping the app's Doubao on %s",
  (platform) => {
    it('leaves the service the user goes on with', async () => {
      const computer = new Computer(platform)
      const trees = treesOn(computer)
      trees.launched(DOUBAO)
      await trees.note(DOUBAO)
      // It ends by itself once its stdin closes.
      computer.end([APP.pid, APP_CLIENT])
      await trees.reap(DOUBAO, 'Doubao CLI')
      await trees.close()
      expect(computer.running).toEqual(KEPT)
    })

    it.each([
      ['still runs', []],
      ['ended with its host', [APP.pid, APP_CLIENT]],
    ])('leaves it when the last run left one that %s', async (_state, ended) => {
      const computer = new Computer(platform)
      const file = recordFile()
      const last = treesOn(computer, file)
      last.launched(DOUBAO)
      await last.note(DOUBAO)
      computer.end(ended)
      const next = treesOn(computer, file)
      await next.load()
      await next.stopLeftovers()
      await next.close()
      expect(computer.running).toEqual(KEPT)
    })

    it('leaves it when the client outlives its stdin', async () => {
      const computer = new Computer(platform)
      const control = sparingDoubaoService(computer.control)
      if (platform === 'win32') await control.taskkill([APP.pid])
      else await terminateTrees(control, [APP], {}, { excludeDetached: true })
      expect(computer.running).toEqual(KEPT)
    })

    it("leaves it when the host died, and stops another agent's tree whole", async () => {
      const computer = new Computer(platform, true)
      const roots = [DOUBAO, treeRoot('claude-code', CLAUDE)]
      const seenAt = Date.now()
      await stopAgentTrees(
        computer.control,
        roots.map((root) => ({ ...root, seenAt })),
        0,
        { excludeDetached: true },
      )
      expect(computer.running).toEqual(KEPT)
    })
  },
)

it('changes nothing for another agent on Windows', async () => {
  const computer = new Computer('win32')
  const root = treeRoot('codex', APP)
  expect(root).toEqual(APP)
  const trees = treesOn(computer)
  trees.launched(root)
  await trees.note(root)
  computer.end([APP.pid, APP_CLIENT])
  await trees.reap(root, 'Codex CLI')
  await trees.close()
  expect(computer.running).toEqual([USER, USER_CLIENT])
  expect(computer.ran).toEqual(new Set(['list', 'taskkill']))
})
