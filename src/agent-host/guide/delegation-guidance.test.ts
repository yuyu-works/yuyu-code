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

async function makeService(options: {
  disabledGroups?: readonly YuyuBuiltinGroup[]
  disabledTools?: readonly string[]
  sessions?: Record<string, SessionStub | null>
  isSubagent?: (sessionId: string) => boolean
  browserSession?: (sessionId: string) => string | null
}): Promise<ArtifactService> {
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
    ...(options.isSubagent ? { isSubagent: options.isSubagent } : {}),
    ...(options.browserSession ? { browserSession: options.browserSession } : {}),
    memory: { service: { enabled: true } },
    market: { on: true },
    computer: { call: () => Promise.reject(new Error('not in this test')) },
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

  it('includes the general tool-priority rule whenever built-in tools are on (even with sessions off), avoids duplicating it in MCP instructions when guidePrompt already sends it, and omits it when all built-in tools are off', async () => {
    const checkRule = (text: string | undefined) => {
      expect(text).toContain('over shell commands or scripts when they fit')
      expect(text).toContain('keeps failing')
      expect(text).toContain('AGENTS.md')
    }

    // Both skill and non-skill guides carry the general rule; direct serviceInstructions defaults to true.
    checkRule(guidePrompt(ALL_ON, true))
    checkRule(guidePrompt(ALL_ON, false))
    checkRule(serviceInstructions(ALL_ON, true, { skills: false }))
    expect(
      serviceInstructions(ALL_ON, true, { skills: false, toolPreference: false }),
    ).not.toContain('over shell commands or scripts')

    // Skill sessions already get it in guidePrompt; MCP instructions do not repeat it.
    expect(serviceInstructions(ALL_ON, true, { skills: true })).not.toContain(
      'over shell commands or scripts',
    )

    // Still present in guidePrompt when sessions group is disabled, as long as other built-in tools remain on,
    // without repeating it in MCP instructions for an ordinary session that gets guidePrompt.
    const noSessions = await makeService({ disabledGroups: ['sessions'] })
    checkRule(noSessions.guidePrompt(true, 'all', false, true, 's1'))
    checkRule(noSessions.guidePrompt(false, 'all', false, true, 's1'))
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

  it('avoids repeating the tool-preference rule in MCP instructions for skills:false ordinary sessions while keeping it for sessions without guidePrompt', async () => {
    const checkRule = (text: string | undefined) => {
      expect(text).toContain('over shell commands or scripts when they fit')
      expect(text).toContain('keeps failing')
      expect(text).toContain('AGENTS.md')
    }
    const service = await makeService({
      sessions: {
        'user-1': { origin: 'user', startedBy: null },
        // Prepared sessions return null from sessions.info() in production, yet still get guidePrompt.
        'prepared-1': null,
        // Direct subagent stub via sessions.info()
        'subagent-info': { origin: 'subagent', startedBy: null, parentId: 'user-1' },
        // Production subagent: sessions.info() returns null while isSubagent() reports true.
        'subagent-hidden': null,
      },
      isSubagent: (id) => id === 'subagent-hidden',
    })

    // Ordinary skills:false session (and prepared session): rule is in guidePrompt, NOT in MCP instructions.
    for (const id of ['user-1', 'prepared-1']) {
      checkRule(service.guidePrompt(false, 'all', false, true, id))
      expect(await initInstructions(service, id, false)).not.toContain(
        'over shell commands or scripts',
      )
    }

    // Sessions that do not receive guidePrompt keep the rule in MCP instructions (skills:false):
    // 1) subagent sessions (whether exposed via sessions.info or hidden behind isSubagent)
    for (const subId of ['subagent-info', 'subagent-hidden']) {
      checkRule(await initInstructions(service, subId, false))
    }
    // 2) shared folder grant with no session id on the grant
    const proc: AgentProcess = { closed: new Promise<void>(() => {}) }
    const [folderNoSkills] = service.folderServers(
      proc,
      '/repo',
      'user-1',
      'all',
      false,
      true,
      false,
    )
    checkRule(await initServerInstructions(folderNoSkills))

    // skills:true stays unchanged: rule is in guidePrompt, not in MCP instructions.
    checkRule(service.guidePrompt(true, 'all', false, true, 'user-1'))
    expect(await initInstructions(service, 'user-1', true)).not.toContain(
      'over shell commands or scripts',
    )
    expect(await initInstructions(service, 'subagent-hidden', true)).not.toContain(
      'over shell commands or scripts',
    )
    const [folderSkills] = service.folderServers(proc, '/repo', 'user-1', 'all', false, true, true)
    expect(await initServerInstructions(folderSkills)).not.toContain(
      'over shell commands or scripts',
    )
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
