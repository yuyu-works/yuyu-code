import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BotChangeEntry as BotChangeEntryModel,
  BotTargetAccessEntry as BotTargetAccessEntryModel,
  ThreadEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotChangeEntry } from '@renderer/features/session/entries/bot-change-entry'
import { BotTargetAccessEntry } from '@renderer/features/session/entries/bot-target-access-entry'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { receiveSshVault, useSshVaultStore } from '@renderer/stores/ssh-vault'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'bot-scope'

function seedEntry(entry: ThreadEntry): void {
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
          order: [entry.id],
          byId: { [entry.id]: entry },
          session: {
            id: SESSION,
            agentId: 'codex',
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
    },
  } as never)
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  receiveSshVault(null, {
    enabled: true,
    plainTextSecrets: false,
    credentials: [],
    servers: [
      {
        id: 'srv-prod',
        alias: 'prod-db',
        name: 'Primary DB',
        host: 'db.prod.example',
        port: 22,
        username: 'root',
        groups: [],
        tier: 'production',
        note: '',
        updatedAt: 1,
      },
    ],
  })
  await settle()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  useSshVaultStore.setState({ byHost: {} })
})

describe('Bot grant approval cards show complete scope details', () => {
  it('shows full path, distinct 4-tier wording, and danger styling for full access on BotTargetAccessCard', async () => {
    const fullEntry: BotTargetAccessEntryModel = {
      kind: 'bot_target_access',
      id: 'bta-full',
      botId: 'bot-1',
      botName: 'Ops Bot',
      botHandle: 'ops-bot',
      hostId: null,
      hostName: 'MacBook',
      platform: 'darwin',
      online: true,
      alreadyAuthorizedHost: false,
      requestedProjectPath: '/Users/me/code/secrets-repo',
      requestedProjectName: 'secrets-repo',
      availableProjects: [{ path: '/Users/me/code/secrets-repo', name: 'secrets-repo' }],
      existingProjects: [],
      level: 'full',
      reason: 'Deploy migration',
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(fullEntry)
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={fullEntry.id} />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('bta-full', '.ui-prc__card')!
    expect(card.textContent).toContain('/Users/me/code/secrets-repo')
    expect(card.textContent).toContain('full access')
    const levelBtn = queryProtectedEntryControl('bta-full', '.ks-bot-access__levelbtn')!
    expect(levelBtn.getAttribute('data-danger')).toBe('true')
    expect(levelBtn.textContent).toContain('Full access')

    cleanup()

    const hostEntry: BotTargetAccessEntryModel = {
      ...fullEntry,
      id: 'bta-host',
      requestedProjectPath: null,
      requestedProjectName: null,
      availableProjects: [
        { path: '/Users/me/code/alpha', name: 'alpha' },
        { path: '/Users/me/code/beta', name: 'beta' },
      ],
      level: 'commands',
    }
    seedEntry(hostEntry)
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={hostEntry.id} />
      </TooltipProvider>,
    )
    await settle()

    const hostCard = queryProtectedEntryControl('bta-host', '.ui-prc__card')!
    expect(hostCard.textContent).toContain('run commands')
    expect(hostCard.textContent).toContain('/Users/me/code/alpha')
    expect(hostCard.textContent).toContain('/Users/me/code/beta')
  })

  it('shows full path, whole computer, red full access, SSH user@host + production badge, and update widerGrantIndices on BotChangeCard', async () => {
    const baseBot = {
      name: 'Release Bot',
      handle: 'release-bot',
      description: 'Ships code',
      avatar: { kind: 'preset', preset: 'fox', palette: 'fox' } as const,
      agentId: 'codex' as const,
      model: null,
      effort: null,
      targets: [],
      scope: { level: 'read', web: false } as const,
      limits: {
        maxDaily: null,
        maxConcurrent: null,
        timeLimitMinutes: null,
        maxUnattendedRounds: null,
      },
    }

    const updateEntry: BotChangeEntryModel = {
      kind: 'bot_change',
      id: 'bc-update',
      action: 'update',
      botId: 'bot-1',
      before: {
        ...baseBot,
        grants: [
          { kind: 'project', hostId: null, path: '/Users/me/code/app', name: 'app', level: 'read' },
        ],
      },
      bot: {
        ...baseBot,
        grants: [
          { kind: 'project', hostId: null, path: '/Users/me/code/app', name: 'app', level: 'full' },
          { kind: 'computer', hostId: null, hostName: 'MacBook', level: 'full' },
          { kind: 'ssh', serverId: 'srv-prod', name: 'Primary DB', level: 'exec' },
        ],
      },
      proposer: {
        botId: 'proposer-bot',
        botName: 'Helper Bot',
        widerGrantIndices: [0, 1, 2],
      },
      sessions: null,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(updateEntry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={updateEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('bc-update', '.ui-prc__card')!
    expect(card.textContent).toContain('/Users/me/code/app')
    expect(card.textContent).toContain('Whole computer')
    expect(card.textContent).toContain('root@db.prod.example')
    expect(card.textContent).toContain('Production')
    expect(card.querySelector('[data-prod]')).not.toBeNull()
    expect(card.querySelector('[data-danger="true"]')?.textContent).toContain('Full access')
    const updateRows = [...card.querySelectorAll('.kbh-facts__lines > span')]
    expect(updateRows.length).toBe(3)
    for (const row of updateRows) {
      const levels = row.querySelectorAll('.kbh-grant__level')
      const lastLevel = levels[levels.length - 1]!
      const wider = row.querySelector('.kbh-wider')!
      expect(wider).not.toBeNull()
      expect(lastLevel.compareDocumentPosition(wider) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
        0,
      )
    }

    cleanup()

    const createEntry: BotChangeEntryModel = {
      ...updateEntry,
      id: 'bc-create',
      action: 'create',
      botId: null,
      before: null,
      proposer: {
        botId: 'proposer-bot',
        botName: 'Helper Bot',
        widerGrantIndices: [0, 1],
      },
    }
    seedEntry(createEntry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={createEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const createCard = queryProtectedEntryControl('bc-create', '.ui-prc__card')!
    const createRows = [...createCard.querySelectorAll('.kbh-facts__lines > span')]
    expect(createRows.length).toBe(3)
    for (const row of createRows.slice(0, 2)) {
      const level = row.querySelector('.kbh-grant__level')!
      const wider = row.querySelector('.kbh-wider')!
      expect(wider).not.toBeNull()
      expect(level.compareDocumentPosition(wider) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    }
  })
})
