import { afterEach, describe, expect, it } from 'vitest'
import { YUYU_BUILTIN_GROUPS, type YuyuBuiltinGroup } from '@shared/yuyu-builtin'
import { ACCOUNT_URL } from '@shared/yuyu/brand'
import { ArtifactService, type ArtifactServiceDeps } from '../artifacts/service'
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
  sessions?: Record<string, SessionStub>
}): Promise<ArtifactService> {
  const service = new ArtifactService({
    log: () => {},
    plan: {},
    suggest: { note: () => true },
    sessions: {
      info: (id: string) => options.sessions?.[id] ?? { origin: 'user', startedBy: null },
    },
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

async function initInstructions(
  service: ArtifactService,
  sessionId: string,
  skills: boolean,
): Promise<string | undefined> {
  const [server] = service.servers(sessionId, '/repo', 'all', 'tool', true, skills)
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

  it('includes the general tool-priority rule whenever built-in tools are on (even with sessions off), avoids duplicating it on skill sessions, and omits it when all built-in tools are off', async () => {
    const checkRule = (text: string | undefined) => {
      expect(text).toContain('over shell commands or scripts when they fit')
      expect(text).toContain('keeps failing')
      expect(text).toContain('AGENTS.md')
    }

    // Both skill and non-skill guides carry the general rule.
    checkRule(guidePrompt(ALL_ON, true))
    checkRule(guidePrompt(ALL_ON, false))
    checkRule(serviceInstructions(ALL_ON, true, { skills: false }))

    // Skill sessions already get it in guidePrompt; MCP instructions do not repeat it.
    expect(serviceInstructions(ALL_ON, true, { skills: true })).not.toContain(
      'over shell commands or scripts',
    )

    // Still present when sessions group is disabled, as long as other built-in tools remain on.
    const noSessions = await makeService({ disabledGroups: ['sessions'] })
    checkRule(noSessions.guidePrompt(true, 'all', false, true, 's1'))
    checkRule(noSessions.guidePrompt(false, 'all', false, true, 's1'))
    checkRule(await initInstructions(noSessions, 's1', false))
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
