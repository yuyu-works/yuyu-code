import { act, cleanup, render, screen, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { HostMethod, HostParams, HostResult } from '@shared/agent-host'
import { DEFAULT_SETTINGS, type SettingsFile } from '@shared/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { IdleArchive, IdleArchiveDescription } from '@renderer/features/settings/idle-archive-row'
import { RowLine, RowText } from '@renderer/features/settings/rows'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE, type HostScope } from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { useIdleArchivePauseStore } from '@renderer/stores/idle-archive-pause'
import { useSettingsStore, type SettingsStore } from '@renderer/stores/settings'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const LOCAL_BACKUPS = [
  '/Users/me/state/agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json',
  '/Users/me/state/threads.db.corrupt-2026-10-20T12-00-00-000Z',
]
const REMOTE_BACKUPS = ['/home/dev/state/bots-requests.json.corrupt-2026-10-20T12-00-00-000Z.json']

let mockHostRequest: (method: string, params: unknown) => Promise<unknown> = () =>
  new Promise(() => {})

beforeEach(async () => {
  mockHostRequest = () => new Promise(() => {})
  const api = window.kettu as unknown as Record<string, unknown>
  api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) =>
      key === 'request'
        ? (method: string, params: unknown) => mockHostRequest(method, params)
        : () => () => {},
  })
  api.settings = new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, key) =>
      key === 'update'
        ? async (patch: { general?: Partial<SettingsFile['general']> }) => {
            const prev = useSettingsStore.getState().settings
            const next: SettingsFile = {
              ...prev,
              general: { ...prev.general, ...patch.general },
            }
            useSettingsStore.setState({ settings: next, loaded: true })
            return next
          }
        : () => () => {},
  })
  seedStores()
  useIdleArchivePauseStore.setState({ byHost: {} })
  await settle()
})

afterEach(() => {
  cleanup()
})

function setArchiveSettings(days: 7 | 14 | 30 | 90 | null, confirmed = days): void {
  const prev = useSettingsStore.getState().settings
  useSettingsStore.setState({
    loaded: true,
    settings: {
      ...prev,
      general: {
        ...prev.general,
        archiveInactiveDays: days,
        archiveInactiveConfirmedDays: confirmed,
      },
    },
  })
}

function makeRemoteScope(
  hostId: string,
  days: 7 | 14 | 30 | 90 | null,
  request: <M extends HostMethod>(method: M, params: HostParams<M>) => Promise<HostResult<M>>,
): HostScope {
  const settings = create<SettingsStore>()(() => ({
    settings: {
      ...DEFAULT_SETTINGS,
      general: {
        ...DEFAULT_SETTINGS.general,
        archiveInactiveDays: days,
        archiveInactiveConfirmedDays: days,
      },
    },
    loaded: true,
    error: null,
    load: async () => {},
    update: async () => {},
  }))
  return {
    ...LOCAL_SCOPE,
    hostId,
    request,
    useSettingsStore: settings,
  }
}

function renderRow(scope: HostScope = LOCAL_SCOPE) {
  return render(
    <TooltipProvider>
      <HostScopeContext.Provider value={scope}>
        <div className="ui-as kettu-settings">
          <RowLine text={<RowText name="Auto-archive" description={<IdleArchiveDescription />} />}>
            <IdleArchive />
          </RowLine>
        </div>
      </HostScopeContext.Provider>
    </TooltipProvider>,
  )
}

function protectedOverlayText(): string {
  const host = document.querySelector('[data-kettu-protected="overlay"]')
  return host?.shadowRoot?.textContent ?? ''
}

describe.each([
  {
    locale: 'en' as const,
    paused: 'Paused while 2 records could not be read.',
    showFiles: 'Show files',
    dialogPaused: '2 records could not be read, so auto-archive is paused',
    dialogShortly: 'will be archived shortly',
    normalDesc: 'Archives sessions, a Bot’s chats other than its main one',
    option7: 'After 7 days',
    selectName: 'Auto-archive inactive sessions',
    remoteHostHint: 'Build Box',
    showInFinder: /Show in/i,
  },
  {
    locale: 'zh-CN' as const,
    paused: '有 2 份记录没读出来，处理好之前不会自动归档。',
    showFiles: '查看文件',
    dialogPaused: '有 2 份记录没读出来，处理好之前不会自动归档。',
    dialogShortly: '稍后会归档',
    normalDesc: '会话、Bot 主对话以外的对话，以及已结束的工作流任务',
    option7: '7 天后',
    selectName: '自动归档不活跃的会话',
    remoteHostHint: 'Build Box',
    showInFinder: /在.*中显示/,
  },
])('idle archive paused UI ($locale)', (copy) => {
  beforeEach(async () => {
    await applyLanguage(copy.locale)
  })

  it('shows paused description, opens file list, avoids promising immediate archive in dialog, and restores when backups are gone', async () => {
    setArchiveSettings(7, 7)
    mockHostRequest = async (method) => {
      if (method === 'sessions.idleArchivePause') return { files: LOCAL_BACKUPS }
      if (method === 'sessions.countInactive') return { count: 0, paused: { files: LOCAL_BACKUPS } }
      return {}
    }

    const { container } = renderRow()
    await settle()

    expect(container.textContent).toContain(copy.paused)
    const showBtn = within(container).getByRole('button', { name: copy.showFiles })
    await act(async () => {
      showBtn.click()
    })
    await settle()

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('agent-inbox.json.corrupt-2026-10-20T12-00-00-000Z.json')
    expect(dialog.textContent).toContain('threads.db.corrupt-2026-10-20T12-00-00-000Z')
    if (copy.locale === 'en') {
      expect(dialog.textContent).toContain('once these backup files are moved away or removed')
    }

    // Removing the backups clears the pause immediately without restart.
    await act(async () => {
      useIdleArchivePauseStore.getState().receive(null, { files: [] })
    })
    await settle()
    expect(container.textContent).toContain(copy.normalDesc)
    expect(container.textContent).not.toContain(copy.paused)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not say sessions will be archived shortly in the confirmation dialog while paused', async () => {
    setArchiveSettings(null, null)
    mockHostRequest = async (method) => {
      if (method === 'sessions.idleArchivePause') return { files: LOCAL_BACKUPS }
      if (method === 'sessions.countInactive') return { count: 0, paused: { files: LOCAL_BACKUPS } }
      return {}
    }

    renderRow()
    await settle()

    await act(async () => {
      screen.getByRole('button', { name: copy.selectName }).click()
    })
    await settle()
    await act(async () => {
      screen.getByRole('menuitemradio', { name: copy.option7 }).click()
    })
    await settle()

    const overlay = protectedOverlayText()
    expect(overlay).toContain(copy.dialogPaused)
    expect(overlay).not.toContain(copy.dialogShortly)
  })

  it('stays unchanged when there are no backups or the host is older', async () => {
    setArchiveSettings(null, null)
    mockHostRequest = async (method) => {
      if (method === 'sessions.idleArchivePause') {
        throw Object.assign(new Error('unknown method'), { code: 'unknown_method' })
      }
      if (method === 'sessions.countInactive') return { count: 3 }
      return {}
    }

    const { container } = renderRow()
    await settle()
    expect(container.textContent).toContain(copy.normalDesc)
    expect(within(container).queryByRole('button', { name: copy.showFiles })).toBeNull()

    await act(async () => {
      screen.getByRole('button', { name: copy.selectName }).click()
    })
    await settle()
    await act(async () => {
      screen.getByRole('menuitemradio', { name: copy.option7 }).click()
    })
    await settle()

    const overlay = protectedOverlayText()
    expect(overlay).toContain(copy.dialogShortly)
    expect(overlay).not.toContain(copy.dialogPaused)
  })

  it('reflects the remote host pause state independently when viewing another computer', async () => {
    const remoteId = 'host-remote'
    useHostsStore.setState({
      status: {
        self: { id: 'self', name: 'This Mac', platform: 'darwin', publicKey: 'k' },
        hosts: [
          {
            id: remoteId,
            publicKey: 'k-remote',
            name: 'Build Box',
            deviceName: 'Build Box',
            platform: 'linux',
            version: '0.2.5',
            addresses: [],
            addedAt: 1,
            lastOnlineAt: 1,
            removed: false,
            connection: { state: 'online', route: 'direct' },
          },
        ],
        relayNodes: [],
      } as never,
    })

    // Local host is clean; remote host has a backup.
    useIdleArchivePauseStore.setState({
      byHost: {
        '': { files: [] },
        [remoteId]: { files: REMOTE_BACKUPS },
      },
    })
    const remoteScope = makeRemoteScope(
      remoteId,
      7,
      vi.fn(async (method) => {
        if (method === 'sessions.idleArchivePause') return { files: REMOTE_BACKUPS } as never
        if (method === 'sessions.countInactive')
          return { count: 0, paused: { files: REMOTE_BACKUPS } } as never
        return {} as never
      }),
    )

    const { container } = renderRow(remoteScope)
    await settle()

    expect(container.textContent).not.toContain(copy.normalDesc)
    const showBtn = within(container).getByRole('button', {
      name: copy.locale === 'en' ? 'Show file' : '查看文件',
    })
    await act(async () => {
      showBtn.click()
    })
    await settle()

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('bots-requests.json.corrupt-2026-10-20T12-00-00-000Z.json')
    expect(dialog.textContent).toContain(copy.remoteHostHint)
    if (copy.locale === 'en') {
      expect(dialog.textContent).toContain('This backup file is on “Build Box”.')
      expect(dialog.textContent).toContain('once it is moved away or removed')
    }
    expect(within(dialog).queryByRole('button', { name: copy.showInFinder })).toBeNull()
  })

  it('uses the cautious hint when a live file rather than a backup holds auto-archive', async () => {
    const liveFile = ['/Users/me/state/threads.db']
    setArchiveSettings(7, 7)
    mockHostRequest = async (method) => {
      if (method === 'sessions.idleArchivePause') return { files: liveFile }
      return {}
    }

    const { container } = renderRow()
    await settle()

    const showBtn = within(container).getByRole('button', {
      name: copy.locale === 'en' ? 'Show file' : '查看文件',
    })
    await act(async () => {
      showBtn.click()
    })
    await settle()

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('threads.db')
    if (copy.locale === 'en') {
      expect(dialog.textContent).toContain('while this file has unreadable records.')
      expect(dialog.textContent).toContain('Once it is resolved, auto-archive can resume.')
    }
    expect(dialog.textContent).not.toContain(
      copy.locale === 'en' ? 'moved away or removed' : '移走或删掉',
    )
  })
})
