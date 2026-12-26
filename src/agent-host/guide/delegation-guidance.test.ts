import { afterEach, describe, expect, it } from 'vitest'
import { YUYU_BUILTIN_GROUPS, type YuyuBuiltinGroup } from '@shared/yuyu-builtin'
import { ACCOUNT_URL } from '@shared/yuyu/brand'
import type { McpServer } from '../connection'
import { ArtifactService, type AgentProcess, type ArtifactServiceDeps } from '../artifacts/service'
import {
  DIAGRAM_HINT,
  guidePrompt,
  guideText,
  serviceInstructions,
  yuyuSkills,
  type GuideFlags,
} from './guide'

const ALL_ON: GuideFlags = {
  computer: false,
  market: true,
  extensions: true,
  suggest: true,
  workflows: true,
  memory: true,
  passwords: false,
}

const TOOL_RULE_PHRASE = 'over shell commands or scripts when they fit'

const services: ArtifactService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
})

interface SessionStub {
  origin: 'user' | 'task' | 'subagent' | 'routine' | 'bot_main' | 'bot_work'
  startedBy: string | null
  parentId?: string | null
  routineAllowSubsessions?: boolean
}

function occurrences(text: string | undefined, needle: string): number {
  if (!text) return 0
  return text.split(needle).length - 1
}

async function makeService(options: {
  disabledGroups?: readonly YuyuBuiltinGroup[]
  disabledTools?: readonly string[]
  sessions?: Record<string, SessionStub | null>
  computer?: boolean
  extensions?: boolean
}): Promise<ArtifactService> {
  const computerOn = options.computer !== false
  const service = new ArtifactService({
    log: () => {},
    plan: {},
    suggest: { note: () => true },
    sessions: {
      info: (id: string) =>
        options.sessions && Object.hasOwn(options.sessions, id)
          ? options.sessions[id]
          : { origin: 'user', startedBy: null },
    },
    memory: { service: { enabled: true } },
    market: { on: true },
    ...(options.extensions ? { extensions: {} } : {}),
    ...(computerOn
      ? { computer: { call: () => Promise.reject(new Error('not in this test')) } }
      : {}),
    workflow: { library: { suggest: true }, isStep: () => false },
    genui: {},
    inbox: {},
    bots: {},
    fileAccess: {},
    skills: { of: () => [] },
    builtinFilter: () => ({
      ...(options.disabledGroups ? { disabledGroups: options.disabledGroups } : {}),
      ...(options.disabledTools ? { disabledTools: options.disabledTools } : {}),
    }),
  } as unknown as ArtifactServiceDeps)
  services.push(service)
  await service.start()
  return service
}

async function initServerInstructions(server: McpServer | undefined): Promise<string | undefined> {
  if (server?.type !== 'http') throw new Error('expected an HTTP server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    }),
  })
  return ((await response.json()) as { result: { instructions?: string } }).result.instructions
}

async function initInstructions(
  service: ArtifactService,
  sessionId: string,
  skills: boolean,
): Promise<string | undefined> {
  const [server] = service.servers(sessionId, '/repo', 'all', 'tool', true, skills)
  return initServerInstructions(server)
}

it('keeps review constraints in the prompt in both session guides', () => {
  const skill = yuyuSkills(ALL_ON).find((item) => item.name === 'yuyu-sessions')
  for (const text of [guideText('sessions', ALL_ON), skill?.text]) {
    expect(text).toContain('omit `mode` to inherit your effective permission level')
    expect(text).toMatch(/review.*`prompt`.*do not edit/i)
    expect(text).toMatch(/workspace-write.*agent.*reduce Full access/)
    expect(text).not.toContain('`"read-only"` for reviews')
  }
})

it('explains owner dispatch and its limits in the Bot and session guides', () => {
  const skills = yuyuSkills(ALL_ON)
  for (const topic of ['bots', 'sessions'] as const) {
    const skill = skills.find((item) => item.name === `yuyu-${topic}`)
    for (const text of [guideText(topic, ALL_ON), skill?.text]) {
      expect(text).toMatch(/active target grant.*revoked grant cannot authorize/i)
      expect(text).toMatch(/owner.*higher of.*chat level.*target grant.*mode.*source limits/i)
      expect(text).toMatch(/external requests.*restricted handoffs/i)
      expect(text).not.toMatch(/lower of its grant|within the target grant/i)
    }
  }
})

describe('named-agent delegation and tool-priority guidance (#1444)', () => {
  it('guides both skill-loading and non-skill prompts to delegate named agents instead of running their CLI in shell when start_session is available', () => {
    const skillGuide = guidePrompt(ALL_ON, true)
    const noSkillGuide = guidePrompt(ALL_ON, false)
    const noSkillInstr = serviceInstructions(ALL_ON, true, { skills: false })
    const sessionsSkill = yuyuSkills(ALL_ON).find((skill) => skill.name === 'yuyu-sessions')
    const sessionsTopic = guideText('sessions', ALL_ON)

    expect(skillGuide).toContain('Codex, Claude Code or Doubao')
    expect(skillGuide).toContain('running its CLI in shell')
    expect(noSkillGuide).toContain('Codex, Claude Code or Doubao')
    expect(noSkillGuide).toContain('running its CLI in shell')
    expect(noSkillInstr).toContain('Codex, Claude Code or Doubao')
    expect(noSkillInstr).toContain('running its CLI in shell')

    expect(sessionsSkill?.description).toContain('Codex, Claude Code, Doubao')
    expect(sessionsSkill?.description).toContain('do not run its CLI in shell')
    expect(sessionsSkill?.text).toContain('use `start_session` instead of running its CLI in shell')
    expect(sessionsSkill?.text).toContain('watch and steer it')
    expect(sessionsSkill?.text).toContain('status and result come back automatically')
    expect(sessionsSkill?.text).toContain('explicitly ask for the CLI')
    expect(sessionsSkill?.text).toContain('project script')
    expect(sessionsSkill?.text).toContain('list_agents')
    expect(sessionsTopic).toContain('use `start_session` instead of running its CLI in shell')
  })

  it('omits named-agent CLI delegation guidance when sessions group is disabled, start_session is disabled, or the session is delegated/restricted', async () => {
    // 1. sessions group disabled
    const noSessionsFlags: GuideFlags = { ...ALL_ON, disabledGroups: ['sessions'] }
    expect(guidePrompt(noSessionsFlags, true)).not.toContain('running its CLI in shell')
    expect(guidePrompt(noSessionsFlags, false)).not.toContain('running its CLI in shell')
    expect(serviceInstructions(noSessionsFlags, true, { skills: false })).not.toContain(
      'running its CLI in shell',
    )
    expect(yuyuSkills(noSessionsFlags).find((s) => s.name === 'yuyu-sessions')).toBeUndefined()

    // 2. start_session individually disabled
    const noStartFlags: GuideFlags = { ...ALL_ON, disabledTools: ['start_session'] }
    expect(guidePrompt(noStartFlags, true)).not.toContain('running its CLI in shell')
    expect(guidePrompt(noStartFlags, false)).not.toContain('running its CLI in shell')
    expect(serviceInstructions(noStartFlags, true, { skills: false })).not.toContain(
      'running its CLI in shell',
    )
    const sessionsSkill = yuyuSkills(noStartFlags).find((s) => s.name === 'yuyu-sessions')
    expect(sessionsSkill?.description).not.toContain('CLI in shell')
    expect(sessionsSkill?.text).not.toContain('CLI in shell')

    // 3. Delegated child sessions and restricted routines via ArtifactService
    const service = await makeService({
      sessions: {
        'top-user': { origin: 'user', startedBy: null },
        'child-user': { origin: 'user', startedBy: 'top-user', parentId: 'top-user' },
        'child-task': { origin: 'task', startedBy: 'top-user', parentId: 'top-user' },
        'routine-closed': { origin: 'routine', startedBy: null, routineAllowSubsessions: false },
      },
    })

    expect(service.guidePrompt(true, 'all', false, true, 'top-user')).toContain(
      'running its CLI in shell',
    )
    expect(service.guidePrompt(false, 'all', false, true, 'top-user')).toContain(
      'running its CLI in shell',
    )
    expect(await initInstructions(service, 'top-user', false)).toContain('running its CLI in shell')

    for (const restricted of ['child-user', 'child-task', 'routine-closed']) {
      expect(service.guidePrompt(true, 'all', false, true, restricted)).not.toContain(
        'running its CLI in shell',
      )
      expect(service.guidePrompt(false, 'all', false, true, restricted)).not.toContain(
        'running its CLI in shell',
      )
      expect(await initInstructions(service, restricted, false)).not.toContain(
        'running its CLI in shell',
      )
    }
  })

  it('states the general tool-priority rule once in guidePrompt (even with sessions off), never in serviceInstructions, and omits it when all built-in tools are off', async () => {
    const checkRuleOnce = (text: string | undefined) => {
      expect(occurrences(text, TOOL_RULE_PHRASE)).toBe(1)
      expect(text).toContain('keeps failing')
      expect(text).toContain('AGENTS.md')
    }

    // Both skill and non-skill guides carry the rule once; serviceInstructions never carries it.
    checkRuleOnce(guidePrompt(ALL_ON, true))
    checkRuleOnce(guidePrompt(ALL_ON, false))
    expect(serviceInstructions(ALL_ON, true, { skills: false })).not.toContain(
      'over shell commands or scripts',
    )
    expect(serviceInstructions(ALL_ON, true, { skills: true })).not.toContain(
      'over shell commands or scripts',
    )

    // Still present in guidePrompt when sessions group is disabled, as long as other built-in tools remain on.
    const noSessions = await makeService({ disabledGroups: ['sessions'] })
    checkRuleOnce(noSessions.guidePrompt(true, 'all', false, true, 's1'))
    checkRuleOnce(noSessions.guidePrompt(false, 'all', false, true, 's1'))
    expect(await initInstructions(noSessions, 's1', false)).not.toContain(
      'over shell commands or scripts',
    )
    expect(await initInstructions(noSessions, 's1', true)).not.toContain(
      'over shell commands or scripts',
    )

    // Omitted completely when all built-in tools are turned off.
    expect(guidePrompt(ALL_ON, true, 'all', { hasTools: false })).toBe(DIAGRAM_HINT)
    expect(guidePrompt(ALL_ON, false, 'all', { hasTools: false })).toBe(DIAGRAM_HINT)
    const allOff = await makeService({ disabledGroups: YUYU_BUILTIN_GROUPS })
    expect(allOff.guidePrompt(true, 'all', false, true, 's1')).toBe(DIAGRAM_HINT)
    expect(allOff.guidePrompt(false, 'all', false, true, 's1')).toBe(DIAGRAM_HINT)
    expect(await initInstructions(allOff, 's1', false)).toBeUndefined()
    expect(await initInstructions(allOff, 's1', true)).toBeUndefined()
  })

  it('omits the tool-preference rule from MCP instructions across ordinary, delegated, subagent, and shared-folder sessions while keeping it once in guidePrompt', async () => {
    const sessions: Record<string, SessionStub | null> = {
      'user-1': { origin: 'user', startedBy: null },
      'child-user': { origin: 'user', startedBy: 'user-1', parentId: 'user-1' },
      'child-task': { origin: 'task', startedBy: 'user-1', parentId: 'user-1' },
      'bot-work': { origin: 'bot_work', startedBy: 'bot-1' },
      'routine-closed': { origin: 'routine', startedBy: null, routineAllowSubsessions: false },
      'subagent-1': { origin: 'subagent', startedBy: null, parentId: 'user-1' },
    }
    const service = await makeService({ sessions, computer: true, extensions: false })
    const proc: AgentProcess = { closed: new Promise<void>(() => {}) }

    for (const skills of [false, true]) {
      for (const id of ['user-1', 'child-user', 'child-task', 'bot-work', 'routine-closed']) {
        const prompt = service.guidePrompt(skills, 'all', false, true, id)
        expect(occurrences(prompt, TOOL_RULE_PHRASE), `${id}:skills=${skills}`).toBe(1)
      }
      for (const id of [
        'user-1',
        'child-user',
        'child-task',
        'bot-work',
        'routine-closed',
        'subagent-1',
      ]) {
        const instr = await initInstructions(service, id, skills)
        expect(instr, `${id}:skills=${skills}`).not.toContain('over shell commands or scripts')
      }
      const [folderSrv] = service.folderServers(proc, '/repo', 'user-1', 'all', false, true, skills)
      const folderInstr = await initServerInstructions(folderSrv)
      expect(folderInstr, `folder:skills=${skills}`).not.toContain('over shell commands or scripts')
    }
  })

  it('keeps MCP instructions within 4096 chars across ordinary, delegated, subagent, and shared-folder sessions under everythingOn and typical desktop switches', async () => {
    const sessions: Record<string, SessionStub | null> = {
      'user-1': { origin: 'user', startedBy: null },
      'child-task': { origin: 'task', startedBy: 'user-1', parentId: 'user-1' },
      'bot-work': { origin: 'bot_work', startedBy: 'bot-1' },
      'routine-closed': { origin: 'routine', startedBy: null, routineAllowSubsessions: false },
      'subagent-1': { origin: 'subagent', startedBy: null, parentId: 'user-1' },
    }
    // 1. everythingOn switches (computer on, market on, extensions off — matches service.test.ts)
    const everythingOn = await makeService({ sessions, computer: true, extensions: false })
    // 2. Typical desktop switches (computer off, market on, extensions on)
    const desktop = await makeService({ sessions, computer: false, extensions: true })

    for (const [label, service, delegatedIds] of [
      ['everythingOn', everythingOn, ['bot-work', 'routine-closed'] as const],
      ['desktop', desktop, ['child-task', 'bot-work', 'routine-closed'] as const],
    ] as const) {
      const proc: AgentProcess = { closed: new Promise<void>(() => {}) }
      for (const id of ['user-1', ...delegatedIds, 'subagent-1']) {
        const instr = await initInstructions(service, id, false)
        if (typeof instr !== 'string') throw new Error(`expected instructions for ${label}:${id}`)
        expect(instr.length, `${label}:${id}`).toBeLessThanOrEqual(4096)
      }
      const [folderNoSkills] = service.folderServers(
        proc,
        '/repo',
        'user-1',
        'all',
        false,
        true,
        false,
      )
      const folderInstr = await initServerInstructions(folderNoSkills)
      if (typeof folderInstr !== 'string') {
        throw new Error(`expected instructions for ${label}:folder`)
      }
      expect(folderInstr.length, `${label}:folder`).toBeLessThanOrEqual(4096)
    }
  })

  it('scopes folderServers server.prompt per session without changing the shared folder URL, token, or tool list', async () => {
    const service = await makeService({
      sessions: {
        'top-user': { origin: 'user', startedBy: null },
        'child-user': { origin: 'user', startedBy: 'top-user', parentId: 'top-user' },
        'child-task': { origin: 'task', startedBy: 'top-user', parentId: 'top-user' },
        'routine-closed': { origin: 'routine', startedBy: null, routineAllowSubsessions: false },
      },
    })
    const proc: AgentProcess = { closed: new Promise<void>(() => {}) }

    for (const skills of [true, false]) {
      const [topSrv] = service.folderServers(
        proc,
        '/repo',
        'top-user',
        'tiered',
        false,
        true,
        skills,
      )
      if (topSrv?.type !== 'http') throw new Error('expected HTTP server for top-user')
      expect(topSrv.prompt).toContain('Codex, Claude Code or Doubao')
      expect(topSrv.prompt).toContain('running its CLI in shell')

      const authOf = (srv: Exclude<McpServer, { type: 'stdio' }>) =>
        srv.headers.find((h) => h.name === 'Authorization')?.value

      for (const restricted of ['child-user', 'child-task', 'routine-closed']) {
        const [srv] = service.folderServers(
          proc,
          '/repo',
          restricted,
          'tiered',
          false,
          true,
          skills,
        )
        if (srv?.type !== 'http') throw new Error(`expected HTTP server for ${restricted}`)
        expect(srv.prompt).not.toContain('running its CLI in shell')
        expect(srv.prompt).not.toContain('Codex, Claude Code or Doubao')
        // Shared folder grant properties stay identical across sessions in the folder.
        expect(srv.url).toBe(topSrv.url)
        expect(authOf(srv)).toBe(authOf(topSrv))
        expect(srv.autoAllow).toEqual(topSrv.autoAllow)
      }
    }
  })

  it('points kettu-settings to the product docs llms.txt index grounded in locally available tools', () => {
    const expectedUrl = `${ACCOUNT_URL}/llms.txt`
    const settingsSkill = yuyuSkills(ALL_ON).find((skill) => skill.name === 'yuyu-settings')
    const settingsTopic = guideText('settings', ALL_ON)

    expect(expectedUrl).toBe('https://code.anzhiyu.com/llms.txt')
    expect(settingsSkill?.text).toContain(expectedUrl)
    expect(settingsSkill?.text).toContain('tools actually available on this machine')
    expect(settingsTopic).toContain(expectedUrl)
    expect(settingsTopic).toContain('tools actually available on this machine')
  })
})
