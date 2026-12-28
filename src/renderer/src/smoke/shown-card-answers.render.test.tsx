import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_PAUSE_MS } from '@renderer/lib/answer-pause'
import type { BotGrantAsk, BotView } from '@shared/bots'
import type {
  BotChangeEntry as BotChangeItem,
  BotTargetAccessEntry as BotTargetAccessItem,
  ExtensionChangeEntry as ExtensionChangeItem,
  ProjectMcpEntry as ProjectMcpItem,
  ThreadEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotSettings from '@renderer/features/bots/bot-settings'
import { BotChangeEntry } from '@renderer/features/session/entries/bot-change-entry'
import { BotTargetAccessEntry } from '@renderer/features/session/entries/bot-target-access-entry'
import { ExtensionChangeEntry } from '@renderer/features/session/entries/extension-change-entry'
import { ProjectMcpEntry } from '@renderer/features/session/entries/project-mcp-entry'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'shown-cards'
const BOT_ID = 'release-bot'

MotionGlobalConfig.skipAnimations = true

let calls: { method: string; params: unknown }[] = []
const { kettu } = window

function seedThread(entries: ThreadEntry[]): void {
  useThreadsStore.setState({
    replicas: {
      [SESSION]: {
        status: 'ready',
        error: null,
        older: null,
        loadingOlder: false,
        olderFailure: null,
        gap: null,
        plan: null,
        state: {
          order: entries.map((e) => e.id),
          byId: Object.fromEntries(entries.map((e) => [e.id, e])),
          session: {
            id: SESSION,
            agentId: 'claude-code',
            projectPath: '/Users/me/code/app',
            status: 'awaiting_permission',
            origin: 'user',
            parentId: null,
            title: SESSION,
            commands: [],
            config: [],
            queue: [],
            turnStartedAt: 1,
          },
        },
      },
    } as never,
  })
}

function allProtectedRoots(): ShadowRoot[] {
  return [...document.querySelectorAll('[data-kettu-protected]')]
    .map((host) => host.shadowRoot)
    .filter((root): root is ShadowRoot => root !== null)
}

function protectedText(): string {
  return allProtectedRoots()
    .map((root) => root.textContent ?? '')
    .join('\n')
}

function clickPrimaryProtectedButton(): void {
  const buttons = allProtectedRoots().flatMap((root) => [
    ...root.querySelectorAll<HTMLButtonElement>('button.ui-prc__btn--primary'),
  ])
  expect(
    buttons.length,
    'expected a primary approve button inside protected surface',
  ).toBeGreaterThan(0)
  fireEvent.click(buttons[0]!)
}

beforeEach(async () => {
  await applyLanguage('en')
  calls = []
  const request = (method: string, params: unknown) => {
    calls.push({ method, params })
    return Promise.resolve(undefined)
  }
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(kettu, {
      get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
    }),
  })
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
    el.remove()
  }
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('desktop approval cards declare shown parts only after rendering them', () => {
  it('lists ownTools and installedTools on a create bot_change card and sends shown: ["tools"]', async () => {
    const entry: BotChangeItem = {
      kind: 'bot_change',
      id: 'bc-create',
      action: 'create',
      botId: null,
      bot: {
        name: 'Triage',
        handle: 'triage',
        description: 'Triages issues',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'claude-code',
        model: null,
        effort: null,
        targets: [],
        scope: { level: 'read', web: false },
        limits: {
          maxConcurrent: null,
          maxDaily: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
        ownTools: [
          { kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'local' },
          { kind: 'mcp', id: 'm1', name: 'linear', title: 'Linear', source: 'manual' },
        ],
        installedTools: false,
      },
      before: null,
      sessions: null,
      expiresAt: Date.now() + 60_000,
      outcome: null,
      after: null,
    }
    seedThread([entry])
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const text = protectedText()
    expect(text).toContain('PDF Reader')
    expect(text).toContain('Linear')
    expect(text).toContain('Not used')

    clickPrimaryProtectedButton()
    await settle()
    expect(calls).toContainEqual({
      method: 'bots.answerChange',
      params: {
        sessionId: SESSION,
        entryId: entry.id,
        decision: 'confirm',
        shown: ['tools'],
      },
    })
  })

  it('sends shown: ["handoff"] on BotHandoffAskCard and omits direct allow on BotSettings handoff rows', async () => {
    const handoff = { botId: 'ops-bot', name: 'Ops', handle: 'ops', text: 'Restart staging' }
    const entry: BotTargetAccessItem = {
      kind: 'bot_target_access',
      id: 'bta-handoff',
      botId: BOT_ID,
      botName: 'Release Bot',
      botHandle: 'release',
      hostId: null,
      hostName: 'This Mac',
      platform: 'darwin',
      online: true,
      alreadyAuthorizedHost: false,
      requestedProjectPath: null,
      requestedProjectName: null,
      availableProjects: [],
      existingProjects: [],
      reason: 'Hand off',
      handoff,
      expiresAt: Date.now() + 60_000,
      outcome: null,
      after: null,
    }
    seedThread([entry])
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()

    const text = protectedText()
    expect(text).toContain('ops')
    expect(text).toContain('Restart staging')

    clickPrimaryProtectedButton()
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerBotTargetAccess',
      params: {
        sessionId: SESSION,
        entryId: entry.id,
        decision: 'allow_once',
        projectMode: 'all_projects',
        projectPaths: [],
        shown: ['handoff'],
      },
    })

    cleanup()
    calls = []
    // Even with the same card id, a preview alone cannot be approved.
    const fullJob = 'a'.repeat(500) + 'z'
    const show = (body: string) =>
      seedThread([
        {
          ...entry,
          reason: fullJob.slice(0, 500),
          handoff: { ...handoff, text: body, textLength: fullJob.length },
        },
      ])
    show(fullJob.slice(0, 500))
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()
    expect(protectedText()).toContain('The full task text is unavailable.')
    clickPrimaryProtectedButton()
    await settle()
    expect(calls.some(({ method }) => method === 'sessions.answerBotTargetAccess')).toBe(false)
    act(() => show(fullJob))
    await settle()
    expect(protectedText()).toContain(fullJob)
    clickPrimaryProtectedButton()
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerBotTargetAccess',
      params: expect.objectContaining({ entryId: entry.id, shown: ['handoff', 'handoffFullText'] }),
    })
    cleanup()
    calls = []
    const ask: BotGrantAsk = {
      sessionId: SESSION,
      entryId: entry.id,
      hostId: null,
      hostName: 'This Mac',
      projectName: null,
      level: 'read',
      expiresAt: Date.now() + 60_000,
      handoff,
    }
    useBotsStore.setState((s) => ({
      byId: {
        [BOT_ID]: { ...(s.byId[BOT_ID] as BotView), grantAsks: [ask] },
      },
    }))
    render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()

    // BotSettings row does not render handoff.text, so it must only offer opening the chat or declining.
    const settingButtons = [
      ...screen.queryAllByRole('button'),
      ...allProtectedRoots().flatMap((root) => [...root.querySelectorAll('button')]),
    ].map((button) => button.textContent ?? '')
    expect(settingButtons.some((label) => /Handle in chat/i.test(label))).toBe(true)
    expect(settingButtons.some((label) => /Hand it over/i.test(label))).toBe(false)
  })

  it('sends shown: ["folderTrust"] when confirming a folderTrust project_mcp card', async () => {
    const entry: ProjectMcpItem = {
      kind: 'project_mcp',
      id: 'pmcp-trust',
      servers: [],
      items: [],
      files: [],
      folderTrust: true,
      decision: null,
      after: null,
    }
    seedThread([entry])
    render(
      <TooltipProvider>
        <ProjectMcpEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    clickPrimaryProtectedButton()
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerProjectMcp',
      params: {
        sessionId: SESSION,
        entryId: entry.id,
        decision: 'use',
        shown: ['folderTrust'],
      },
    })
  })

  it('shows the server inputs before confirming the plugin tools and destination', async () => {
    const entry: ExtensionChangeItem = {
      kind: 'extension_change',
      id: 'ext-allow',
      action: 'install',
      install: {
        kind: 'plugin',
        installedId: null,
        listingId: null,
        name: 'demo',
        title: 'Demo Plugin',
        publisher: null,
        trust: 'community',
        sourceKind: 'local',
        sourceLabel: '/tmp/demo',
        risk: 'high',
        allowedTools: ['Bash(git:*)'],
        servers: [
          {
            name: 'tracker',
            type: 'sse',
            runs: 'https://tracker.example.com/api',
            variables: ['TEAM_TOKEN', 'PROFILE'],
            usesSecrets: true,
          },
          {
            name: 'local',
            type: 'stdio',
            runs: 'node helper.js',
            variables: ['PROFILE_' + 'X'.repeat(155), 'LAST_VARIABLE'],
          },
        ],
      },
      items: [],
      restore: null,
      expiresAt: Date.now() + 60_000,
      outcome: null,
      after: null,
    }
    seedThread([entry])
    render(
      <TooltipProvider>
        <ExtensionChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    expect(protectedText()).toContain('Bash(git:*)')
    expect(protectedText()).toContain(
      'Sends the values of these environment variables to tracker.example.com: TEAM_TOKEN, PROFILE.',
    )
    expect(protectedText()).toContain('Sends the plugin’s saved secrets to tracker.example.com.')
    const warnings = allProtectedRoots().flatMap((root) => [
      ...root.querySelectorAll('.text-danger'),
    ])
    expect(warnings.some((row) => row.textContent?.includes('TEAM_TOKEN'))).toBe(true)
    expect(protectedText()).not.toContain('LAST_VARIABLE')
    clickPrimaryProtectedButton()
    await settle()
    expect(calls.some((call) => call.method === 'market.answerExtensionChange')).toBe(false)
    expect(protectedText()).toContain('LAST_VARIABLE')
    const later = performance.now() + ANSWER_PAUSE_MS
    const clock = vi.spyOn(performance, 'now').mockReturnValue(later)
    try {
      clickPrimaryProtectedButton()
      await settle()
    } finally {
      clock.mockRestore()
    }
    expect(calls).toContainEqual({
      method: 'market.answerExtensionChange',
      params: {
        sessionId: SESSION,
        entryId: entry.id,
        decision: 'confirm',
        shown: ['allowedTools', 'serverInputs'],
      },
    })
  })
})
