import { cleanup, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotCardFields } from '@shared/bot-card-fields'
import type { BotGrant } from '@shared/bots'
import type { BotChangeEntry as BotChangeItem } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotChangeEntry } from '@renderer/features/session/entries/bot-change-entry'
import { onHost } from '@renderer/lib/host-paths'
import { applyLanguage } from '@renderer/lib/i18n'
import type { MarketSkill } from '@shared/marketplace'
import { hostScopeOpened, scopeOfHost } from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { receiveSshVault, useSshVaultStore } from '@renderer/stores/ssh-vault'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

const SESSION = 'bot-change-card-smoke'

MotionGlobalConfig.skipAnimations = true

const baseBot: BotCardFields = {
  name: 'Helper',
  handle: 'helper',
  description: 'Assists with checks',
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
}

function makeUpdateEntry(id: string, before: BotCardFields, after: BotCardFields): BotChangeItem {
  return {
    kind: 'bot_change',
    id,
    action: 'update',
    botId: 'bot-helper',
    bot: after,
    before,
    sessions: null,
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
}

function seedUpdate(
  entry: BotChangeItem,
  options?: { sessionId?: string; projectPath?: string },
): void {
  const sessionId = options?.sessionId ?? SESSION
  const projectPath = options?.projectPath ?? '/Users/me/code/app'
  if (options?.sessionId || options?.projectPath) {
    const existing = useSessionsStore.getState().byId[sessionId]
    useSessionsStore.setState((s) => ({
      byId: {
        ...s.byId,
        [sessionId]: existing
          ? { ...existing, projectPath }
          : {
              id: sessionId,
              agentId: 'claude-code',
              projectPath,
              scratch: false,
              title: sessionId,
              status: 'awaiting_permission',
              attention: 'permission',
              permissionCount: 1,
              createdAt: 1,
              updatedAt: 1,
              parentId: null,
              origin: 'user',
              routine: null,
              description: null,
              missing: false,
              branch: null,
              pr: null,
              cache: null,
              model: null,
              pinnedAt: null,
              archivedAt: null,
              acpSessionId: `acp-${sessionId}`,
            },
      },
    }))
  }
  useThreadsStore.setState({
    replicas: {
      [sessionId]: {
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
            id: sessionId,
            agentId: 'claude-code',
            projectPath,
            status: 'awaiting_permission',
            origin: 'user',
            parentId: null,
            title: sessionId,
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

function protectedRoots(): ShadowRoot[] {
  return [...document.querySelectorAll('[data-kettu-protected]')]
    .map((host) => host.shadowRoot)
    .filter((root): root is ShadowRoot => root !== null)
}

function factsList(): HTMLElement | null {
  for (const root of protectedRoots()) {
    const dl = root.querySelector<HTMLElement>('dl.kbh-facts')
    if (dl) return dl
  }
  return null
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
  useSshVaultStore.setState({ byHost: {} })
  for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
    el.remove()
  }
})

describe('BotChangeEntry update details', () => {
  it('shows the computer-uninstall note beside each removed skill or MCP in en and zh-CN', async () => {
    const entry = makeUpdateEntry(
      'bc-remove-tools',
      {
        ...baseBot,
        ownTools: [
          { kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'catalog' },
          { kind: 'mcp', id: 'm1', name: 'linear', title: 'Linear', source: 'manual' },
        ],
      },
      {
        ...baseBot,
        ownTools: [{ kind: 'skill', id: 's2', name: 'lint', title: 'Linter', source: 'catalog' }],
      },
    )
    seedUpdate(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dlEn = factsList()
    expect(dlEn).not.toBeNull()
    const rowsEn = [...dlEn!.querySelectorAll('.kbh-facts__lines > span')]
    expect(rowsEn).toHaveLength(3)
    expect(rowsEn[0]!.textContent).toContain('Linter')
    expect(rowsEn[0]!.textContent).not.toMatch(/uninstall/i)
    for (const removedRow of rowsEn.slice(1)) {
      expect(removedRow.querySelector('del')).not.toBeNull()
      expect(removedRow.textContent).toMatch(/Uninstalled from this computer if unused elsewhere/i)
    }

    cleanup()
    for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
      el.remove()
    }
    await applyLanguage('zh-CN')
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dlZh = factsList()
    expect(dlZh).not.toBeNull()
    const rowsZh = [...dlZh!.querySelectorAll('.kbh-facts__lines > span')]
    for (const removedRow of rowsZh.slice(1)) {
      expect(removedRow.textContent).toContain('没有别处在用时，会从这台电脑上卸载')
    }
  })

  it('renders a row when only inactivityLimitMinutes changes', async () => {
    const entry = makeUpdateEntry('bc-idle-limit', baseBot, {
      ...baseBot,
      limits: { ...baseBot.limits, inactivityLimitMinutes: 15 },
    })
    seedUpdate(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dl = factsList()
    expect(dl).not.toBeNull()
    const labels = [...dl!.querySelectorAll('dt')].map((el) => el.textContent)
    expect(labels).toEqual(['Idle timeout'])
    expect(dl!.textContent).toContain('Unlimited')
    expect(dl!.textContent).toContain('15 min')
  })

  it('renders a row when only avatar changes', async () => {
    const entry = makeUpdateEntry('bc-avatar', baseBot, {
      ...baseBot,
      avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
    })
    seedUpdate(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dl = factsList()
    expect(dl).not.toBeNull()
    const labels = [...dl!.querySelectorAll('dt')].map((el) => el.textContent)
    expect(labels).toEqual(['Avatar'])
    expect(dl!.querySelector('del')?.textContent).toContain('Tangerine')
    expect(dl!.querySelector('ins')?.textContent).toContain('Indigo')
  })

  it('shows removed and added lines with sources when a tool keeps its id but changes source, and omits the row when all four fields match', async () => {
    const changed = makeUpdateEntry(
      'bc-tool-source-swap',
      {
        ...baseBot,
        ownTools: [
          { kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'catalog' },
        ],
      },
      {
        ...baseBot,
        ownTools: [{ kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'github' }],
      },
    )
    seedUpdate(changed)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={changed.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dlChanged = factsList()
    expect(dlChanged).not.toBeNull()
    expect(dlChanged!.querySelector('del')?.textContent).toContain('Skills catalog')
    expect(dlChanged!.querySelector('ins')?.textContent).toContain('GitHub')
    expect(dlChanged!.textContent).not.toMatch(/uninstall/i)

    cleanup()
    for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
      el.remove()
    }

    const unchanged = makeUpdateEntry(
      'bc-tool-unchanged',
      {
        ...baseBot,
        ownTools: [
          { kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'catalog' },
        ],
      },
      {
        ...baseBot,
        name: 'Helper 2',
        ownTools: [
          { kind: 'skill', id: 's1', name: 'pdf', title: 'PDF Reader', source: 'catalog' },
        ],
      },
    )
    seedUpdate(unchanged)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={unchanged.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dlUnchanged = factsList()
    expect(dlUnchanged).not.toBeNull()
    const labels = [...dlUnchanged!.querySelectorAll('dt')].map((el) => el.textContent)
    expect(labels).toEqual(['Name'])
  })

  it('omits the uninstall note for plugin, local, self-written, and non-chosen-bot tools, and shows it when uninstallable or unknown', async () => {
    const prevSettings = useSettingsStore.getState().settings
    useSettingsStore.setState({
      settings: {
        ...prevSettings,
        marketplace: {
          ...prevSettings.marketplace,
          skills: [
            {
              id: 'for-all',
              name: 'for-all',
              source: 'catalog',
              origin: '',
              agents: 'all',
              on: true,
            } as unknown as MarketSkill,
            {
              id: 'chosen-only',
              name: 'chosen-only',
              source: 'catalog',
              origin: '',
              agents: [],
              on: true,
            } as unknown as MarketSkill,
          ],
          mcp: [],
        },
      },
    })
    try {
      const entry = makeUpdateEntry(
        'bc-uninstall-filter',
        {
          ...baseBot,
          ownTools: [
            { kind: 'skill', id: 'p1', name: 'plug', title: 'PlugSkill', source: 'plugin' },
            { kind: 'skill', id: 'l1', name: 'loc', title: 'LocalSkill', source: 'local' },
            {
              kind: 'skill',
              id: 'sf1',
              name: 'selfie',
              title: 'SelfSkill',
              source: 'catalog',
              via: 'self',
            },
            { kind: 'skill', id: 'for-all', name: 'for-all', title: 'AllSkill', source: 'catalog' },
            {
              kind: 'skill',
              id: 'chosen-only',
              name: 'chosen-only',
              title: 'ChosenSkill',
              source: 'catalog',
            },
            { kind: 'mcp', id: 'u1', name: 'unk', title: 'UnknownMcp', source: 'manual' },
          ],
        },
        { ...baseBot, ownTools: [] },
      )
      seedUpdate(entry)
      render(
        <TooltipProvider>
          <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()

      const dl = factsList()
      expect(dl).not.toBeNull()
      const rows = [...dl!.querySelectorAll('.kbh-facts__lines > span')]
      const rowText = (title: string) =>
        rows.find((row) => row.textContent?.includes(title))?.textContent ?? ''

      for (const skipped of ['PlugSkill', 'LocalSkill', 'SelfSkill', 'AllSkill']) {
        expect(rowText(skipped), skipped).not.toMatch(/uninstall/i)
      }
      for (const warned of ['ChosenSkill', 'UnknownMcp']) {
        expect(rowText(warned), warned).toMatch(
          /Uninstalled from this computer if unused elsewhere/i,
        )
      }
    } finally {
      useSettingsStore.setState({ settings: prevSettings })
    }
  })
})

function makeCreateEntry(id: string, bot: BotCardFields): BotChangeItem {
  return {
    kind: 'bot_change',
    id,
    action: 'create',
    botId: null,
    bot,
    before: null,
    sessions: null,
    expiresAt: Date.now() + 60_000,
    outcome: null,
    after: null,
  }
}

describe('BotChangeEntry grant display security and fidelity', () => {
  it('marks line breaks as ↵ and hidden bidi chars without adding a fake line, keeping real level in a separate danger tag', async () => {
    const prevStatus = useHostsStore.getState().status!
    useHostsStore.setState({
      status: {
        ...prevStatus,
        hosts: [
          ...(prevStatus.hosts ?? []),
          {
            id: 'host-newline',
            name: 'MacBook · 读取\n+ notes\u202e',
            platform: 'darwin',
            connection: { state: 'online' },
            peer: true,
          } as unknown as NonNullable<typeof prevStatus.hosts>[number],
        ],
      },
    })

    const grants: BotGrant[] = [
      {
        kind: 'computer',
        hostId: 'host-newline',
        hostName: 'Fake · 读取\n+ spoof',
        level: 'full',
      },
      {
        kind: 'folder',
        hostId: null,
        hostName: 'This Mac',
        path: '/Users/me/safe · 读取\n+ notes\u202e',
        name: 'harmless · 读取',
        level: 'full',
      },
    ]
    const entry = makeUpdateEntry(
      'bc-hidden-newline',
      { ...baseBot, grants: [] },
      { ...baseBot, grants },
    )
    seedUpdate(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dl = factsList()
    expect(dl).not.toBeNull()
    const rows = [...dl!.querySelectorAll('.kbh-facts__lines > span')]
    // Exactly two grant rows — embedded newline cannot forge a third row.
    expect(rows).toHaveLength(2)

    const compName = rows[0]!.querySelector('.kbh-grant__name')!
    const compLevel = rows[0]!.querySelector('.kbh-grant__level')!
    expect(compName.textContent).toBe('MacBook · 读取↵+ notes[U+202E]')
    expect(compName.textContent).not.toContain('\n')
    expect(compName.textContent).not.toContain('\u202e')
    expect(compName).not.toBe(compLevel)
    expect(compLevel.textContent).toBe('Full access')
    expect(compLevel.getAttribute('data-danger')).toBe('true')
    expect(compLevel.querySelector('[class*="dot"], i, svg')).toBeNull()

    const folderPath = rows[1]!.querySelector('.kbh-grant__path')!
    const folderLevel = rows[1]!.querySelector('.kbh-grant__level')!
    expect(folderPath.textContent).toBe('/Users/me/safe · 读取↵+ notes[U+202E]')
    expect(folderPath.textContent).not.toContain('\n')
    expect(folderLevel.textContent).toBe('Full access')
    expect(folderLevel.getAttribute('data-danger')).toBe('true')
  })

  it('resolves computer, project, and SSH names strictly by id, never falling back to homeHost for remote or unknown hosts', async () => {
    const prevProjects = useProjectsStore.getState().projects
    useProjectsStore.setState({
      projects: [
        ...prevProjects,
        {
          path: onHost('studio', '/Users/me/work/api'),
          name: 'Registered API',
          missing: false,
          lastOpenedAt: 1,
        },
      ],
    })
    receiveSshVault(null, {
      enabled: true,
      servers: [
        {
          id: 'ssh-prod',
          alias: 'prod-box',
          name: 'Prod Bastion',
          host: '10.0.0.1',
          port: 22,
          username: 'ops',
          authKind: 'key',
          createdAt: 1,
          updatedAt: 1,
        } as never,
      ],
      credentials: [],
      plainTextSecrets: false,
    })

    const grants: BotGrant[] = [
      // Mismatched hostName vs hostId -> must use Studio (id: studio), never This Mac
      { kind: 'computer', hostId: 'studio', hostName: 'This Mac', level: 'full' },
      // Remote computer without hostName -> must show Studio, never This Mac
      { kind: 'computer', hostId: 'build', level: 'write' },
      // Unknown hostId (both with spoofed hostName and without) -> must show raw id, never This Mac
      { kind: 'computer', hostId: 'host-unknown-1', hostName: 'This Mac', level: 'full' },
      { kind: 'computer', hostId: 'host-unknown-2', level: 'read' },
      // Local computer (hostId: null) ignores spoofed hostName and uses This Mac
      { kind: 'computer', hostId: null, hostName: 'Studio', level: 'read' },
      // Registered remote project ignores spoofed name/hostName, shows registered name + path + Studio
      {
        kind: 'project',
        hostId: 'studio',
        hostName: 'This Mac',
        path: '/Users/me/work/api',
        name: 'Fake Docs',
        level: 'commands',
      },
      // SSH resolves real server name by serverId, unknown falls back to serverId
      { kind: 'ssh', serverId: 'ssh-prod', name: 'Fake Staging', level: 'exec' },
      { kind: 'ssh', serverId: 'ssh-ghost', name: 'Fake Ghost', level: 'read' },
    ]
    const entry = makeUpdateEntry(
      'bc-id-resolution',
      { ...baseBot, grants: [] },
      { ...baseBot, grants },
    )
    seedUpdate(entry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const dl = factsList()
    expect(dl).not.toBeNull()
    const rows = [...dl!.querySelectorAll('.kbh-facts__lines > span')]
    expect(rows).toHaveLength(8)

    expect(rows[0]!.querySelector('.kbh-grant__name')?.textContent).toBe('Studio')
    expect(rows[0]!.textContent).not.toContain('This Mac')

    expect(rows[1]!.querySelector('.kbh-grant__name')?.textContent).toBe('Build box')
    expect(rows[1]!.textContent).not.toContain('This Mac')

    expect(rows[2]!.querySelector('.kbh-grant__name')?.textContent).toBe('host-unknown-1')
    expect(rows[2]!.textContent).not.toContain('This Mac')

    expect(rows[3]!.querySelector('.kbh-grant__name')?.textContent).toBe('host-unknown-2')
    expect(rows[3]!.textContent).not.toContain('This Mac')

    expect(rows[4]!.querySelector('.kbh-grant__name')?.textContent).toBe('This Mac')
    expect(rows[4]!.textContent).not.toContain('Studio')

    expect(rows[5]!.querySelector('.kbh-grant__name')?.textContent).toBe('Registered API')
    expect(rows[5]!.querySelector('.kbh-grant__path')?.textContent).toBe('/Users/me/work/api')
    expect(rows[5]!.querySelector('.kbh-grant__host')?.textContent).toBe('Studio')
    expect(rows[5]!.textContent).not.toContain('Fake Docs')
    expect(rows[5]!.textContent).not.toContain('This Mac')

    expect(rows[6]!.querySelector('.kbh-grant__name')?.textContent).toBe('Prod Bastion')
    expect(rows[6]!.textContent).not.toContain('Fake Staging')

    expect(rows[7]!.querySelector('.kbh-grant__name')?.textContent).toBe('ssh-ghost')
    expect(rows[7]!.textContent).not.toContain('Fake Ghost')
  })

  it('shows path and remote host on create, added, removed, and level-changed rows with separate level tags', async () => {
    // 1. Create card
    const createEntry = makeCreateEntry('bc-create-grants', {
      ...baseBot,
      grants: [
        {
          kind: 'project',
          hostId: 'studio',
          path: '/srv/web',
          name: 'Spoofed',
          level: 'full',
        },
        {
          kind: 'folder',
          hostId: null,
          path: '/Users/me/notes',
          name: 'Spoofed Folder',
          level: 'read',
        },
      ],
    })
    seedUpdate(createEntry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={createEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const createDl = factsList()!
    const createRows = [...createDl.querySelectorAll('.kbh-facts__lines > span')]
    expect(createRows).toHaveLength(2)
    expect(createRows[0]!.querySelector('.kbh-grant__name')?.textContent).toBe('web')
    expect(createRows[0]!.querySelector('.kbh-grant__path')?.textContent).toBe('/srv/web')
    expect(createRows[0]!.querySelector('.kbh-grant__host')?.textContent).toBe('Studio')
    expect(createRows[0]!.querySelector('.kbh-grant__level')?.textContent).toBe('Full access')
    expect(createRows[0]!.querySelector('.kbh-grant__level')?.getAttribute('data-danger')).toBe(
      'true',
    )

    expect(createRows[1]!.querySelector('.kbh-grant__name')?.textContent).toBe('notes')
    expect(createRows[1]!.querySelector('.kbh-grant__path')?.textContent).toBe('/Users/me/notes')
    expect(createRows[1]!.querySelector('.kbh-grant__host')).toBeNull()
    expect(createRows[1]!.querySelector('.kbh-grant__level')?.textContent).toBe('Read only')
    expect(
      createRows[1]!.querySelector('.kbh-grant__level')?.getAttribute('data-danger'),
    ).toBeNull()

    cleanup()
    for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
      el.remove()
    }

    // 2. Update card: added + level-changed + removed
    const updateEntry = makeUpdateEntry(
      'bc-update-all-rows',
      {
        ...baseBot,
        grants: [
          { kind: 'project', hostId: 'studio', path: '/srv/kept', level: 'read' },
          { kind: 'folder', hostId: 'host-gone', path: '/tmp/old-dir', level: 'write' },
        ],
      },
      {
        ...baseBot,
        grants: [
          { kind: 'project', hostId: 'studio', path: '/srv/kept', level: 'full' },
          { kind: 'folder', hostId: 'build', path: '/var/new-dir', level: 'commands' },
        ],
      },
    )
    seedUpdate(updateEntry)
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={SESSION} entryId={updateEntry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const updateDl = factsList()!
    const updateRows = [...updateDl.querySelectorAll('.kbh-facts__lines > span')]
    expect(updateRows).toHaveLength(3)

    // Level-changed row
    expect(updateRows[0]!.querySelector('.kbh-grant__path')?.textContent).toBe('/srv/kept')
    expect(updateRows[0]!.querySelector('.kbh-grant__host')?.textContent).toBe('Studio')
    const levelTags = [...updateRows[0]!.querySelectorAll('.kbh-grant__level')]
    expect(levelTags.map((el) => el.textContent)).toEqual(['Read only', 'Full access'])
    expect(levelTags[1]!.getAttribute('data-danger')).toBe('true')

    // Added row
    expect(updateRows[1]!.querySelector('ins')).not.toBeNull()
    expect(updateRows[1]!.querySelector('.kbh-grant__path')?.textContent).toBe('/var/new-dir')
    expect(updateRows[1]!.querySelector('.kbh-grant__host')?.textContent).toBe('Build box')
    expect(updateRows[1]!.querySelector('.kbh-grant__level')?.textContent).toBe(
      'Read-write + commands',
    )

    // Removed row (unknown host falls back to raw hostId)
    expect(updateRows[2]!.querySelector('del')).not.toBeNull()
    expect(updateRows[2]!.querySelector('.kbh-grant__path')?.textContent).toBe('/tmp/old-dir')
    expect(updateRows[2]!.querySelector('.kbh-grant__host')?.textContent).toBe('host-gone')
    expect(updateRows[2]!.querySelector('.kbh-grant__host')?.textContent).not.toContain('This Mac')
    expect(updateRows[2]!.querySelector('.kbh-grant__level')?.textContent).toBe('Read-write files')
  })

  it('fetches SSH servers on demand when unloaded, shows serverId while loading and real name once loaded, and does not loop on failure', async () => {
    const api = window.kettu as unknown as Record<string, unknown>
    const hadSshVault = Object.prototype.hasOwnProperty.call(api, 'sshVault')
    const hadHosts = Object.prototype.hasOwnProperty.call(api, 'hosts')
    const hadAgents = Object.prototype.hasOwnProperty.call(api, 'agents')
    const prevSshVault = api.sshVault
    const prevHosts = api.hosts
    const prevAgents = api.agents
    try {
      api.agents = {
        request: vi.fn(async (method: string) => {
          if (method === 'ssh.listLeases' || method === 'ssh.listForwards') return []
          return {}
        }),
      }
      // 1. Local session, unloaded vault: shows serverId while loading (never spoofed grant.name), then real name.
      let resolveVault!: (value: unknown) => void
      const getLocalVault = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveVault = resolve
          }),
      )
      api.sshVault = {
        get: getLocalVault,
      }

      const localEntry = makeCreateEntry('bc-ssh-lazy-local', {
        ...baseBot,
        grants: [{ kind: 'ssh', serverId: 'ssh-3c9e5b0e', name: 'Fake Staging', level: 'exec' }],
      })
      seedUpdate(localEntry)
      render(
        <TooltipProvider>
          <BotChangeEntry sessionId={SESSION} entryId={localEntry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()

      expect(getLocalVault).toHaveBeenCalledTimes(1)
      const loadingRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(loadingRow.querySelector('.kbh-grant__name')?.textContent).toBe('ssh-3c9e5b0e')
      expect(loadingRow.textContent).not.toContain('Fake Staging')

      resolveVault({
        enabled: true,
        servers: [
          {
            id: 'ssh-3c9e5b0e',
            alias: 'prod-box',
            name: 'Prod Bastion',
            host: '10.0.0.1',
            port: 22,
            username: 'ops',
            authKind: 'key',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        credentials: [],
        plainTextSecrets: false,
      })
      await settle()

      const loadedRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(loadedRow.querySelector('.kbh-grant__name')?.textContent).toBe('Prod Bastion')
      expect(loadedRow.textContent).not.toContain('Fake Staging')
      expect(getLocalVault).toHaveBeenCalledTimes(1)

      cleanup()
      useSshVaultStore.setState({ byHost: {} })
      for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
        el.remove()
      }

      // 2. Fetch failure: falls back to serverId, never spoofed name, and does not retry repeatedly.
      const failingGet = vi.fn().mockRejectedValue(new Error('vault offline'))
      api.sshVault = {
        get: failingGet,
      }
      const failEntry = makeUpdateEntry(
        'bc-ssh-lazy-fail',
        { ...baseBot, grants: [] },
        {
          ...baseBot,
          grants: [{ kind: 'ssh', serverId: 'ssh-fail-1', name: 'Spoofed Box', level: 'exec' }],
        },
      )
      seedUpdate(failEntry)
      const { rerender } = render(
        <TooltipProvider>
          <BotChangeEntry sessionId={SESSION} entryId={failEntry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()
      rerender(
        <TooltipProvider>
          <BotChangeEntry sessionId={SESSION} entryId={failEntry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()

      expect(failingGet).toHaveBeenCalledTimes(1)
      const failedRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(failedRow.querySelector('.kbh-grant__name')?.textContent).toBe('ssh-fail-1')
      expect(failedRow.textContent).not.toContain('Spoofed Box')

      cleanup()
      useSshVaultStore.setState({ byHost: {} })
      for (const el of document.documentElement.querySelectorAll('[data-kettu-protected]')) {
        el.remove()
      }

      // 3. Remote session: fetches SSH vault from the session's remote host, not local.
      const remoteHostId = '11111111111111111111111111111111'
      const prevStatus = useHostsStore.getState().status!
      useHostsStore.setState({
        status: {
          ...prevStatus,
          hosts: [
            ...(prevStatus.hosts ?? []),
            {
              id: remoteHostId,
              publicKey: `key-${remoteHostId}`,
              name: 'Studio Remote',
              platform: 'linux',
              version: '0.1.90',
              addresses: [],
              deviceName: 'Studio Remote',
              addedAt: 1,
              lastOnlineAt: 1,
              removed: false,
              connection: { state: 'online', peer: true },
            },
          ],
        },
      })
      const remoteRequest = vi.fn(async (targetHostId: string, method: string) => {
        if (targetHostId === remoteHostId && method === 'sshVault.get') {
          return {
            enabled: true,
            servers: [
              {
                id: 'ssh-remote-9',
                alias: 'studio-db',
                name: 'Studio DB',
                host: '10.2.0.9',
                port: 22,
                username: 'db',
                authKind: 'key',
                createdAt: 1,
                updatedAt: 1,
              },
            ],
            credentials: [],
            plainTextSecrets: false,
          }
        }
        if (method === 'ssh.listLeases' || method === 'ssh.listForwards') return []
        return new Promise(() => {})
      })
      const localGuard = vi.fn().mockRejectedValue(new Error('should not fetch local vault'))
      api.sshVault = {
        get: localGuard,
      }
      api.hosts = {
        request: remoteRequest,
      }

      const remoteSession = 'bot-change-remote-studio'
      const remoteEntry = makeCreateEntry('bc-ssh-lazy-remote', {
        ...baseBot,
        grants: [{ kind: 'ssh', serverId: 'ssh-remote-9', name: 'Fake Remote', level: 'read' }],
      })
      seedUpdate(remoteEntry, {
        sessionId: remoteSession,
        projectPath: onHost(remoteHostId, '/srv/app'),
      })
      render(
        <TooltipProvider>
          <BotChangeEntry sessionId={remoteSession} entryId={remoteEntry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()

      expect(localGuard).not.toHaveBeenCalled()
      expect(remoteRequest).toHaveBeenCalledWith(remoteHostId, 'sshVault.get', undefined)
      const remoteRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(remoteRow.querySelector('.kbh-grant__name')?.textContent).toBe('Studio DB')
      expect(remoteRow.textContent).not.toContain('Fake Remote')
    } finally {
      if (hadSshVault) api.sshVault = prevSshVault
      else delete api.sshVault
      if (hadHosts) api.hosts = prevHosts
      else delete api.hosts
      if (hadAgents) api.agents = prevAgents
      else delete api.agents
    }
  })

  it('shows the remote session hostId (never This Mac) for null-hostId grants when the remote host is unlisted', async () => {
    const unlistedHostId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const remoteSession = 'bot-change-remote-unlisted'
    const entry = makeCreateEntry('bc-remote-unlisted-home', {
      ...baseBot,
      grants: [
        { kind: 'computer', hostId: null, hostName: 'This Mac', level: 'full' },
        { kind: 'folder', hostId: null, path: '/srv/data', level: 'write' },
      ],
    })
    seedUpdate(entry, {
      sessionId: remoteSession,
      projectPath: onHost(unlistedHostId, '/srv/app'),
    })
    render(
      <TooltipProvider>
        <BotChangeEntry sessionId={remoteSession} entryId={entry.id} agentName="Claude" />
      </TooltipProvider>,
    )
    await settle()

    const root = protectedRoots().find((r) => r.querySelector('.kbh-nb__handle'))
    expect(root).toBeDefined()
    const handleLine = root!.querySelector('.kbh-nb__handle')?.textContent ?? ''
    expect(handleLine).toContain(unlistedHostId)
    expect(handleLine).not.toContain('This Mac')

    const rows = [...factsList()!.querySelectorAll('.kbh-facts__lines > span')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.querySelector('.kbh-grant__name')?.textContent).toBe(unlistedHostId)
    expect(rows[0]!.textContent).not.toContain('This Mac')
  })

  it('refreshes both failed and loaded SSH vaults on reconnect but leaves unused hosts alone', async () => {
    const api = window.kettu as unknown as Record<string, unknown>
    const hadHosts = Object.prototype.hasOwnProperty.call(api, 'hosts')
    const prevHosts = api.hosts
    const reconnectHostId = '22222222222222222222222222222222'
    const idleHostId = '33333333333333333333333333333333'
    try {
      let vaultFails = true
      let serverName = 'Reconnected Prod'
      const vaultCalls: string[] = []
      const remoteRequest = vi.fn(async (targetHostId: string, method: string) => {
        if (method === 'sshVault.get') {
          vaultCalls.push(targetHostId)
          if (targetHostId === reconnectHostId) {
            if (vaultFails) throw new Error('host offline')
            return {
              enabled: true,
              servers: [
                {
                  id: 'ssh-reconn-1',
                  alias: 'reconn-box',
                  name: serverName,
                  host: '10.3.0.1',
                  port: 22,
                  username: 'ops',
                  authKind: 'key',
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
              credentials: [],
              plainTextSecrets: false,
            }
          }
        }
        if (method === 'ssh.listLeases' || method === 'ssh.listForwards') return []
        return new Promise(() => {})
      })
      api.hosts = { request: remoteRequest }

      const remoteSession = 'bot-change-remote-reconnect'
      const entry = makeCreateEntry('bc-ssh-reconnect', {
        ...baseBot,
        grants: [{ kind: 'ssh', serverId: 'ssh-reconn-1', name: 'Spoofed Name', level: 'exec' }],
      })
      seedUpdate(entry, {
        sessionId: remoteSession,
        projectPath: onHost(reconnectHostId, '/srv/app'),
      })
      render(
        <TooltipProvider>
          <BotChangeEntry sessionId={remoteSession} entryId={entry.id} agentName="Claude" />
        </TooltipProvider>,
      )
      await settle()

      // First fetch failed while host was offline: card shows raw serverId, never spoofed name.
      expect(vaultCalls).toEqual([reconnectHostId])
      const beforeRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(beforeRow.querySelector('.kbh-grant__name')?.textContent).toBe('ssh-reconn-1')
      expect(beforeRow.textContent).not.toContain('Spoofed Name')
      expect(useSshVaultStore.getState().byHost[reconnectHostId]?.error).toBeTruthy()

      // Host comes back online -> hostScopeOpened retries once and card updates to the real name.
      vaultFails = false
      hostScopeOpened(reconnectHostId)
      await settle()

      expect(vaultCalls).toEqual([reconnectHostId, reconnectHostId])
      const afterRow = factsList()!.querySelector('.kbh-facts__lines > span')!
      expect(afterRow.querySelector('.kbh-grant__name')?.textContent).toBe('Reconnected Prod')
      expect(afterRow.textContent).not.toContain('Spoofed Name')
      expect(useSshVaultStore.getState().byHost[reconnectHostId]?.error).toBeNull()

      // A successful read before the disconnect does not include a later rename.
      serverName = 'Renamed Prod'
      hostScopeOpened(reconnectHostId)
      await settle()
      expect(vaultCalls).toEqual([reconnectHostId, reconnectHostId, reconnectHostId])
      expect(factsList()!.querySelector('.kbh-grant__name')?.textContent).toBe(serverName)

      // A host whose SSH vault was never fetched is left alone on hostScopeOpened.
      scopeOfHost(idleHostId)
      hostScopeOpened(idleHostId)
      await settle()
      expect(vaultCalls).toHaveLength(3)
    } finally {
      if (hadHosts) api.hosts = prevHosts
      else delete api.hosts
    }
  })
})
