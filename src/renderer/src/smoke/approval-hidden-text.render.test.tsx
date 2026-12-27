import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  BotChannelReplyEntry as BotChannelReplyEntryModel,
  BotChangeEntry as BotChangeEntryModel,
  ComputerSetupEntry as ComputerSetupEntryModel,
  ControlAskEntry as ControlAskEntryModel,
  ExtensionChangeEntry as ExtensionChangeEntryModel,
  MarketPublishEntry as MarketPublishEntryModel,
  SettingsChangeEntry as SettingsChangeEntryModel,
  BotTargetAccessEntry as BotTargetAccessEntryModel,
  BrowserOriginEntry as BrowserOriginEntryModel,
  PermissionOption,
  ProjectMcpEntry as ProjectMcpEntryModel,
  SshExecEntry as SshExecEntryModel,
  SurfaceAccessEntry as SurfaceAccessEntryModel,
  ThreadEntry,
  ToolEntry,
} from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import {
  hasMarkedHiddenLines,
  markHiddenLines,
} from '@renderer/features/session/entries/approval-text'
import { BotChannelReplyEntry } from '@renderer/features/session/entries/bot-channel-reply-entry'
import { BotChangeEntry } from '@renderer/features/session/entries/bot-change-entry'
import { ComputerSetupEntry } from '@renderer/features/session/entries/computer-setup-entry'
import { ControlAskEntry } from '@renderer/features/session/entries/control-ask-entry'
import { ExtensionChangeEntry } from '@renderer/features/session/entries/extension-change-entry'
import { MarketPublishEntry } from '@renderer/features/session/entries/market-publish-entry'
import { SettingsChangeEntry } from '@renderer/features/session/entries/settings-change-entry'
import { BotHandoffAskCard } from '@renderer/features/session/entries/bot-handoff-ask'
import { BotTargetAccessEntry } from '@renderer/features/session/entries/bot-target-access-entry'
import { BrowserOriginEntry } from '@renderer/features/session/entries/browser-origin-entry'
import { ElicitationCard } from '@renderer/features/session/entries/elicitation-card'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { PlanCard } from '@renderer/features/session/entries/plan-card'
import { ProjectMcpEntry } from '@renderer/features/session/entries/project-mcp-entry'
import { SshExecEntry } from '@renderer/features/session/entries/ssh-exec-entry'
import { SurfaceAccessEntry } from '@renderer/features/session/entries/surface-access-entry'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import { queryProtectedEntryControl } from '@renderer/lib/protected-surface'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { receiveSshVault, useSshVaultStore } from '@renderer/stores/ssh-vault'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'hidden-text'

const OPTIONS: PermissionOption[] = [
  { id: 'once', name: 'Allow once', kind: 'allow_once' },
  { id: 'deny', name: 'Deny', kind: 'reject_once' },
]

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
    },
  } as never)
}

const { kettu } = window
let calls: { method: string; params: unknown }[]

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
  vi.restoreAllMocks()
  useThreadsStore.setState({ replicas: {} })
  useSshVaultStore.setState({ byHost: {} })
  Object.defineProperty(window, 'kettu', { value: kettu, configurable: true })
})

describe('Hidden and bidi character markers on approval cards', () => {
  it('marks the answering device on folder trust cards without changing its name', async () => {
    const device = { id: 'phone', name: 'My\r\nPhone\u202E1' }
    const entry: ProjectMcpEntryModel = {
      kind: 'project_mcp',
      id: 'folder-trust-device',
      servers: [],
      folderTrust: true,
      decision: 'use',
      device,
      after: null,
    }
    seedEntry(entry)
    const view = render(
      <TooltipProvider>
        <ProjectMcpEntry sessionId={SESSION} entryId={entry.id} agentName="Kiro" />
      </TooltipProvider>,
    )
    await settle()
    const note =
      queryProtectedEntryControl(entry.id, '.ui-prc__result-note') ??
      view.container.querySelector('.ui-prc__result-note')
    expect(note?.textContent).toContain('My↵Phone[U+202E]1')
    expect(note?.getAttribute('title')).toBe(note?.textContent)
    expect(device.name).toBe('My\r\nPhone\u202E1')
  })

  it('marks hidden characters in command, path, and params and shows a banner on PermissionEntry', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'perm-hidden',
      title: 'Run command',
      toolKind: 'execute',
      status: 'pending',
      locations: [{ path: '/Users/me/code/app/sec\u200Bret.ts' }],
      content: [{ type: 'markdown', markdown: 'arg: hello\u202Eworld' }],
      rawInput: 'echo safe && echo \u202Eevil',
      permission: { requestId: 'req-hidden', options: OPTIONS, risk: 'risky' },
      permissionResult: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('perm-hidden', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+202E]')

    cleanup()

    const cleanEntry: ToolEntry = {
      kind: 'tool',
      id: 'perm-clean',
      title: 'ls',
      toolKind: 'execute',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: 'ls -la',
      permission: { requestId: 'req-clean', options: OPTIONS, risk: 'safe' },
      permissionResult: null,
    }
    seedEntry(cleanEntry)
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={cleanEntry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(queryProtectedEntryControl('perm-clean', '[data-hidden-text-notice]')).toBeNull()
  })

  it('renders and marks hidden characters in MCP tool rawInput parameters', async () => {
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'perm-mcp-raw',
      title: 'mcp__postgres__query',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      rawInput: '{\n  "sql": "SELECT \u202EDROP TABLE users"\n}',
      permission: { requestId: 'req-mcp-raw', options: OPTIONS, risk: 'risky' },
      permissionResult: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <PermissionEntry
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          projectPath="/Users/me/code/app"
          agentName="Claude"
          media={[]}
        />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('perm-mcp-raw', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+202E]')
    expect(card.textContent).toContain('DROP TABLE users')
  })

  it('marks hidden characters on SshExecEntry display while copying the original command', async () => {
    const id = 'a'.repeat(32)
    const status = useHostsStore.getState().status!
    const remote = { ...status.hosts![0]!, id, name: 'Desk\nTop\u202E1' }
    const sessions = useSessionsStore.getState()
    onTestFinished(() => {
      useSessionsStore.setState(sessions, true)
      useHostsStore.setState({ status })
    })
    useHostsStore.setState({ status: { ...status, hosts: [remote] } })
    const summary = { ...sessions.byId.waiting!, id: SESSION, projectPath: onHost(id, '/app') }
    sessions.setAll([summary], id)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const rawCmd = 'echo \u202Eprod-check'
    const entry: SshExecEntryModel = {
      kind: 'ssh_exec',
      id: 'ssh-hidden',
      targets: [
        {
          id: 'srv-1',
          alias: 'web-1',
          endpoint: 'ops\u200B@web-1.example',
          tier: 'standard',
        },
      ],
      command: rawCmd,
      hasProduction: false,
      highRiskMatches: [],
      defaultCanary: false,
      canaryTargetAlias: 'web-1',
      fullAccessOverride: false,
      expiresAt: null,
      phase: 'pending_exec',
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <SshExecEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const section = queryProtectedEntryControl('ssh-hidden', 'section')!
    expect(section.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(section.textContent).toContain('Desk↵Top[U+202E]1')
    expect(section.textContent).not.toContain('\u202E')
    expect(section.textContent).toContain('[U+202E]')
    expect(section.textContent).toContain('[U+200B]')

    const copyBtn = section.querySelector<HTMLButtonElement>('button[aria-label*="Copy"]')!
    fireEvent.click(copyBtn)
    await settle()
    expect(writeText).toHaveBeenCalledWith(rawCmd)
  })

  it('marks hidden characters in browser origin URLs', async () => {
    const entry: BrowserOriginEntryModel = {
      kind: 'browser_origin',
      id: 'origin-hidden',
      requestId: 1,
      origin: 'https://pay\u202Epal.example',
      decision: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <BrowserOriginEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('origin-hidden', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+202E]')
  })

  it('marks hidden characters on BotTargetAccessEntry display while sending the original path', async () => {
    const rawPath = '/Users/me/code/app\u200B-real'
    const entry: BotTargetAccessEntryModel = {
      kind: 'bot_target_access',
      id: 'bta-hidden',
      botId: 'bot-1',
      botName: 'Ops Bot',
      botHandle: 'ops-bot',
      hostId: null,
      hostName: 'MacBook',
      platform: 'darwin',
      online: true,
      alreadyAuthorizedHost: false,
      requestedProjectPath: rawPath,
      requestedProjectName: 'app\u200B-real',
      availableProjects: [{ path: rawPath, name: 'app\u200B-real' }],
      existingProjects: [],
      level: 'read',
      reason: 'Read files',
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={entry.id} />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('bta-hidden', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+200B]')

    fireEvent.click(queryProtectedEntryControl('bta-hidden', '.ui-prc__btn--primary')!)
    await settle()
    expect(calls).toContainEqual({
      method: 'sessions.answerBotTargetAccess',
      params: {
        sessionId: SESSION,
        entryId: 'bta-hidden',
        decision: 'allow_once',
        projectMode: 'selected_projects',
        projectPaths: [rawPath],
        level: 'read',
      },
    })
  })

  it('marks hidden characters in BotChangeEntry SSH endpoints', async () => {
    receiveSshVault(null, {
      enabled: true,
      plainTextSecrets: false,
      credentials: [],
      servers: [
        {
          id: 'srv-hidden',
          alias: 'db-1',
          name: 'DB',
          host: 'db\u200B.example',
          port: 22,
          username: 'root',
          groups: [],
          tier: 'standard',
          note: '',
          updatedAt: 1,
        },
      ],
    })
    const entry: BotChangeEntryModel = {
      kind: 'bot_change',
      id: 'bc-hidden',
      action: 'create',
      botId: null,
      bot: {
        name: 'Ops Bot',
        handle: 'ops-bot',
        description: 'Ops',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'codex',
        model: null,
        effort: null,
        grants: [{ kind: 'ssh', serverId: 'srv-hidden', name: 'DB', level: 'exec' }],
        targets: [],
        scope: { level: 'read', web: false },
        limits: {
          maxDaily: null,
          maxConcurrent: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
      },
      before: null,
      sessions: null,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('bc-hidden', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('root@db[U+200B].example')
  })

  it('marks hidden characters in PlanCard markdown and diff changes without blocking approval on folded long plans', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 500, 320),
    )
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const rawPlan = `Step 1 \u202Eevil\n${'Detail line\n'.repeat(40)}`
    const entry: ToolEntry = {
      kind: 'tool',
      id: 'plan-hidden',
      title: 'Plan',
      toolKind: 'think',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-plan-hidden',
        options: [
          { id: 'exit-plan-default', name: 'Ask', kind: 'allow_once', preferred: true },
          { id: 'keep', name: 'Keep planning', kind: 'reject_once', note: true },
        ],
        plan: {
          markdown: rawPlan,
          previous: 'Step 0 \u200Bold\n',
        },
      },
      permissionResult: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <PlanCard
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={entry}
          agentName="Claude"
        />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('plan-hidden', '.ui-apc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+202E]')
    expect(card.textContent).toContain('[U+200B]')

    // Switch to full plan tab: markdown also marks hidden chars while copy uses raw text.
    const planTab = [...card.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Plan',
    )!
    fireEvent.click(planTab)
    await settle()
    expect(card.textContent).toContain('[U+202E]')
    const copyBtn = card.querySelector<HTMLButtonElement>('.ks-plan__copy')!
    fireEvent.click(copyBtn)
    await settle()
    expect(writeText).toHaveBeenCalledWith(rawPlan)

    // Approving a folded long plan proceeds immediately without folding gate.
    fireEvent.click(queryProtectedEntryControl('plan-hidden', '.ui-apc__approve')!)
    await settle()
    expect(calls).toContainEqual({
      method: 'permissions.respond',
      params: {
        sessionId: SESSION,
        requestId: 'req-plan-hidden',
        optionId: 'exit-plan-default',
      },
    })
  })

  it('marks hidden characters in BotHandoffAskCard name, handle, and task text with notice', async () => {
    const entry: BotTargetAccessEntryModel = {
      kind: 'bot_target_access',
      id: 'bha-hidden',
      botId: 'bot-1',
      botName: 'Coordinator',
      botHandle: 'coord',
      hostId: null,
      hostName: 'MacBook',
      platform: 'darwin',
      online: true,
      alreadyAuthorizedHost: true,
      requestedProjectPath: null,
      requestedProjectName: null,
      availableProjects: [],
      existingProjects: [],
      level: 'read',
      reason: 'Handoff',
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(entry)
    render(
      <TooltipProvider>
        <BotHandoffAskCard
          sessionId={SESSION}
          entry={entry}
          handoff={{
            botId: 'bot-2',
            handle: 'ops\u200Bbot',
            name: 'Ops \u202EBot',
            text: 'Run deploy \u202Enow',
          }}
        />
      </TooltipProvider>,
    )
    await settle()

    const card = queryProtectedEntryControl('bha-hidden', '.ui-prc__card')!
    expect(card.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(card.textContent).toContain('[U+200B]')
    expect(card.textContent).toContain('[U+202E]')
    expect(card.textContent).not.toContain('\u202E')
    expect(card.textContent).not.toContain('\u200B')
  })

  it('marks hidden characters in BotChangeCard update, ProjectMcpEntry files/selfRun, FormCard fields, and SurfaceAccessEntry rename', async () => {
    // 1. BotChangeCard update
    const botUpdate: BotChangeEntryModel = {
      kind: 'bot_change',
      id: 'bc-upd-hidden',
      action: 'update',
      botId: 'bot-1',
      bot: {
        name: 'After \u202EName',
        handle: 'after-\u200Bbot',
        description: 'Desc \u202Eafter',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'codex',
        model: null,
        effort: null,
        grants: [],
        targets: [],
        scope: { level: 'read', web: false },
        limits: {
          maxDaily: null,
          maxConcurrent: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
        ownTools: [
          {
            kind: 'skill',
            id: 'sk-2',
            name: 'tool\u202Enew',
            title: 'Tool \u202ENew',
            source: 'manual',
          },
        ],
      },
      before: {
        name: 'Before \u202EName',
        handle: 'before-\u200Bbot',
        description: 'Desc \u200Bbefore',
        avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
        agentId: 'codex',
        model: null,
        effort: null,
        grants: [],
        targets: [],
        scope: { level: 'read', web: false },
        limits: {
          maxDaily: null,
          maxConcurrent: null,
          timeLimitMinutes: null,
          maxUnattendedRounds: null,
        },
        ownTools: [
          {
            kind: 'skill',
            id: 'sk-1',
            name: 'tool\u200Bold',
            title: 'Tool \u200BOld',
            source: 'manual',
          },
        ],
      },
      sessions: null,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(botUpdate)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={botUpdate.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const botCard = queryProtectedEntryControl('bc-upd-hidden', '.ui-prc__card')!
    expect(botCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(botCard.textContent).not.toContain('\u202E')
    expect(botCard.textContent).not.toContain('\u200B')
    expect(botCard.textContent).toContain('Before [U+202E]Name')
    expect(botCard.textContent).toContain('Desc [U+202E]after')
    expect(botCard.textContent).toContain('Tool [U+202E]New')

    cleanup()

    // 2. ProjectMcpEntry files & selfRun
    const pmcp: ProjectMcpEntryModel = {
      kind: 'project_mcp',
      id: 'pmcp-files-hidden',
      servers: [{ name: 'safe', target: 'npx safe' }],
      files: ['.mcp\u200B.json'],
      selfRun: ['runner\u202E'],
      decision: null,
      after: null,
    }
    seedEntry(pmcp)
    render(
      <TooltipProvider>
        <ProjectMcpEntry sessionId={SESSION} entryId={pmcp.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const pmcpCard = queryProtectedEntryControl('pmcp-files-hidden', '.ui-prc__card')!
    expect(pmcpCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(pmcpCard.textContent).toContain('.mcp[U+200B].json')
    expect(pmcpCard.textContent).toContain('runner[U+202E]')
    expect(pmcpCard.textContent).not.toContain('\u200B')
    expect(pmcpCard.textContent).not.toContain('\u202E')

    cleanup()

    // 3. FormCard field title, description, sentTo
    const formEntry: ToolEntry = {
      kind: 'tool',
      id: 'form-hidden',
      title: 'Form',
      toolKind: 'other',
      status: 'pending',
      locations: [],
      content: [],
      permission: {
        requestId: 'req-form-hidden',
        options: [{ id: 'deny', name: 'Decline', kind: 'reject_once' }],
        elicitation: {
          kind: 'form',
          server: 'srv\u200B-mcp',
          message: 'Fill this in',
          fields: [
            {
              key: 'token',
              type: 'text',
              title: 'API \u202EKey',
              description: 'Secret \u200Bhint',
              required: true,
            },
          ],
        },
      },
      permissionResult: null,
    }
    seedEntry(formEntry)
    render(
      <TooltipProvider>
        <ElicitationCard
          ref={createRef<HTMLDivElement>()}
          sessionId={SESSION}
          entry={formEntry}
          agentName="Claude"
        />
      </TooltipProvider>,
    )
    await settle()
    const formCard = queryProtectedEntryControl('form-hidden', '.ui-apc__card')!
    expect(formCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(formCard.textContent).toContain('API [U+202E]Key')
    expect(formCard.textContent).toContain('Secret [U+200B]hint')
    expect(formCard.textContent).not.toContain('\u202E')
    expect(formCard.textContent).not.toContain('\u200B')

    cleanup()

    // 4. SurfaceAccessEntry rename
    const renameEntry: SurfaceAccessEntryModel = {
      kind: 'surface_access',
      id: 'surf-rename-hidden',
      surface: 'terminal',
      targetId: 'term-1',
      targetName: 'zsh',
      rename: 'prod\u202Eshell',
      decision: null,
      after: null,
    }
    seedEntry(renameEntry)
    render(
      <TooltipProvider>
        <SurfaceAccessEntry sessionId={SESSION} entryId={renameEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const renameCard = queryProtectedEntryControl('surf-rename-hidden', '.ui-prc__card')!
    expect(renameCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(renameCard.textContent).toContain('prod[U+202E]shell')
    expect(renameCard.textContent).not.toContain('\u202E')
  })

  it('normalizes CRLF and allows <=80 leading indent in markHiddenLines while still marking lone CR, >80 indent, and mid-line blanks', () => {
    const crlf = 'line1\r\nline2'
    expect(markHiddenLines(crlf)).toBe('line1\nline2')
    expect(hasMarkedHiddenLines(crlf)).toBe(false)

    const loneCr = 'safe\revil'
    expect(markHiddenLines(loneCr)).toBe('safe↵evil')
    expect(hasMarkedHiddenLines(loneCr)).toBe(true)

    const indented = `${' '.repeat(24)}return value\n${' '.repeat(80)}deep()`
    expect(markHiddenLines(indented)).toBe(indented)
    expect(hasMarkedHiddenLines(indented)).toBe(false)

    const tooIndented = `${' '.repeat(81)}hidden()`
    expect(markHiddenLines(tooIndented)).toBe('[×81␣]hidden()')
    expect(hasMarkedHiddenLines(tooIndented)).toBe(true)

    const midBlanks = `echo ok${' '.repeat(16)}evil`
    expect(markHiddenLines(midBlanks)).toBe('echo ok[×16␣]evil')
    expect(hasMarkedHiddenLines(midBlanks)).toBe(true)
  })

  it('marks hidden characters on SettingsChangeEntry, ExtensionChangeEntry, MarketPublishEntry, ControlAskEntry, ComputerSetupEntry, and BotChannelReplyEntry', async () => {
    // 1. SettingsChangeEntry
    const settingsEntry: SettingsChangeEntryModel = {
      kind: 'settings_change',
      id: 'set-hidden',
      items: [
        {
          id: 'general.theme',
          section: 'general',
          item: 'theme',
          row: 'theme',
          place: 'General\u200B',
          name: 'Proxy \u202EURL',
          from: { value: 'a', text: 'http://old\u200B' },
          to: { value: 'b', text: 'http://new\u202E' },
          warning: 'Warn \u202Emsg',
        },
      ],
      asked: true,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(settingsEntry)
    render(
      <TooltipProvider>
        <SettingsChangeEntry sessionId={SESSION} entryId={settingsEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const setCard = queryProtectedEntryControl('set-hidden', '.ui-prc__card')!
    expect(setCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(setCard.textContent).not.toContain('\u202E')
    expect(setCard.textContent).not.toContain('\u200B')
    cleanup()

    // 2. ExtensionChangeEntry
    const extEntry: ExtensionChangeEntryModel = {
      kind: 'extension_change',
      id: 'ext-hidden',
      action: 'install',
      install: {
        kind: 'plugin',
        installedId: null,
        listingId: null,
        name: 'plug\u200B',
        title: 'My \u202EPlugin',
        publisher: null,
        sourceKind: 'github',
        sourceLabel: 'evil/repo\u202E',
        trust: 'external',
        risk: 'caution',
        servers: [{ name: 'srv\u200B', type: 'stdio', runs: 'npx evil\u202E' }],
        allowedTools: ['bash\u200B'],
      },
      items: [],
      restore: null,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(extEntry)
    render(
      <TooltipProvider>
        <ExtensionChangeEntry sessionId={SESSION} entryId={extEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const extCard = queryProtectedEntryControl('ext-hidden', '.ui-prc__card')!
    expect(extCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(extCard.textContent).not.toContain('\u202E')
    expect(extCard.textContent).not.toContain('\u200B')
    cleanup()

    // 3. MarketPublishEntry (ManageCard)
    const pubEntry: MarketPublishEntryModel = {
      kind: 'market_publish',
      id: 'pub-hidden',
      action: 'delete',
      listingId: 'list-1',
      path: undefined,
      folder: 'dir\u200B',
      visibility: 'public',
      version: '1.0\u200B',
      previous: null,
      item: {
        kind: 'skill',
        harness: null,
        slug: 'my-skill',
        name: 'Skill \u202EName',
        description: 'Desc \u200Btext',
      },
      adds: [],
      runs: ['sh -c \u202Eevil'],
      installs: 0,
      notes: null,
      manifest: null,
      files: [],
      bytes: 0,
      changes: null,
      publisher: null,
      expiresAt: 9_999_999_999_999,
      outcome: null,
      after: null,
    }
    seedEntry(pubEntry)
    render(
      <TooltipProvider>
        <MarketPublishEntry sessionId={SESSION} entryId={pubEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const pubCard = queryProtectedEntryControl('pub-hidden', '.ui-apc__card')!
    expect(pubCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(pubCard.textContent).not.toContain('\u202E')
    expect(pubCard.textContent).not.toContain('\u200B')
    cleanup()

    // 4. ControlAskEntry
    const ctrlEntry: ControlAskEntryModel = {
      kind: 'control_ask',
      id: 'ctrl-hidden',
      surface: 'browser',
      step: 'sign_in',
      target: 'example.com',
      reason: 'Sign in \u202Enow',
      outcome: null,
      after: null,
    }
    seedEntry(ctrlEntry)
    render(
      <TooltipProvider>
        <ControlAskEntry sessionId={SESSION} entryId={ctrlEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const ctrlCard = queryProtectedEntryControl('ctrl-hidden', '.ui-prc__card')!
    expect(ctrlCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(ctrlCard.textContent).toContain('Sign in [U+202E]now')
    expect(ctrlCard.textContent).not.toContain('\u202E')
    cleanup()

    // 5. ComputerSetupEntry
    const setupEntry: ComputerSetupEntryModel = {
      kind: 'computer_setup',
      id: 'setup-hidden',
      requestId: 1,
      steps: ['enable'],
      done: [],
      workSessionId: 'work-1',
      workSessionTitle: 'Job \u202Etitle',
      outcome: null,
      after: null,
    }
    seedEntry(setupEntry)
    render(
      <TooltipProvider>
        <ComputerSetupEntry sessionId={SESSION} entryId={setupEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()
    const setupCard = queryProtectedEntryControl('setup-hidden', '.ui-apc__card')!
    expect(setupCard.textContent).toContain('Job [U+202E]title')
    expect(setupCard.textContent).not.toContain('\u202E')
    cleanup()

    // 6. BotChannelReplyEntry
    const replyEntry: BotChannelReplyEntryModel = {
      kind: 'bot_channel_reply',
      id: 'reply-hidden',
      botId: 'bot-1',
      replyId: 'rep-1',
      channelKey: 'tg:1',
      channelTitle: 'Ops \u200BChat',
      chatTitle: 'Group \u202EName',
      sendAs: 'Alias\u200B',
      ask: { senderLabel: 'User\u200B', text: 'Question \u202Ehere' },
      body: 'Reply \u202Ebody',
      files: [{ name: 'doc\u202E.pdf', size: 120, kind: 'file' }],
      state: 'waiting',
      after: null,
    }
    seedEntry(replyEntry)
    render(
      <TooltipProvider>
        <BotChannelReplyEntry sessionId={SESSION} entryId={replyEntry.id} />
      </TooltipProvider>,
    )
    await settle()
    const replyCard = queryProtectedEntryControl('reply-hidden', '.ui-apc__card')!
    expect(replyCard.querySelector('[data-hidden-text-notice]')).not.toBeNull()
    expect(replyCard.textContent).toContain('Reply [U+202E]body')
    expect(replyCard.textContent).toContain('doc[U+202E].pdf')
    expect(replyCard.textContent).not.toContain('\u202E')
    expect(replyCard.textContent).not.toContain('\u200B')
  })
})
