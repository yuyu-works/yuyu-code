import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGrantAsk, BotGrantLevel, BotTargetAccessOutcome, BotWebhook } from '@shared/bots'
import { Dialog } from '@renderer/components/ui/dialog'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotSettings from '@renderer/features/bots/bot-settings'
import { GrantAskRow } from '@renderer/features/bots/bot-task-rows'
import { AddGrantRow } from '@renderer/features/bots/grant-rows'
import { HeldGrants } from '@renderer/features/bots/held-grants'
import { SshGrantRow } from '@renderer/features/bots/ssh-grant-rows'
import { EntryRequestBody } from '@renderer/features/inbox/request-card'
import requestStyles from '@renderer/features/inbox/request-card-more.css?inline'
import { entryToInboxItem } from '@renderer/features/inbox/requests-model'
import { BotChatLevelMenu } from '@renderer/features/session/composer/session-place'
import { BotTargetAccessEntry } from '@renderer/features/session/entries/bot-target-access-entry'
import { Confirm as RemotePairingConfirm } from '@renderer/features/settings/remote-pairing'
import { SettingsDialogContent } from '@renderer/features/settings/settings-dialog'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useSshVaultStore } from '@renderer/stores/ssh-vault'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const BOT_ID = 'release-bot'
const SESSION = 'waiting'
const PROJECT = '/Users/me/code/secret-service'

function protectedText(): string {
  return getProtectedOverlayRoots()
    .map((root) => root.textContent ?? '')
    .join('\n')
}

function queryInProtected<T extends Element>(selector: string): T[] {
  const out: T[] = []
  for (const root of getProtectedOverlayRoots()) {
    out.push(...root.querySelectorAll<T>(selector))
  }
  return out
}

function seedTargetAsk(
  level: BotGrantLevel,
  path = PROJECT,
  extra: Partial<BotGrantAsk> = {},
  outcome: BotTargetAccessOutcome | null = null,
) {
  const ask: BotGrantAsk = {
    sessionId: SESSION,
    entryId: `ask-${level}`,
    projectName: 'secret-service',
    hostId: null,
    hostName: 'This Mac',
    level,
    expiresAt: Date.now() + 300_000,
    ...extra,
  }
  useBotsStore.setState((s) => ({
    byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, grantAsks: [ask] } },
  }))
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
          order: [ask.entryId],
          byId: {
            [ask.entryId]: {
              kind: 'bot_target_access',
              id: ask.entryId,
              botId: BOT_ID,
              botName: 'Release Bot',
              botHandle: 'release-bot',
              hostId: null,
              hostName: 'This Mac',
              platform: 'darwin',
              online: true,
              alreadyAuthorizedHost: false,
              requestedProjectPath: path,
              requestedProjectName: 'secret-service',
              availableProjects:
                extra.existingFolderGrantLevel && !extra.requestedFolder
                  ? [{ path, name: 'secret-service' }]
                  : [],
              existingProjects: [],
              reason: 'Need access',
              level,
              ...extra,
              expiresAt: ask.expiresAt,
              outcome,
              after: null,
            },
          },
          session: {
            id: SESSION,
            agentId: 'codex',
            projectPath: path,
            status: 'awaiting_permission',
            origin: 'user',
            parentId: null,
            title: 'Chat',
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

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  const { settings } = useSettingsStore.getState()
  useSettingsStore.setState({
    settings: { ...settings, appearance: { ...settings.appearance, trustInKettuLook: true } },
  })
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  useSshVaultStore.setState({ byHost: {} })
})

describe('PendingGrantAskRow exact level, full path, and SSH details', () => {
  it.each([
    ['read', 'Allow reading secret-service', 'Read only', false],
    ['write', 'Allow editing files in secret-service', 'Read-write files', false],
    [
      'commands',
      'Allow editing files and running commands in secret-service',
      'Read-write + commands',
      false,
    ],
    ['full', 'Allow full access to secret-service', 'Full access', true],
  ] as const)(
    'shows exact wording, full path, and danger state for %s level',
    async (level, expectedTitle, expectedBadge, expectDanger) => {
      seedTargetAsk(level)
      render(
        <TooltipProvider>
          <BotSettings botId={BOT_ID} page="projects" />
        </TooltipProvider>,
      )
      await settle()

      const text = protectedText()
      expect(text).toContain(expectedTitle)
      expect(text).toContain(expectedBadge)
      expect(text).toContain(PROJECT)
      const dangerBadge = queryInProtected('.kbs-ask-level--danger')
      const dangerTitle = queryInProtected('.kbs-ask-title--danger')
      expect(dangerBadge.length > 0).toBe(expectDanger)
      expect(dangerTitle.length > 0).toBe(expectDanger)
    },
  )

  it('shows SSH user@host endpoint and production badge for SSH asks', async () => {
    const ask: BotGrantAsk = {
      sessionId: SESSION,
      entryId: 'ask-ssh',
      projectName: null,
      hostName: 'deploy@prod.example.com',
      level: 'commands',
      expiresAt: Date.now() + 300_000,
      ssh: { alias: 'prod-api', level: 'exec' },
    }
    useBotsStore.setState((s) => ({
      byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, grantAsks: [ask] } },
    }))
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
            order: ['ask-ssh'],
            byId: {
              'ask-ssh': {
                kind: 'bot_ssh_access',
                id: 'ask-ssh',
                botId: BOT_ID,
                botName: 'Release Bot',
                serverId: 'srv-prod',
                alias: 'prod-api',
                endpoint: 'deploy@prod.example.com:2222',
                production: true,
                current: 'none',
                level: 'exec',
                reason: 'Check logs',
                expiresAt: ask.expiresAt,
                outcome: null,
                after: null,
              },
            },
            session: {
              id: SESSION,
              agentId: 'codex',
              projectPath: PROJECT,
              status: 'awaiting_permission',
              origin: 'user',
              parentId: null,
              title: 'Chat',
              commands: [],
              config: [],
              queue: [],
              turnStartedAt: 1,
            },
          },
        },
      } as never,
    })

    render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="ssh" />
      </TooltipProvider>,
    )
    await settle()

    const text = protectedText()
    expect(text).toContain('deploy@prod.example.com:2222')
    expect(queryInProtected('.ss-prod').length).toBe(1)
  })
})

describe('Full access styling, open full webhook banner, and pairing focus', () => {
  it('renders Full access in red in BotChatLevelMenu and ModelSection', async () => {
    const chatMenu = render(
      <TooltipProvider>
        <BotChatLevelMenu botId={BOT_ID} chatId="c1" level="read" />
      </TooltipProvider>,
    )
    await settle()
    const trigger = chatMenu.getByRole('button', { name: "This chat's level" })
    fireEvent.click(trigger)
    await settle()
    const menuItems = [...document.querySelectorAll('[data-slot="dropdown-menu-item"]')]
    const fullItem = menuItems.find((el) => el.textContent?.includes('Full access'))
    expect(fullItem?.getAttribute('data-variant')).toBe('destructive')
    expect(fullItem?.querySelector('.text-danger')).not.toBeNull()
    chatMenu.unmount()

    useBotsStore.setState((s) => ({
      byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, chatLevel: 'full' } },
    }))
    const modelView = render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="agent" />
      </TooltipProvider>,
    )
    await settle()
    const selectBtn = modelView.getByRole('button', { name: 'Level' })
    expect(selectBtn.querySelector('.text-danger')).not.toBeNull()
  })

  it('shows a prominent error notice for unverified Full access webhooks', async () => {
    const hook: BotWebhook = {
      id: 'bwh_open_full',
      name: 'Open Hook',
      instruction: 'Act immediately',
      maxLevel: 'full',
      callbackUrl: null,
      enabled: true,
      authMode: 'none',
      createdAt: 1,
      secretAt: 1,
    }
    useBotsStore.setState((s) => ({
      byId: {
        [BOT_ID]: {
          ...s.byId[BOT_ID]!,
          webhooks: [hook],
          webhookBaseUrl: 'https://hooks.example.com/w/',
        },
      },
    }))

    const view = render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="webhooks" />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(view.getByRole('button', { name: 'Open Open Hook' }))
    await settle()
    fireEvent.click(view.getByRole('tab', { name: 'Settings' }))
    await settle()

    const alert = view.getByRole('alert')
    expect(alert.getAttribute('data-tone')).toBe('error')
    expect(alert.textContent).toContain('Full access')
    expect(view.container.querySelector('.kbh-warn')).toBeNull()
  })

  it('marks the pairing name without focusing or renaming the device', async () => {
    const name = 'My\nPhone\u202E1'
    const onAnswer = vi.fn()
    const view = render(
      <TooltipProvider>
        <Dialog open onOpenChange={() => {}}>
          <SettingsDialogContent initialFocus={false}>
            <button type="button">Waiting</button>
          </SettingsDialogContent>
        </Dialog>
      </TooltipProvider>,
    )
    await settle()

    view.rerender(
      <TooltipProvider>
        <Dialog open onOpenChange={() => {}}>
          <SettingsDialogContent initialFocus={false}>
            <RemotePairingConfirm
              pairing={{
                state: 'confirm',
                code: '123456',
                device: {
                  id: 'dev-1',
                  name,
                  kind: 'phone',
                  platform: 'ios',
                  known: false,
                } as never,
              }}
              onAnswer={onAnswer}
            />
          </SettingsDialogContent>
        </Dialog>
      </TooltipProvider>,
    )
    await settle()

    const input = document.body.querySelector<HTMLInputElement>('#pair-name')!
    expect(input).not.toBeNull()
    expect(input.hasAttribute('autofocus')).toBe(false)
    expect(document.activeElement).not.toBe(input)
    if (document.activeElement) {
      fireEvent.keyDown(document.activeElement, { key: 'Enter' })
    }
    expect(onAnswer).not.toHaveBeenCalled()
    const form = input.form!
    expect(form.textContent).toContain('My↵Phone[U+202E]1')
    expect(form.textContent).not.toContain('\u202E')
    fireEvent.submit(form)
    expect(onAnswer).toHaveBeenCalledWith(true, name)
  })
})

describe('Hidden characters are marked in Bot grant ask display while RPC sends raw path', () => {
  it('marks RLO in requestedProjectPath on display and submits raw path', async () => {
    const rawPath = '/Users/me/code/\u202Esecret-app'
    const calls: { method: string; params: unknown }[] = []
    const origKettu = window.kettu
    const request = (method: string, params: unknown) => {
      calls.push({ method, params })
      return Promise.resolve(undefined)
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(origKettu, {
        get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
      }),
    })
    try {
      seedTargetAsk('write', rawPath, { grantRevision: 2 })
      render(
        <TooltipProvider>
          <BotSettings botId={BOT_ID} page="projects" />
        </TooltipProvider>,
      )
      await settle()

      expect(protectedText()).toContain('[U+202E]')
      const buttons = queryInProtected<HTMLButtonElement>('.kbs-ask-acts button')
      const allowOnceBtn = buttons.find((b) => b.textContent?.includes('Allow once'))!
      fireEvent.click(allowOnceBtn)
      await settle()

      const answerCall = calls.find((c) => c.method === 'sessions.answerBotTargetAccess')
      expect(answerCall?.params).toMatchObject({ projectPaths: [rawPath], grantRevision: 2 })
    } finally {
      Object.defineProperty(window, 'kettu', { value: origKettu, configurable: true })
    }
  })

  it('shows all 4 distinct grant levels, full path, danger full-access styling, and marked hidden chars on GrantAskRow', async () => {
    const cases: Array<{ level: BotGrantLevel; titleMatch: string; descMatch: string }> = [
      { level: 'read', titleMatch: 'Allow reading', descMatch: 'Wants to read' },
      { level: 'write', titleMatch: 'Allow editing files in', descMatch: 'Wants to edit' },
      {
        level: 'commands',
        titleMatch: 'Allow editing files and running commands in',
        descMatch: 'Wants to edit files and run commands in',
      },
      { level: 'full', titleMatch: 'Allow full access to', descMatch: 'Wants full access to' },
    ]
    for (const c of cases) {
      cleanup()
      const rawPath = `/Users/me/work/secret-${c.level}-\u202e`
      seedTargetAsk(c.level, rawPath)
      const bot = useBotsStore.getState().byId[BOT_ID]!
      const ask = bot.grantAsks![0]!
      render(
        <TooltipProvider>
          <GrantAskRow bot={bot} ask={ask} request={undefined} />
        </TooltipProvider>,
      )
      await settle()
      const text = protectedText()
      expect(text).toContain(c.titleMatch)
      expect(text).toContain(c.descMatch)
      expect(text).toContain('[U+202E]')
      const dangerNodes = queryInProtected('[data-danger="true"]')
      if (c.level === 'full') {
        expect(dangerNodes.length).toBeGreaterThan(0)
      } else {
        expect(dangerNodes).toHaveLength(0)
      }
    }
  })

  it('marks hidden and bidi characters in SshGrantRow and HeldGrants', async () => {
    const { container } = render(
      <TooltipProvider>
        <SshGrantRow
          botName="Ops\u200bBot"
          grant={{ kind: 'ssh', serverId: 'srv-1', name: 'Prod\u202eDB', level: 'exec' }}
          server={{
            id: 'srv-1',
            alias: 'Prod\u202eDB',
            host: 'db\u200b.example.com',
            port: 2222,
            username: 'root',
            groups: [],
            note: '',
            signIn: 'credential',
            tier: 'production',
            updatedAt: 1,
          }}
          held={false}
          onChange={() => {}}
          onRemove={() => {}}
        />
      </TooltipProvider>,
    )
    await settle()
    expect(container.textContent).toContain('Prod[U+202E]DB')
    expect(container.textContent).toContain('root@db[U+200B].example.com:2222')

    cleanup()
    seedTargetAsk('read')
    const base = useBotsStore.getState().byId[BOT_ID]!
    const heldBot = {
      ...base,
      name: 'Ops\u200bBot',
      grants: [
        {
          kind: 'ssh' as const,
          serverId: 'srv-held',
          name: 'Bastion\u202eHost',
          level: 'exec' as const,
        },
      ],
      grantHolds: [{ kind: 'ssh' as const, serverId: 'srv-held', was: 'read' as const }],
    }
    render(
      <TooltipProvider>
        <HeldGrants bot={heldBot} page="ssh" />
      </TooltipProvider>,
    )
    await settle()
    const heldText = protectedText()
    expect(heldText).toContain('Bastion[U+202E]Host')
    expect(heldText).toContain('Ops[U+200B]Bot')
  })
})

describe('Held SSH grants, GrantAskRow full paths, and elevated PendingGrantAsks', () => {
  it('shows user@host, production badge, and red Allow full access button on HeldGrants SSH rows', async () => {
    useSshVaultStore.setState({
      byHost: {
        __local__: {
          snapshot: {
            servers: [
              {
                id: 'srv-held-prod',
                alias: 'ProdAPI',
                host: 'api.prod.example.com',
                port: 2222,
                username: 'deploy',
                groups: [],
                note: '',
                signIn: 'credential',
                tier: 'production',
                updatedAt: 1,
              },
            ],
            groups: [],
          } as never,
          leases: [],
          forwards: [],
          loaded: true,
          loading: false,
          error: null,
        },
      },
    })
    const base = useBotsStore.getState().byId[BOT_ID]!
    const heldBot = {
      ...base,
      grants: [
        {
          kind: 'ssh' as const,
          serverId: 'srv-held-prod',
          name: 'ProdAPI',
          level: 'exec' as const,
        },
      ],
      grantHolds: [{ kind: 'ssh' as const, serverId: 'srv-held-prod', was: 'read' as const }],
    }
    render(
      <TooltipProvider>
        <HeldGrants bot={heldBot} page="ssh" />
      </TooltipProvider>,
    )
    await settle()

    const text = protectedText()
    expect(text).toContain('deploy@api.prod.example.com:2222')
    expect(queryInProtected('.ss-prod').length).toBe(1)

    const buttons = queryInProtected<HTMLButtonElement>('.kbs-space-acts button')
    const allowBtn = buttons.find((btn) => btn.textContent?.includes('Allow full access'))!
    expect(allowBtn).toBeTruthy()
    expect(allowBtn.getAttribute('data-variant')).toBe('destructive')
    expect(allowBtn.hasAttribute('data-danger')).toBe(true)
  })

  it('includes full requested path in GrantAskRow for register, unregister, and folder migration asks', async () => {
    const cases: Array<{
      label: string
      path: string
      askPatch: Partial<BotGrantAsk>
    }> = [
      {
        label: 'register',
        path: '/Users/me/code/new-project',
        askPatch: { registerProjectOnly: true },
      },
      {
        label: 'unregister',
        path: '/Users/me/code/old-project',
        askPatch: { unregisterProjectOnly: true },
      },
      {
        label: 'migrate',
        path: '/Users/me/code/migrated-folder',
        askPatch: { existingFolderGrantLevel: 'write' },
      },
    ]

    for (const item of cases) {
      cleanup()
      seedTargetAsk('write', item.path)
      const base = useBotsStore.getState().byId[BOT_ID]!
      const ask: BotGrantAsk = {
        ...base.grantAsks![0]!,
        ...item.askPatch,
      }
      render(
        <TooltipProvider>
          <GrantAskRow bot={base} ask={ask} request={undefined} />
        </TooltipProvider>,
      )
      await settle()
      expect(protectedText(), item.label).toContain(item.path)
    }
  })

  it('keeps PendingGrantAskRow elevated without an outer ProtectedSurface wrapper degrading it', async () => {
    seedTargetAsk('full')
    render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()

    const elevatedHosts = [...document.querySelectorAll('[data-kettu-protected="elevated"]')]
    const hasAskRow = elevatedHosts.some((host) =>
      Boolean(host.shadowRoot?.querySelector('.kbs-ask-acts')),
    )
    expect(hasAskRow).toBe(true)
  })
  it('shows level, red danger state, and permanent grant wording for register-project full access in BotSettings and GrantAskRow', async () => {
    seedTargetAsk('full', '/Users/me/code/new-secret-project')
    const base = useBotsStore.getState().byId[BOT_ID]!
    const registerAsk: BotGrantAsk = {
      ...base.grantAsks![0]!,
      registerProjectOnly: true,
      grantsChecked: true,
    }
    useBotsStore.setState((st) => ({
      byId: { [BOT_ID]: { ...st.byId[BOT_ID]!, grantAsks: [registerAsk] } },
    }))

    // 1) BotSettings PendingGrantAskRow
    render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()
    const settingsText = protectedText()
    expect(settingsText).toContain('Full access')
    expect(settingsText.toLowerCase()).toContain('permanent')
    expect(queryInProtected('.kbs-ask-level--danger').length).toBeGreaterThan(0)
    expect(queryInProtected('.kbs-ask-title--danger').length).toBeGreaterThan(0)
    cleanup()

    // 2) GrantAskRow (bot-task-rows)
    render(
      <TooltipProvider>
        <GrantAskRow bot={base} ask={registerAsk} request={undefined} />
      </TooltipProvider>,
    )
    await settle()
    const rowText = protectedText()
    expect(rowText).toContain('Full access')
    expect(rowText.toLowerCase()).toContain('permanent')
    expect(queryInProtected('[data-danger]').length).toBeGreaterThanOrEqual(2)
  })

  it('shows effective migrated level (Full access in red) when migrating a full folder grant with a read request in both places', async () => {
    seedTargetAsk('read', '/Users/me/code/folder-full-to-project')
    const base = useBotsStore.getState().byId[BOT_ID]!
    const migrateAsk: BotGrantAsk = {
      ...base.grantAsks![0]!,
      existingFolderGrantLevel: 'full',
    }
    useBotsStore.setState((st) => ({
      byId: { [BOT_ID]: { ...st.byId[BOT_ID]!, grantAsks: [migrateAsk] } },
    }))

    // 1) BotSettings PendingGrantAskRow
    render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()
    const settingsBadge = queryInProtected('.kbs-ask-level')[0]
    expect(settingsBadge?.textContent).toBe('Full access')
    expect(queryInProtected('.kbs-ask-level--danger').length).toBeGreaterThan(0)
    expect(queryInProtected('.kbs-ask-title--danger').length).toBeGreaterThan(0)
    cleanup()

    // 2) GrantAskRow (bot-task-rows)
    render(
      <TooltipProvider>
        <GrantAskRow bot={base} ask={migrateAsk} request={undefined} />
      </TooltipProvider>,
    )
    await settle()
    const dangerNodes = queryInProtected('[data-danger]')
    expect(dangerNodes.length).toBeGreaterThanOrEqual(2)
    expect(dangerNodes.some((el) => el.textContent === 'Full access')).toBe(true)
  })

  it('wraps PendingGrantAskRow description lines while leaving existing grants rows untouched', async () => {
    const longPath = '/Users/me/code/very-long-workspace/sub-folder/deeply-nested-project-name'
    seedTargetAsk('write', longPath)
    const base = useBotsStore.getState().byId[BOT_ID]!
    useBotsStore.setState(() => ({
      byId: {
        [BOT_ID]: {
          ...base,
          grants: [
            {
              kind: 'project',
              hostId: null,
              path: '/Users/me/code/existing-project',
              name: 'existing-project',
              level: 'read',
            },
          ],
        },
      },
    }))
    const { container } = render(
      <TooltipProvider>
        <BotSettings botId={BOT_ID} page="projects" />
      </TooltipProvider>,
    )
    await settle()

    const askRow = queryInProtected('.kbs-ask-row')[0]
    expect(askRow).toBeDefined()
    const askSmall = askRow?.querySelector<HTMLElement>('.ui-sg-label small')
    expect(askSmall).not.toBeNull()
    expect(askSmall?.textContent).toContain(longPath)
    const askStyle = getComputedStyle(askSmall!)
    expect(askStyle.whiteSpace).not.toBe('nowrap')
    expect(askStyle.textOverflow).not.toBe('ellipsis')

    // Existing grant row outside PendingGrantAskRow does not get .kbs-ask-row.
    expect(container.querySelector('.kbs-ask-row')).toBeNull()
    expect(container.querySelector('.kbg-row .ui-sg-label small')).not.toBeNull()
  })

  it.each(['session', 'task', 'settings'])(
    'distinguishes unchecked folder grants from a verified empty grant list in %s',
    async (place) => {
      await applyLanguage('zh-CN')
      for (const kind of ['register', 'folder', 'verified']) {
        const checked = kind === 'verified'
        seedTargetAsk('read', PROJECT, {
          requestedFolder: true,
          ...(kind === 'folder' ? {} : { registerProjectOnly: true }),
          ...(checked ? { grantsChecked: true } : {}),
        })
        const bot = useBotsStore.getState().byId[BOT_ID]!
        const ask = bot.grantAsks![0]!
        render(
          <TooltipProvider>
            {place === 'session' ? (
              <BotTargetAccessEntry sessionId={SESSION} entryId={ask.entryId} />
            ) : place === 'task' ? (
              <GrantAskRow bot={bot} ask={ask} request={undefined} />
            ) : (
              <BotSettings botId={BOT_ID} page="projects" />
            )}
          </TooltipProvider>,
        )
        await settle()
        const text = protectedText()
        if (kind === 'register') expect(text).not.toContain('· 只读')
        expect(text.includes('添加后会保存为一直有效的「只读」授权')).toBe(checked)
        const warning = queryInProtected('[data-danger="true"]').find((el) =>
          el.textContent?.includes(
            '那台电脑的版本较旧，读不出已有的授权，添加后这个项目可能直接有完全访问',
          ),
        )
        expect(!!warning).toBe(!checked)
        const buttons = queryInProtected<HTMLButtonElement>('button')
        const register = buttons.find((el) => el.textContent?.includes('作为项目添加并授权'))
        if (kind !== 'folder' || place === 'session') {
          expect(register?.disabled).toBe(false)
          if (!checked) {
            expect(register?.getAttribute('data-confirm-key')).toBe('mod-enter')
            expect(fireEvent.keyDown(register!, { key: 'Enter' })).toBe(false)
          }
        }
        if (place === 'session' && !checked) {
          expect(
            queryInProtected('.ui-prc__btn--primary')[0]?.getAttribute('data-confirm-key'),
          ).toBe('mod-enter')
        }
        expect(buttons.find((el) => el.textContent?.includes('拒绝'))?.disabled).toBe(false)
        cleanup()
      }
    },
  )

  it.each([
    ['register', { existingComputerGrantLevel: 'full' }, '完全访问'],
    ['register', { existingFolderGrantLevel: 'full' }, '完全访问'],
    ['register', {}, '档位未知，请到那台电脑上看'],
    ['migrate', { existingFolderGrantLevel: 'full' }, '完全访问'],
    ['migrate', { existingComputerGrantLevel: 'full' }, '完全访问'],
    ['register', { grantsChecked: true }, '只读'],
  ] as const)('shows the recorded project access for %s with %o', async (kind, extra, expected) => {
    await applyLanguage('zh-CN')
    const register = kind === 'register'
    seedTargetAsk(
      'read',
      PROJECT,
      {
        ...extra,
        ...(register ? { requestedFolder: true, registerProjectOnly: true } : {}),
      },
      {
        decision: 'allow_permanent',
        projectMode: 'selected_projects',
        projectPaths: [PROJECT],
        level: 'read',
        ...(register ? { promotedProject: true } : {}),
      },
    )
    const { container } = render(<BotTargetAccessEntry sessionId={SESSION} entryId="ask-read" />)
    await settle()
    expect(container.textContent).toContain(expected)
    if (expected !== '只读') expect(container.textContent).not.toContain('只读')
  })

  it.each(['session', 'task', 'settings'])(
    'describes migration and inherited access together in %s',
    async (place) => {
      await applyLanguage('zh-CN')
      seedTargetAsk('read', PROJECT, {
        grantsChecked: true,
        existingComputerGrantLevel: 'full',
        grantRevision: 1,
      })
      const bot = useBotsStore.getState().byId[BOT_ID]!
      const ask = bot.grantAsks![0]!
      render(
        <TooltipProvider>
          {place === 'session' ? (
            <BotTargetAccessEntry sessionId={SESSION} entryId={ask.entryId} />
          ) : place === 'task' ? (
            <GrantAskRow bot={bot} ask={ask} request={undefined} />
          ) : (
            <BotSettings botId={BOT_ID} page="projects" />
          )}
        </TooltipProvider>,
      )
      await settle()
      const text = protectedText()
      expect(text).toContain('迁移')
      expect(text).toContain('这台电脑已经给了「完全访问」授权，不另存项目授权')
      expect(text).not.toContain('添加为侧边栏项目')
    },
  )

  it.each(['session', 'task', 'settings'])(
    'reports only the displayed project outcome in %s',
    async (place) => {
      const original = window.kettu
      const answers: unknown[] = []
      const request = (method: string, params: unknown) => {
        if (method === 'sessions.answerBotTargetAccess') answers.push(params)
        return Promise.resolve(undefined)
      }
      Object.defineProperty(window, 'kettu', {
        configurable: true,
        value: new Proxy(original, {
          get: (known, key) => (key === 'agents' ? { request } : Reflect.get(known, key)),
        }),
      })
      try {
        const register = { requestedFolder: true, registerProjectOnly: true } as const
        const existing = { existingFolderGrantLevel: 'write' } as const
        const local = { ...existing, requestedFolder: true } as const
        const add = 'Add as project & allow'
        const once = place === 'session' ? 'Just this once' : 'Allow once'
        const cases: [Partial<BotGrantAsk>, RegExp, string, boolean][] = [
          [
            { ...register, ...existing, existingComputerGrantLevel: 'full' },
            /computer.*Full access/i,
            add,
            true,
          ],
          [existing, /folder.*Read-write files/i, 'Migrate to project grant', true],
          [{ ...register, existingComputerGrantLevel: 'read' }, /computer.*Read only/i, add, false],
          [existing, /folder.*Read-write files/i, once, false],
        ]
        if (place === 'session') {
          const note = /existing grant for this path.*Read-write files/i
          cases.push([local, note, add, true], [local, note, 'Add folder to grants', false])
        }
        for (const [card, copy, label, higher] of cases) {
          cleanup()
          seedTargetAsk('read', PROJECT, { ...card, grantsChecked: true, grantRevision: 1 })
          const bot = useBotsStore.getState().byId[BOT_ID]!
          const ask = bot.grantAsks![0]!
          render(
            <TooltipProvider>
              {place === 'session' ? (
                <BotTargetAccessEntry sessionId={SESSION} entryId={ask.entryId} />
              ) : place === 'task' ? (
                <GrantAskRow bot={bot} ask={ask} request={undefined} />
              ) : (
                <BotSettings botId={BOT_ID} page="projects" />
              )}
            </TooltipProvider>,
          )
          await settle()
          const text = protectedText()
          expect(text).toMatch(copy)
          const button = queryInProtected<HTMLButtonElement>('button').find((b) =>
            b.textContent?.includes(label),
          )
          expect(button, text).toBeDefined()
          fireEvent.click(button!)
          await settle()
          expect(answers).toHaveLength(1)
          const [answer] = answers.splice(0)
          expect(answer).toMatchObject({
            decision: label === once ? 'allow_once' : 'allow_permanent',
            grantRevision: 1,
            level: 'read',
          })
          if (higher) expect(answer).toHaveProperty('shown', ['grantOutcome'])
          else expect(answer).not.toHaveProperty('shown')
        }
      } finally {
        Object.defineProperty(window, 'kettu', { value: original, configurable: true })
      }
    },
  )

  it.each(['task', 'settings'])('waits for matching target revisions in %s', async (place) => {
    const show = (grantRevision: number) => {
      seedTargetAsk('read', PROJECT, {
        grantRevision,
        grantsChecked: true,
        registerProjectOnly: true,
        requestedFolder: true,
        existingComputerGrantLevel: 'full',
      })
      return useBotsStore.getState().byId[BOT_ID]!
    }
    const bot = show(1)
    const ask = bot.grantAsks![0]!
    const button = () =>
      queryInProtected<HTMLButtonElement>('button').find((b) =>
        b.textContent?.includes('Add as project & allow'),
      )
    render(
      <TooltipProvider>
        {place === 'task' ? (
          <GrantAskRow bot={bot} ask={ask} request={undefined} />
        ) : (
          <BotSettings botId={BOT_ID} page="projects" />
        )}
      </TooltipProvider>,
    )
    await settle()
    const previous = button()
    expect(previous).toBeDefined()
    show(2)
    useBotsStore.setState({ byId: { [BOT_ID]: bot } })
    await settle()
    expect(button()).toBeUndefined()
    expect(previous?.isConnected).toBe(false)
  })

  it('resets a lowered selection when the project grant card is replaced', async () => {
    const show = (grantRevision: number) =>
      seedTargetAsk('commands', PROJECT, {
        grantRevision,
        requestedFolder: true,
        grantsChecked: true,
        existingFolderGrantLevel: 'write',
      })
    show(1)
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId="ask-commands" />
      </TooltipProvider>,
    )
    await settle()
    expect(protectedText()).toMatch(/permanent Read-write \+ commands grant/i)
    fireEvent.click(queryInProtected<HTMLButtonElement>('.ks-bot-access__levelbtn')[0]!)
    await settle()
    fireEvent.click(
      queryInProtected<HTMLElement>('[role="menuitem"], button').find(
        (el) => el.textContent?.trim() === 'Read only',
      )!,
    )
    await settle()
    expect(protectedText()).toMatch(
      /existing grant for this path.*permanent Read-write files grant/i,
    )
    const old = queryInProtected<HTMLButtonElement>('button').find((b) =>
      b.textContent?.includes('Add as project & allow'),
    )!
    show(2)
    await settle()
    expect(old.isConnected).toBe(false)
    expect(protectedText()).toMatch(/permanent Read-write \+ commands grant/i)
  })

  it('explains full access only for the project option on a read-only folder card', async () => {
    seedTargetAsk('read', PROJECT, {
      requestedFolder: true,
      grantsChecked: true,
      existingComputerGrantLevel: 'full',
    })
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId="ask-read" />
      </TooltipProvider>,
    )
    await settle()
    const text = protectedText()
    for (const label of ['Just this once', 'Add folder to grants', 'Add as project & allow']) {
      expect(text).toContain(label)
    }
    const note = queryInProtected('[data-danger="true"]')[0]
    expect(note?.textContent).toMatch(/Add as project.*Full access.*no separate project grant/i)
  })

  it('shows matching effective level, danger state, and permanent/inherited notes across all 3 places for register-project', async () => {
    const seedRegisterCase = (opts: {
      level: BotGrantLevel
      existingFolderGrantLevel?: BotGrantLevel
      existingComputerGrantLevel?: BotGrantLevel
    }) => {
      const path = '/Users/me/code/reg-target'
      const ask: BotGrantAsk = {
        sessionId: SESSION,
        entryId: 'ask-reg',
        projectName: 'reg-target',
        hostId: null,
        hostName: 'This Mac',
        level: opts.level,
        expiresAt: Date.now() + 300_000,
        registerProjectOnly: true,
        grantsChecked: true,
        ...(opts.existingFolderGrantLevel
          ? { existingFolderGrantLevel: opts.existingFolderGrantLevel }
          : {}),
        ...(opts.existingComputerGrantLevel
          ? { existingComputerGrantLevel: opts.existingComputerGrantLevel }
          : {}),
      }
      useBotsStore.setState((s) => ({
        byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, grantAsks: [ask] } },
      }))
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
              order: [ask.entryId],
              byId: {
                [ask.entryId]: {
                  kind: 'bot_target_access',
                  id: ask.entryId,
                  botId: BOT_ID,
                  botName: 'Release Bot',
                  botHandle: 'release-bot',
                  hostId: null,
                  hostName: 'This Mac',
                  platform: 'darwin',
                  online: true,
                  alreadyAuthorizedHost: false,
                  requestedProjectPath: path,
                  requestedProjectName: 'reg-target',
                  requestedFolder: true,
                  registerProjectOnly: true,
                  grantsChecked: true,
                  ...(opts.existingFolderGrantLevel
                    ? { existingFolderGrantLevel: opts.existingFolderGrantLevel }
                    : {}),
                  ...(opts.existingComputerGrantLevel
                    ? { existingComputerGrantLevel: opts.existingComputerGrantLevel }
                    : {}),
                  availableProjects: [],
                  existingProjects: [],
                  reason: 'Register folder as project',
                  level: opts.level,
                  expiresAt: ask.expiresAt,
                  outcome: null,
                  after: null,
                },
              },
              session: {
                id: SESSION,
                agentId: 'codex',
                projectPath: path,
                status: 'awaiting_permission',
                origin: 'user',
                parentId: null,
                title: 'Chat',
                commands: [],
                config: [],
                queue: [],
                turnStartedAt: 1,
              },
            },
          },
        } as never,
      })
      return { bot: useBotsStore.getState().byId[BOT_ID]!, ask }
    }

    const cases = [
      {
        name: 'no old grant (read)',
        opts: { level: 'read' as const },
        expectedLevel: 'Read only',
        expectDanger: false,
        expectNote: /permanent Read only grant/i,
      },
      {
        name: 'existing full folder grant + read ask',
        opts: { level: 'read' as const, existingFolderGrantLevel: 'full' as const },
        expectedLevel: 'Full access',
        expectDanger: true,
        expectNote: /permanent Full access grant/i,
      },
      {
        name: 'existing full computer grant + read ask',
        opts: { level: 'read' as const, existingComputerGrantLevel: 'full' as const },
        expectedLevel: 'Full access',
        expectDanger: true,
        expectNote: /already has a Full access grant.*no separate project grant/i,
      },
    ]

    for (const c of cases) {
      const { bot, ask } = seedRegisterCase(c.opts)

      // 1) BotSettings
      render(
        <TooltipProvider>
          <BotSettings botId={BOT_ID} page="projects" />
        </TooltipProvider>,
      )
      await settle()
      expect(queryInProtected('.kbs-ask-level')[0]?.textContent, `${c.name} settings badge`).toBe(
        c.expectedLevel,
      )
      expect(protectedText(), `${c.name} settings note`).toMatch(c.expectNote)
      expect(
        queryInProtected('.kbs-ask-level--danger').length > 0,
        `${c.name} settings danger`,
      ).toBe(c.expectDanger)
      cleanup()

      // 2) GrantAskRow (bot-task-rows)
      render(
        <TooltipProvider>
          <GrantAskRow bot={bot} ask={ask} request={undefined} />
        </TooltipProvider>,
      )
      await settle()
      expect(protectedText(), `${c.name} task row level`).toContain(c.expectedLevel)
      expect(protectedText(), `${c.name} task row note`).toMatch(c.expectNote)
      expect(queryInProtected('[data-danger]').length > 0, `${c.name} task row danger`).toBe(
        c.expectDanger,
      )
      cleanup()

      // 3) BotTargetAccessEntry (session card)
      render(
        <TooltipProvider>
          <BotTargetAccessEntry sessionId={SESSION} entryId={ask.entryId} />
        </TooltipProvider>,
      )
      await settle()
      expect(protectedText(), `${c.name} session card level`).toContain(c.expectedLevel)
      expect(protectedText(), `${c.name} session card note`).toMatch(c.expectNote)
      const sessionDanger = queryInProtected('[data-danger="true"]')
      expect(sessionDanger.length > 0, `${c.name} session card danger`).toBe(c.expectDanger)
      if (c.expectDanger) {
        expect(sessionDanger.every((el) => el.textContent?.includes('Full access'))).toBe(true)
      }
      cleanup()
    }

    // 4) Downshift in session card: computer has write, card asks full; lowering to Read only switches to inherited write.
    const { ask: downAsk } = seedRegisterCase({
      level: 'full',
      existingComputerGrantLevel: 'write',
    })
    render(
      <TooltipProvider>
        <BotTargetAccessEntry sessionId={SESSION} entryId={downAsk.entryId} />
      </TooltipProvider>,
    )
    await settle()
    expect(protectedText()).toMatch(/permanent Full access grant/i)
    expect(queryInProtected('[data-danger="true"]').length).toBeGreaterThan(0)
    const trigger = queryInProtected<HTMLButtonElement>('.ks-bot-access__levelbtn')[0]!
    fireEvent.click(trigger)
    await settle()
    const readOption = queryInProtected<HTMLElement>('[role="menuitem"], button').find(
      (el) => el.textContent?.trim() === 'Read only',
    )
    expect(readOption).toBeDefined()
    fireEvent.click(readOption!)
    await settle()
    expect(protectedText()).toMatch(
      /already has a Read-write files grant.*no separate project grant/i,
    )
    expect(queryInProtected('[data-danger="true"]')).toHaveLength(0)
  })

  it('highlights Full access (not the lower requested level) and notes permanence for folder migrations across all 3 places', async () => {
    for (const reqLevel of ['write', 'commands'] as const) {
      cleanup()
      const path = `/Users/me/code/migrate-${reqLevel}`
      const ask: BotGrantAsk = {
        sessionId: SESSION,
        entryId: `ask-mig-${reqLevel}`,
        projectName: `migrate-${reqLevel}`,
        hostId: null,
        hostName: 'This Mac',
        level: reqLevel,
        existingFolderGrantLevel: 'full',
        expiresAt: Date.now() + 300_000,
      }
      useBotsStore.setState((s) => ({
        byId: { [BOT_ID]: { ...s.byId[BOT_ID]!, grantAsks: [ask] } },
      }))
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
              order: [ask.entryId],
              byId: {
                [ask.entryId]: {
                  kind: 'bot_target_access',
                  id: ask.entryId,
                  botId: BOT_ID,
                  botName: 'Release Bot',
                  botHandle: 'release-bot',
                  hostId: null,
                  hostName: 'This Mac',
                  platform: 'darwin',
                  online: true,
                  alreadyAuthorizedHost: true,
                  requestedProjectPath: path,
                  requestedProjectName: `migrate-${reqLevel}`,
                  existingFolderGrantLevel: 'full',
                  availableProjects: [{ path, name: `migrate-${reqLevel}` }],
                  existingProjects: [],
                  reason: 'Migrate folder to project',
                  level: reqLevel,
                  expiresAt: ask.expiresAt,
                  outcome: null,
                  after: null,
                },
              },
              session: {
                id: SESSION,
                agentId: 'codex',
                projectPath: path,
                status: 'awaiting_permission',
                origin: 'user',
                parentId: null,
                title: 'Chat',
                commands: [],
                config: [],
                queue: [],
                turnStartedAt: 1,
              },
            },
          },
        } as never,
      })
      const bot = useBotsStore.getState().byId[BOT_ID]!

      // 1) Session card: red danger element MUST say "Full access" (never the lower requested level!) and note permanent grant.
      render(
        <TooltipProvider>
          <BotTargetAccessEntry sessionId={SESSION} entryId={ask.entryId} />
        </TooltipProvider>,
      )
      await settle()
      const dangerEls = queryInProtected('[data-danger="true"]')
      expect(dangerEls.length, `session ${reqLevel} danger count`).toBeGreaterThan(0)
      for (const el of dangerEls) {
        expect(el.textContent?.trim(), `session ${reqLevel} danger text`).toBe('Full access')
      }
      expect(protectedText(), `session ${reqLevel} permanent`).toMatch(/permanent/i)
      cleanup()

      // 2) BotSettings
      render(
        <TooltipProvider>
          <BotSettings botId={BOT_ID} page="projects" />
        </TooltipProvider>,
      )
      await settle()
      expect(protectedText(), `settings ${reqLevel} permanent`).toMatch(/permanent/i)
      cleanup()

      // 3) GrantAskRow
      render(
        <TooltipProvider>
          <GrantAskRow bot={bot} ask={ask} request={undefined} />
        </TooltipProvider>,
      )
      await settle()
      expect(protectedText(), `task row ${reqLevel} permanent`).toMatch(/permanent/i)
    }
  })
})

it('keeps the end of a read target visible when only the approval title names it', async () => {
  const item = entryToInboxItem(
    {
      kind: 'tool',
      id: 'read',
      toolKind: 'read',
      title: 'Read ' + 'nested-folder/'.repeat(14) + 'final-file.txt',
      status: 'pending',
      content: [],
      locations: [],
      permissionResult: null,
      permission: {
        requestId: 'read-file',
        options: [{ id: 'once', name: 'Allow', kind: 'allow_once' }],
      },
    },
    useSessionsStore.getState().byId[SESSION]!,
    1,
  )!
  render(
    <TooltipProvider>
      <EntryRequestBody
        item={item}
        inPopover
        ts={i18n.getFixedT('en', 'session')}
        onAnswered={vi.fn()}
        onEnlargeDecision={vi.fn()}
        onClose={vi.fn()}
      />
    </TooltipProvider>,
  )
  await settle()
  const label = queryInProtected<HTMLElement>('.k-ib-ask__label')[0]!
  expect(label.textContent).toContain('final-file.txt')
  const sheet = document.createElement('style')
  sheet.textContent = requestStyles
  const root = label.getRootNode()
  const styles = root instanceof ShadowRoot ? root : document.head
  styles.append(sheet)
  try {
    expect(getComputedStyle(label).overflow).not.toBe('hidden')
  } finally {
    sheet.remove()
  }
})

it('adds a folder without submitting the surrounding Bot form', async () => {
  const checkFolder = vi.spyOn(useBotsStore.getState(), 'checkFolder').mockResolvedValue({
    ok: true,
    path: '/docs',
    name: 'docs',
  })
  const add = vi.fn()
  const submit = vi.fn()
  try {
    const ui = render(
      <TooltipProvider>
        <form onSubmit={submit}>
          <AddGrantRow
            label="Grant"
            home="peer"
            grants={[]}
            targets={[]}
            servers={[]}
            onAdd={add}
          />
        </form>
      </TooltipProvider>,
    )
    fireEvent.click(ui.getByText('Grant'))
    await settle()
    fireEvent.click(await ui.findByText(/Choose a folder that/))
    await settle()
    const button = await ui.findByRole('button', { name: 'Add folder' })
    expect(ui.container.querySelector('form form')).toBeNull()
    expect(button.getAttribute('type')).toBe('button')
    const input = ui.container.querySelector('.kbg-folder input')!
    fireEvent.change(input, { target: { value: ' /docs ' } })
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
    await settle()
    expect(checkFolder).toHaveBeenCalledWith(null, '/docs', 'peer')
    expect(add).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
  } finally {
    checkFolder.mockRestore()
  }
})
