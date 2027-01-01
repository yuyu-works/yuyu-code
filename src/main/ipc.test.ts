import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountApi, isDaemonRequestId } from '@shared/account-api'
import type { DeviceKeyPrompt } from '@shared/remote/hosts'
import { deviceId } from '@shared/remote/device'
import { tempFolder } from '../agent-host/testing/temp'
import { DeviceKeyDecryptionError } from './remote-identity'
import { grantDaemon } from './account/daemon-grant'
import { rememberRedemption, takeDaemonRetry, type DaemonRetry } from './daemon-retry'
import { pairingLink } from '@shared/remote/pairing'
import { mcpProjectsEdit } from '@shared/mcp-server-edit'
import { TEAM_TASK_CHANNELS } from '@shared/teams'
import type { IpcMainEvent, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'

// Each sender's window, a fresh one for any sender not listed.
const windows = vi.hoisted(() => new WeakMap<object, object>())
const ipcHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const ipcListeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const showOpenDialogMock = vi.hoisted(() =>
  vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
)
const showSaveDialogMock = vi.hoisted(() =>
  vi.fn(async () => ({ canceled: true, filePath: undefined as string | undefined })),
)

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  BrowserWindow: class {
    static fromWebContents(contents: object) {
      return windows.get(contents) ?? {}
    }
    static getAllWindows() {
      return []
    }
  },
  clipboard: {
    read: vi.fn(async () => []),
  },
  dialog: {
    showOpenDialog: showOpenDialogMock,
    showSaveDialog: showSaveDialogMock,
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    },
    on: (channel: string, listener: (...args: unknown[]) => unknown) => {
      ipcListeners.set(channel, listener)
    },
  },
  Menu: {
    buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
  },
  nativeImage: {},
  nativeTheme: {},
  Notification: class {},
  screen: {},
  // As in the app, where the windows' session is given a dead proxy (`WINDOW_PROXY`).
  session: { defaultSession: { resolveProxy: async () => 'PROXY 127.0.0.1:9' } },
  shell: {},
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }))
vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')

const {
  absolutePath,
  browserDevToolsMode,
  browserCertErrorId,
  browserDialogId,
  browserDialogPromptText,
  browserFindOptions,
  browserFindText,
  browserTabId,
  canReloadWindow,
  chooseProgramDialogOptions,
  isTrusted,
  isValidBrowserSessionId,
  mayUse,
  notificationSoundPresetArg,
  optionalNotificationSoundScenarioArg,
  openSessionBrowserLink,
  openSshConfigFile,
  registerIpcHandlers,
  registerTrayIpc,
  registerWindowReloadIpc,
  unsavedGuardNames,
  whenSettled,
} = await import('./ipc')
const { setLocale } = await import('./i18n')
const { pickAndCopyFile } = await import('./file-access')
const { exportThemePackage, installThemeFile } = await import('./theme-dialogs')
const { isRevoked, watchSubframes } = await import('./subframes')
const { createDevToolsWindow, markOverlay, markPanel, reloadMainWindow } = await import('./window')
const { rendererLoadUrl } = await import('./renderer')
const { SettingsStore } = await import('./settings')
const { HostAdmin } = await import('./host-admin')
const { MarketKeyVersions } = await import('./market-key-version')
const { answerSettingsCall } = await import('./settings-call')

const ARTIFACT = 'kettu-artifact://0123456789abcdef0123456789/'
const GENUI = 'kettu-genui://0123456789abcdef0123456789abcdef/'

interface FakeFrame {
  parent: FakeFrame | null
  url: string
  origin?: string
  frames: FakeFrame[]
  framesInSubtree: FakeFrame[]
  frameTreeNodeId: number
  processId: number
  routingId: number
}

class FakeContents extends EventEmitter {
  id = 1
  send(channel: string, payload: unknown) {
    this.emit(channel, payload)
  }
  mainFrame: FakeFrame = {
    parent: null,
    url: 'http://localhost:5173/',
    frames: [],
    framesInSubtree: [],
    frameTreeNodeId: 1,
    processId: 1,
    routingId: 1,
  }

  isDestroyed(): boolean {
    return false
  }

  addFrame(): FakeFrame {
    const frame = { ...this.mainFrame, parent: this.mainFrame, url: '', frames: [] }
    frame.frameTreeNodeId = frame.routingId = 2
    this.mainFrame.frames.push(frame)
    this.mainFrame.framesInSubtree = [this.mainFrame, frame]
    this.emit('frame-created', {}, { frame })
    return frame
  }

  commit(frame: FakeFrame, url: string): void {
    frame.url = url
    frame.origin = url.startsWith(ARTIFACT)
      ? ARTIFACT.slice(0, -1)
      : url.startsWith('kettu-genui://')
        ? 'null'
        : 'http://localhost:5173'
    this.emit('did-frame-navigate', {}, url, 200, 'OK', false, frame.processId, frame.routingId)
  }
}

function eventFrom(contents: FakeContents): IpcMainEvent {
  return { sender: contents, senderFrame: contents.mainFrame } as unknown as IpcMainEvent
}

function watch(contents: FakeContents, onRestored?: () => void): void {
  watchSubframes(contents as unknown as WebContents, {
    isOpenedArtifact: (origin) => origin === ARTIFACT.slice(0, -1),
    isOpenedIsolatedFrame: (url) => url === GENUI,
    onRevoked: () => {},
    onRestored,
  })
}

it('validates report offers and forwards only the choice made for each submission', async () => {
  const contents = new FakeContents()
  watch(contents)
  const event = eventFrom(contents)
  const reportAssistantOffer = vi.fn(async () => 'offer-1')
  const submit = vi.fn(async () => ({ ok: false, reason: 'failed', notSent: true }))
  registerIpcHandlers({
    account: { reportAssistantOffer },
    reports: { submit },
  } as unknown as Parameters<typeof registerIpcHandlers>[0])
  const offer = ipcHandlers.get('report:assistant-offer')!
  const send = ipcHandlers.get('report:submit')!

  await expect(offer(event, 42)).resolves.toBeNull()
  expect(reportAssistantOffer).not.toHaveBeenCalled()
  await expect(offer(event, 'account-1')).resolves.toBe('offer-1')
  expect(reportAssistantOffer).toHaveBeenCalledWith('account-1')

  await expect(send({ ...event, senderFrame: null }, 'a', 'offer-1')).rejects.toThrow('untrusted')
  await expect(send(event, 'a')).rejects.toThrow('argument')
  await expect(send(event, 'a', true)).rejects.toThrow('Invalid report offer')
  expect(submit).not.toHaveBeenCalled()
  await expect(send(event, 'a', 'offer-1')).resolves.toMatchObject({ notSent: true })
  await send(event, 'b', null)
  expect(submit.mock.calls).toEqual([
    ['a', 'offer-1'],
    ['b', null],
  ])
})

it.each(['phone', 'desktop'])(
  'keeps both disabled accounts when the %s saves first',
  async (first) => {
    const settings = await SettingsStore.load(await tempFolder('account-switch-'))
    const contents = new FakeContents()
    watch(contents)
    registerIpcHandlers({ settings } as Parameters<typeof registerIpcHandlers>[0])
    const admin = new HostAdmin({
      settings,
      remoteStatus: () => ({ devices: [{ id: 'a'.repeat(32), kind: 'ios' }] }),
      marketKeys: { editedBy: <T>(_from: string, edit: () => T) => edit() },
    } as ConstructorParameters<typeof HostAdmin>[0])
    const shown = settings.get().disabledAgents
    const desktop = () =>
      ipcHandlers.get('settings:update')!(eventFrom(contents), {
        disabledAgents: [...shown, 'claude-code'],
        disabledAgentIds: ['claude-code'],
      })
    const phone = async () => {
      const answer = await admin.answer('a'.repeat(32), 'settings.update', {
        patch: { disabledAgents: [...shown, 'codex'] },
        disabledAgentIds: ['codex'],
      })
      expect(answer).not.toHaveProperty('error')
    }
    for (const save of first === 'phone' ? [phone, desktop] : [desktop, phone]) await save()
    await settings.flush()
    expect([...settings.get().disabledAgents].sort()).toEqual(['claude-code', 'codex'])
  },
)

describe.each(['local', 'paired', 'session'])(
  'MCP project scope edits through %s settings',
  (route) => {
    it.each(['save', 'restore'])(
      'does not publish a failed %s or retry it later',
      async (action) => {
        const dir = await mkdtemp(join(tmpdir(), 'mcp-scope-'))
        const path = join(dir, 'settings.json')
        const only = { mode: 'only' as const, paths: [dir] }
        const server = {
          id: 'manual:11111111-3c1e-4d7a-9b52-0d7f6f0a4c11',
          name: 'notes',
          title: 'Notes',
          source: 'manual',
          version: null,
          spec: { type: 'stdio', command: 'notes', args: [], env: [] },
          agents: 'all',
          on: true,
          ...(action === 'restore' ? { projects: only } : {}),
        }
        try {
          const store = await SettingsStore.load(dir)
          store.update({ marketplace: { mcp: [server] } })
          await store.flush()
          const original = await readFile(path, 'utf8')
          const update = async (settings: typeof store) => {
            const shown = settings.get().marketplace.mcp[0]!
            const mcpProjects = mcpProjectsEdit(shown, action === 'save' ? only : null)
            const patch = {
              marketplace: { mcpProjects: route === 'session' ? [mcpProjects] : mcpProjects },
            }
            if (route === 'local') {
              const contents = new FakeContents()
              watch(contents)
              registerIpcHandlers({ settings } as Parameters<typeof registerIpcHandlers>[0])
              return ipcHandlers.get('settings:update')!(eventFrom(contents), patch)
            }
            if (route === 'session') {
              const answer = await answerSettingsCall(
                { kind: 'change', patch },
                { settings, desktop: true, facts: () => ({}) },
              )
              if ('error' in answer) throw new Error(answer.error)
              return answer.result.file
            }
            const admin = new HostAdmin({
              settings,
              remoteStatus: () => ({ devices: [{ id: 'a'.repeat(32), kind: 'ios' }] }),
              marketKeys: {
                versions: new MarketKeyVersions(),
                editedBy: <T>(_from: string, edit: () => T) => edit(),
              },
            } as ConstructorParameters<typeof HostAdmin>[0])
            const answer = await admin.answer('a'.repeat(32), 'settings.update', { patch })
            if ('error' in answer) throw new Error(answer.error.message)
            return answer.result
          }

          const changed = vi.fn()
          store.onChange(changed)
          const backup = join(dir, 'original.json')
          await rename(path, backup)
          await mkdir(path)
          try {
            await expect(update(store)).rejects.toThrow(/save/i)
            expect(changed).not.toHaveBeenCalled()
            expect(store.get().marketplace.mcp).toEqual([server])
          } finally {
            await rmdir(path)
            await rename(backup, path)
            await store.flush()
          }
          expect(JSON.parse(await readFile(path, 'utf8')).marketplace.mcp).toEqual([server])

          const newer = JSON.stringify({ ...JSON.parse(original), version: 999 })
          await writeFile(path, newer)
          const readOnly = await SettingsStore.load(dir)
          expect(readOnly.readOnly).toBe(true)
          await expect(update(readOnly)).rejects.toThrow(/read.only/i)
          expect(readOnly.get().marketplace.mcp).toEqual([server])
          expect(await readFile(path, 'utf8')).toBe(newer)

          await writeFile(path, original)
          await update(store)
          expect(changed).toHaveBeenCalledTimes(1)
          expect(JSON.parse(await readFile(path, 'utf8')).marketplace.mcp[0].projects).toEqual(
            action === 'save' ? only : undefined,
          )
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      },
    )
  },
)

it.each(['blur', 'did-start-navigation', 'render-process-gone', 'stop'])(
  'restores local menu shortcuts on %s',
  async (end) => {
    const contents = Object.assign(new FakeContents(), {
      isFocused: vi.fn(() => true),
      setIgnoreMenuShortcuts: vi.fn(),
    })
    watch(contents)
    registerIpcHandlers({} as Parameters<typeof registerIpcHandlers>[0])
    const record = ipcHandlers.get('remote-desktop:recording')!
    const event = eventFrom(contents)
    await record(event, true)
    await record(event, true)
    contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    contents.emit('did-start-loading')
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(contents.setIgnoreMenuShortcuts).toHaveBeenCalledExactlyOnceWith(true)
    if (end !== 'stop') {
      contents.emit(end, { isMainFrame: true, isSameDocument: false })
      expect(contents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
    }
    await record(event, false)
    contents.isFocused.mockReturnValue(false)
    await record(event, true)
    expect(contents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]])
    expect(contents.listenerCount('blur')).toBe(0)
  },
)

it('keeps download-only IPC separate from the zero-argument update command', async () => {
  const contents = new FakeContents()
  watch(contents)
  const updater = { download: vi.fn(), downloadOnly: vi.fn() }
  registerIpcHandlers({ updater } as unknown as Parameters<typeof registerIpcHandlers>[0])
  const event = eventFrom(contents)
  await ipcHandlers.get('update:download-only')!(event)
  expect(updater.downloadOnly).toHaveBeenCalledExactlyOnceWith()
  expect(updater.download).not.toHaveBeenCalled()
  await expect(ipcHandlers.get('update:download')!(event, 'downloadOnly')).rejects.toThrow()
  await ipcHandlers.get('update:download')!(event)
  expect(updater.download).toHaveBeenCalledExactlyOnceWith()
})

it('checks local focus before and after waiting to save a protected profile', async () => {
  const contents = new FakeContents()
  watch(contents)
  let focused = false
  const window = { webContents: contents, isDestroyed: () => false, isFocused: () => focused }
  windows.set(contents, window)
  const writes: string[] = []
  registerIpcHandlers({
    pluginProfiles: {
      save: async (id: string, _version: string, _change: unknown, active: () => boolean) => {
        await Promise.resolve()
        if (!active()) throw new Error('Inactive')
        writes.push(id)
      },
    },
  } as unknown as Parameters<typeof registerIpcHandlers>[0])
  const submit = () =>
    ipcHandlers.get('plugin-profiles:save')!(eventFrom(contents), 'p0123456789ab', 'version', {
      action: 'secret',
    })
  const fromBackground = submit()
  focused = true
  await expect(fromBackground).rejects.toThrow()
  const lostFocus = submit()
  focused = false
  await expect(lostFocus).rejects.toThrow()
  expect(writes).toEqual([])
  focused = true
  await submit()
  expect(writes).toEqual(['p0123456789ab'])
})

it.each([
  ['a computer without a proxy', async () => 'DIRECT', false],
  ['a computer behind a proxy', async () => 'PROXY proxy.test:8080', true],
  ['a lookup that fails', async () => Promise.reject(new Error('No answer')), true],
])(
  'answers whether a service address can be used for %s',
  async (_, resolveSystemProxy, answer) => {
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
      vi.stubEnv(name, '')
      vi.stubEnv(name.toLowerCase(), '')
    }
    const contents = new FakeContents()
    watch(contents)
    windows.set(contents, {
      webContents: contents,
      isDestroyed: () => false,
      isFocused: () => true,
    })
    registerIpcHandlers({
      pluginProfiles: {},
      resolveSystemProxy,
      settings: { get: () => ({ proxy: { mode: 'environment' } }) },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const check = ipcHandlers.get('plugin-profiles:check-address')!
    await expect(check(eventFrom(contents), 'https://images.example.com/v1/')).resolves.toEqual({
      restricted: answer,
    })
  },
)

describe('desktop daemon pair retry', () => {
  function setup(accept = true) {
    const contents = new FakeContents()
    if (accept)
      contents.on('hosts:confirm-add', ({ approvalId }) => {
        void ipcHandlers.get('hosts:answer-add')!(eventFrom(contents), {
          approvalId,
          approve: true,
        })
      })
    const page = contents as unknown as WebContents
    watch(contents)
    const enter = (isAutoRepeat = false) =>
      contents.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat })
    const click = () =>
      contents.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left', clickCount: 1 })
    return { page, contents, enter, click }
  }

  it.each(['link', 'SSH', 'short code'])(
    'review boundaries gate %s before network or setup',
    async (kind) => {
      const h = setup(false)
      let calls = 0
      let challenge: { approvalId: string } | undefined
      h.contents.on('hosts:confirm-add', (message) => {
        challenge = message
      })
      registerIpcHandlers({
        account: { signedIn: () => null },
        settings: { get: () => ({ cloud: { enabled: true } }) },
        accountFetch: async () => {
          calls++
          return new Response(null, { status: 404 })
        },
        computerModel: async () => 'test',
        remoteHost: {
          daemonEpoch: 1,
          pairHost: async () => ++calls,
          addSshHost: async () => ++calls,
        },
      } as unknown as Parameters<typeof registerIpcHandlers>[0])
      const link = pairingLink({
        version: 1,
        hostKey: new Uint8Array(32).fill(7),
        secret: new Uint8Array(32),
        addresses: [{ host: '127.0.0.1', port: 1234 }],
      })
      const event = eventFrom(h.contents)
      const run =
        kind === 'link'
          ? ipcHandlers.get('hosts:pair')!(event, link, null)
          : kind === 'SSH'
            ? ipcHandlers.get('hosts:add-ssh')!(event, { target: 'host' })
            : ipcHandlers.get('remote:short-code-redeem')!(event, 'ABCDEFGH')
      await Promise.resolve()
      expect(calls).toBe(0)
      expect(!!challenge).toBe(true)
      const respond = ipcHandlers.get('hosts:answer-add')!
      const answer = { approvalId: challenge!.approvalId, approve: true }
      expect(await respond(eventFrom(new FakeContents()), answer)).toBe(false)
      expect(await respond(event, { ...answer, approve: false })).toBe(true)
      expect(await respond(event, answer)).toBe(false)
      await run
      expect(calls).toBe(0)
    },
  )

  it.each([
    ['failed page retry', 'request_revoked', false],
    ['paste', 'request_revoked', false],
    ['enter', 'request_revoked', false],
    ['SSH port', 'request_revoked', false],
    ['SSH key', 'request_revoked', false],
    ['SSH alias', 'request_revoked', false],
    ['redeemed link', 'request_revoked', false],
    ['failed page retry', 'device_limit', true],
    ['paste', 'conflict', true],
    ['SSH port', 'device_limit', true],
    ['SSH key', 'conflict', true],
    ['SSH alias', 'device_limit', true],
    ['redeemed link', 'conflict', false],
    ['fresh redemption', 'conflict', true],
  ] as const)('limits %s after %s to the original request', async (source, refusal, retries) => {
    const h = setup()
    const dir = await mkdtemp(join(tmpdir(), 'daemon-ipc-'))
    const ids = new Set<string>()
    const paths: string[] = []
    const api = new AccountApi('https://test.invalid', async (url, init) => {
      paths.push(new URL(url).pathname)
      const body = JSON.parse(String(init.body))
      if (body.action === 'deliver')
        return Response.json({ refresh_token: 'ycr_' + 'b'.repeat(43) })
      const id = body.client_info?.device_id
      if (!isDaemonRequestId(id)) throw new Error('Missing daemon request id')
      ids.add(id)
      if (paths.length === 1) {
        const error = refusal === 'device_limit' ? 'device_limit' : 'device_conflict'
        return Response.json(
          {
            error,
            ...(refusal === 'request_revoked' ? { reason: refusal } : {}),
          },
          { status: 409 },
        )
      }
      return Response.json({
        familyId: '00000000-0000-7000-8000-000000000001',
        ticket: 'a'.repeat(43),
        account: { id: 'acct-1', email: 'test@example.invalid' },
        subscription: { status: 'none' },
      })
    })
    const hostKey = new Uint8Array(32).fill(7)
    const link = pairingLink({
      version: 1,
      hostKey,
      secret: new Uint8Array(32),
      addresses: [{ host: '127.0.0.1', port: 1234 }],
    })
    const results: string[] = []
    const pair = async (retry?: DaemonRetry) => {
      const pairId = results.length + 1
      const result = await grantDaemon({
        api,
        file: join(dir, 'account.json'),
        accountId: 'acct-1',
        target: {
          pairId,
          epoch: 1,
          publicKey: Buffer.from(hostKey).toString('base64'),
          hostId: 'host',
          clientInfo: { kind: 'daemon', name: 'box', os: 'test', arch: 'arm64', version: '1' },
        },
        mode: pairId === 1 ? 'new' : 'existing',
        signedIn: () => true,
        ready: async () => true,
        token: async () => 'synthetic',
        retry,
      })
      results.push(result.ok ? 'ok' : result.reason)
      return pairId
    }
    registerIpcHandlers({
      settings: { get: () => ({ cloud: { enabled: true } }) },
      accountFetch: async () => Response.json({ link, expiresAt: Date.now() + 30_000 }),
      computerModel: async () => 'test',
      remoteHost: {
        daemonEpoch: 1,
        pairHost: (...args: unknown[]) => pair(args[5] as DaemonRetry | undefined),
        addSshHost: (...args: unknown[]) => pair(args[4] as DaemonRetry | undefined),
      },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const event = eventFrom(h.contents)
    const addLink = async () => {
      if (source !== 'fresh redemption')
        return ipcHandlers.get('hosts:pair')!(event, link, undefined)
      const code = (await ipcHandlers.get('remote:short-code-redeem')!(event, 'ABCDEFGH')) as {
        redemptionId: string
      }
      return ipcHandlers.get('hosts:pair-redeemed')!(event, link, null, code.redemptionId)
    }
    try {
      await addLink()
      if (source === 'redeemed link') rememberRedemption(h.page, link)
      if (source === 'enter') h.enter()
      else if (source === 'paste') {
        h.contents.emit('before-input-event', {}, { type: 'keyDown', meta: true, code: 'KeyV' })
      } else h.click()
      if (source.startsWith('SSH')) {
        await ipcHandlers.get('hosts:add-ssh')!(event, {
          target: 'synthetic',
          ...(source === 'SSH port' ? { sshPort: 22 } : {}),
          ...(source === 'SSH key' ? { identityFile: '/unused/key' } : {}),
        })
      } else await addLink()
      const prepare = '/api/v1/me/clients/daemon/prepare'
      const handoff = '/api/v1/me/clients/daemon/handoff'
      expect(ids.size).toBe(1)
      expect(paths).toEqual(retries ? [prepare, prepare, handoff] : [prepare])
      expect(results).toEqual([refusal, retries ? 'ok' : refusal])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each(['same page', 'other window', 'expired', 'navigation', 'new login', 'wrong link'])(
    'only continues a fresh confirmed redemption once on %s',
    async (kind) => {
      const h = setup()
      const other = setup()
      let epoch = 1
      const linkFor = (byte: number) =>
        pairingLink({
          version: 1,
          hostKey: new Uint8Array(32).fill(byte),
          secret: new Uint8Array(32),
          addresses: [{ host: '127.0.0.1', port: 1234 }],
        })
      const link = linkFor(7)
      const phases: string[] = []
      h.contents.on('hosts:confirm-add', (message) => {
        phases.push(message.kind)
        expect(JSON.stringify(message).includes(link)).toBe(false)
        expect(JSON.stringify(message).includes('ABCDEFGH')).toBe(false)
        expect(JSON.stringify(message).includes('alice')).toBe(false)
      })
      registerIpcHandlers({
        settings: { get: () => ({ cloud: { enabled: true } }) },
        account: { signedIn: () => ({ id: 'test', email: 'alice@example.invalid' }) },
        accountFetch: async () => {
          phases.push('redeem')
          return Response.json({ link, expiresAt: Date.now() + 30_000 })
        },
        computerModel: async () => 'test',
        remoteHost: {
          get daemonEpoch() {
            return epoch
          },
          pairHost: async (...args: unknown[]) => {
            phases.push(args[5] ? 'retry' : 'no retry')
            return 1
          },
        },
      } as unknown as Parameters<typeof registerIpcHandlers>[0])
      const event = eventFrom(h.contents)
      const code = (await ipcHandlers.get('remote:short-code-redeem')!(event, 'ABCDEFGH')) as {
        redemptionId: string
      }
      expect(typeof code.redemptionId).toBe('string')
      if (kind === 'new login') epoch++
      if (kind === 'navigation')
        h.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      const clock =
        kind === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000) : null
      try {
        const pair = () =>
          ipcHandlers.get('hosts:pair-redeemed')!(
            kind === 'other window' ? eventFrom(other.contents) : event,
            kind === 'wrong link' ? linkFor(8) : link,
            null,
            code.redemptionId,
          )
        await pair()
        await pair()
        expect(phases).toEqual(
          kind === 'same page'
            ? ['short_code', 'redeem', 'link', 'retry']
            : ['short_code', 'redeem'],
        )
      } finally {
        clock?.mockRestore()
      }
    },
  )

  it.each(['reload', 'login', 'expiry', 'reject', 'bad decision'])(
    'stops before setup after %s',
    async (kind) => {
      const h = setup(false)
      const remoteHost = { daemonEpoch: 1, addSshHost: vi.fn(async () => 1) }
      const computerModel = vi.fn(async () => 'model')
      registerIpcHandlers({ remoteHost, computerModel } as unknown as Parameters<
        typeof registerIpcHandlers
      >[0])
      const event = eventFrom(h.contents)
      const respond = ipcHandlers.get('hosts:answer-add')!
      let approvalId = ''
      h.contents.on('hosts:confirm-add', (message) => {
        approvalId = message.approvalId
      })
      const running = ipcHandlers.get('hosts:add-ssh')!(event, { target: 'alias' })
      await Promise.resolve()
      expect(approvalId.length).toBe(43)
      if (kind === 'login') remoteHost.daemonEpoch++
      if (kind === 'reload')
        h.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      if (kind === 'bad decision')
        expect(await respond(event, { approvalId, approve: 'true' })).toBe(false)
      const clock =
        kind === 'expiry' ? vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000) : null
      try {
        await respond(event, { approvalId, approve: kind !== 'bad decision' && kind !== 'reject' })
        expect(await running).toEqual({ kind: 'unavailable' })
        expect(computerModel).not.toHaveBeenCalled()
        expect(remoteHost.addSshHost).not.toHaveBeenCalled()
      } finally {
        clock?.mockRestore()
      }
    },
  )

  it('routes reapproval only to the initiating page, including an event before the pair id reply', async () => {
    const h = setup()
    const approvalId = 'a'.repeat(43)
    const event = eventFrom(h.contents)
    const answer = { pairId: 17, approvalId, approve: true }
    const respond = () => ipcHandlers.get('hosts:answer-reapproval')!
    const answerReapproval = vi.fn(() => true)
    const closeHostPairing = vi.fn()
    registerIpcHandlers({
      computerModel: async () => 'model',
      remoteHost: {
        daemonEpoch: 1,
        answerReapproval,
        closeHostPairing,
        addSshHost: async (
          _a: unknown,
          _m: unknown,
          listener: (id: number, state: unknown) => void,
        ) => {
          listener(17, { state: 'reapproval_required', approvalId })
          expect(await respond()(eventFrom(new FakeContents()), answer)).toBe(false)
          expect(await respond()(event, { ...answer, approve: 1 })).toBe(false)
          expect(await respond()(event, answer)).toBe(true)
          return 17
        },
      },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    await ipcHandlers.get('hosts:add-ssh')!(event, { target: 'alias' })
    h.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(await respond()(event, answer)).toBe(false)
    expect(answerReapproval).toHaveBeenCalledTimes(1)
    expect(closeHostPairing).toHaveBeenCalledWith(17)
  })

  it('gives each confirmed SSH list entry its own single-use Add', async () => {
    const h = setup(false)
    const approvals: string[] = []
    h.contents.on('hosts:confirm-add', ({ kind, approvalId }) => {
      expect(kind).toBe('ssh_batch')
      approvals.push(approvalId)
    })
    const orders = new Set<number>()
    registerIpcHandlers({
      computerModel: async () => 'test',
      remoteHost: {
        daemonEpoch: 1,
        addSshHost: async (...args: unknown[]) => {
          const retry = args[4] as DaemonRetry | undefined
          expect(retry).toBeDefined()
          const order = takeDaemonRetry(retry!, 1)
          expect(order).toBeDefined()
          expect(takeDaemonRetry(retry!, 1)).toBeUndefined()
          orders.add(order!)
          return orders.size
        },
      },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const event = eventFrom(h.contents)
    const add = ipcHandlers.get('hosts:add-ssh-queued')!
    const pending = ['one', 'two', 'three'].map((target) => add(event, { target }))
    await Promise.resolve()
    expect(orders.size).toBe(0)
    expect(approvals).toHaveLength(3)
    for (const [i, approvalId] of approvals.entries()) {
      await ipcHandlers.get('hosts:answer-add')!(event, { approvalId, approve: i !== 2 })
    }
    await Promise.all(pending)
    expect(orders.size).toBe(2)
  })

  it('keeps sender, arity and frame holds on the registered Add handlers', async () => {
    const h = setup()
    const retries: boolean[] = []
    registerIpcHandlers({
      computerModel: async () => 'test',
      remoteHost: {
        daemonEpoch: 1,
        pairHost: async (...args: unknown[]) => retries.push(!!args[5]),
        addSshHost: async (...args: unknown[]) => retries.push(!!args[4]),
      },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const pair = ipcHandlers.get('hosts:pair')!
    const ssh = ipcHandlers.get('hosts:add-ssh')!
    const event = eventFrom(h.contents)
    const link = pairingLink({
      version: 1,
      hostKey: new Uint8Array(32).fill(7),
      secret: new Uint8Array(32),
      addresses: [{ host: '127.0.0.1', port: 1234 }],
    })
    const address = { target: 'host', sshPort: 22 }
    h.click()
    await expect(ssh({ ...event, senderFrame: null }, address)).rejects.toThrow('untrusted')
    await expect(ssh(event, address, true)).rejects.toThrow('argument')
    await ipcHandlers.get('hosts:add-ssh-queued')!(event, {
      target: 'alias',
      retry: true,
      approval: true,
    })
    h.enter()
    await pair(event, link, undefined)
    await pair(event, link, undefined)
    h.click()
    await ssh(event, address)
    h.click()
    await ssh(event, { target: 'alias' })
    const frame = h.contents.addFrame()
    const waiting = pair(event, link, undefined)
    h.contents.commit(frame, ARTIFACT)
    h.click()
    await waiting
    expect(retries).toEqual([true, true, true, true, true])
  })

  it('excludes short-code callbacks even if the dialog closes or the page navigates', async () => {
    const h = setup()
    const link = pairingLink({
      version: 1,
      hostKey: new Uint8Array(32).fill(7),
      secret: new Uint8Array(32),
      addresses: [{ host: '127.0.0.1', port: 1234 }],
    })
    const retries: boolean[] = []
    registerIpcHandlers({
      computerModel: async () => 'test',
      remoteHost: {
        daemonEpoch: 1,
        pairHost: async (...args: unknown[]) => retries.push(!!args[5]),
      },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    rememberRedemption(h.page, link)
    h.contents.emit('did-start-navigation', {
      frame: h.contents.mainFrame,
      url: h.contents.mainFrame.url,
      isMainFrame: true,
      isSameDocument: false,
    })
    h.click()
    await ipcHandlers.get('hosts:pair')!(eventFrom(h.contents), link, undefined)
    expect(retries).toEqual([false])
  })
})

it('passes the actual resource editor to both the draft read and the queued publication', async () => {
  const manager = {
    act: (_id: string, run: () => unknown) => run(),
    formDraft: vi.fn().mockResolvedValue(null),
    publishResourceVersion: vi.fn().mockResolvedValue({ ok: true }),
    createProject: vi.fn().mockResolvedValue({ ok: true }),
  }
  registerIpcHandlers({
    hosted: { require: () => manager },
  } as unknown as Parameters<typeof registerIpcHandlers>[0])
  const teamId = '11111111-1111-4111-8111-111111111111'
  const resourceId = '22222222-2222-4222-8222-222222222222'
  for (const contents of [new FakeContents(), new FakeContents()]) {
    watch(contents)
    const event = eventFrom(contents)
    await ipcHandlers.get('teams:form-draft')!(event, {
      teamId,
      resourceId,
      preflight: { id: resourceId, values: { name: 'Guide', kind: 'skill', body: 'Some text' } },
      form: 'resource',
      instanceId: 'company',
      myAccountId: '33333333-3333-4333-8333-333333333333',
    })
    await ipcHandlers.get('teams:resource-publish')!(event, {
      teamId,
      resourceId,
      checkId: resourceId,
      scope: 'team',
      name: 'Guide',
      kind: 'skill',
      body: 'Some text',
    })
    expect(manager.formDraft.mock.lastCall?.[1]).toBe(contents)
    expect(manager.formDraft.mock.lastCall?.[0].preflight.id).toBe(resourceId)
    expect(manager.publishResourceVersion.mock.lastCall?.[0].checkId).toBe(resourceId)
    expect(manager.publishResourceVersion.mock.lastCall?.[1]).toBe(contents)
    const project = {
      teamId,
      name: 'Studio',
      enableProjectRecovery: false,
      attemptId: resourceId,
      myAccountId: '33333333-3333-4333-8333-333333333333',
      instanceId: 'company',
    }
    await ipcHandlers.get('teams:project-create')!(event, project)
    expect(manager.createProject).toHaveBeenLastCalledWith(project, contents)
  }
})

describe('the team edition while its flag is off', () => {
  it('refuses every call for company servers and teams before a manager sees it', async () => {
    const asked: string[] = []
    const manager = (name: string) =>
      new Proxy({}, { get: (_, key) => () => asked.push(`${name}.${String(key)}`) })
    registerIpcHandlers({
      computerModel: async () => 'test',
      instances: manager('instances'),
      teams: manager('teams'),
      teamTasks: manager('teamTasks'),
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const contents = new FakeContents()
    watch(contents)
    const channels = [...ipcHandlers.keys()].filter((name) => /^(instances|teams):/.test(name))
    expect(channels).toEqual(expect.arrayContaining(['instances:snapshot', 'teams:snapshot']))
    const id = '11111111-1111-4111-8111-111111111111'
    for (const channel of channels) {
      for (const args of [[], [id], [id, id], [id, id, id]]) {
        const call = ipcHandlers.get(channel)!(eventFrom(contents), ...args)
        await expect(call, `${channel}/${args.length}`).rejects.toThrow()
      }
    }
    for (const [method, channel] of Object.entries(TEAM_TASK_CHANNELS)) {
      const args = ['inbox', 'runs', 'removalResults'].includes(method) ? [] : [{}]
      const call = ipcHandlers.get(channel)!(eventFrom(contents), ...args)
      expect(await call, channel).toEqual({ ok: false, code: 'unsupported' })
    }
    expect(asked).toEqual([])
  })
})

describe('isTrusted', () => {
  it("refuses the app's own page once a frame of it was refused, until it loads again", () => {
    const contents = new FakeContents()
    const restored = vi.fn()
    watch(contents, restored)
    expect(isTrusted(eventFrom(contents))).toBe(true)

    contents.commit(contents.addFrame(), 'about:srcdoc')
    expect(isTrusted(eventFrom(contents))).toBe(false)
    expect(isRevoked(contents as unknown as WebContents)).toBe(true)

    // A navigation that still has frames keeps the window revoked.
    contents.emit('did-navigate', {}, contents.mainFrame.url, -1, '')
    expect(isTrusted(eventFrom(contents))).toBe(false)
    expect(restored).not.toHaveBeenCalled()

    // While revoked, beforeunload cannot cancel a recovery reload.
    const preventRevoked = vi.fn()
    contents.emit('will-prevent-unload', { preventDefault: preventRevoked })
    expect(preventRevoked).toHaveBeenCalledTimes(1)

    contents.mainFrame.frames = []
    contents.emit('did-navigate', {}, contents.mainFrame.url, -1, '')
    expect(isTrusted(eventFrom(contents))).toBe(true)
    expect(isRevoked(contents as unknown as WebContents)).toBe(false)
    expect(restored).toHaveBeenCalledTimes(1)

    // Once restored, will-prevent-unload is left alone.
    const preventNormal = vi.fn()
    contents.emit('will-prevent-unload', { preventDefault: preventNormal })
    expect(preventNormal).not.toHaveBeenCalled()
  })

  it('keeps trusting a window that frames a main-opened isolated GenUI URL, and revokes unknown ones', () => {
    const contents = new FakeContents()
    watch(contents)
    contents.commit(contents.addFrame(), GENUI)
    expect(isTrusted(eventFrom(contents))).toBe(true)

    contents.commit(contents.addFrame(), 'kettu-genui://ffffffffffffffffffffffffffffffff/')
    expect(isTrusted(eventFrom(contents))).toBe(false)
  })
})

describe('app:reload-window recovery boundary', () => {
  it('allows a revoked or pending main window to reload itself and restores trust on commit', () => {
    const contents = new FakeContents()
    const window = {
      id: 7,
      webContents: contents,
      isDestroyed: () => false,
    }
    windows.set(contents, window)
    const restored = vi.fn()
    watch(contents, restored)

    const reload = vi.fn((win: unknown) => {
      expect(win).toBe(window)
      contents.mainFrame.frames = []
      contents.emit('did-navigate', {}, contents.mainFrame.url, 200, 'OK')
    })
    registerWindowReloadIpc(reload)
    const listener = ipcListeners.get('app:reload-window')
    expect(listener).toBeTypeOf('function')

    // Revoke the window via an untrusted subframe; normal IPC is refused, reload still works.
    contents.commit(contents.addFrame(), 'about:srcdoc')
    expect(isTrusted(eventFrom(contents))).toBe(false)
    expect(canReloadWindow(eventFrom(contents))).toBe(true)

    listener!(eventFrom(contents))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(isTrusted(eventFrom(contents))).toBe(true)
    expect(restored).toHaveBeenCalledTimes(1)

    // Also works immediately while a subframe is pending without waiting for commit timeout.
    contents.addFrame()
    listener!(eventFrom(contents))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('rejects app:reload-window from subframes, non-index pages, panels, overlays, DevTools, destroyed windows, or extra args', () => {
    const reload = vi.fn()
    registerWindowReloadIpc(reload)
    const listener = ipcListeners.get('app:reload-window')!

    const mainContents = new FakeContents()
    const mainWindow = { id: 1, webContents: mainContents, isDestroyed: () => false }
    windows.set(mainContents, mainWindow)

    // Extra arguments are rejected.
    listener(eventFrom(mainContents), 'unexpected')
    expect(reload).not.toHaveBeenCalled()

    // Subframes cannot trigger window reload.
    const subframe = mainContents.addFrame()
    const subframeEvent = {
      sender: mainContents,
      senderFrame: subframe,
    } as unknown as IpcMainEvent
    expect(canReloadWindow(subframeEvent)).toBe(false)
    listener(subframeEvent)
    expect(reload).not.toHaveBeenCalled()

    // Null senderFrame is rejected.
    const nullFrameEvent = { sender: mainContents, senderFrame: null } as unknown as IpcMainEvent
    expect(canReloadWindow(nullFrameEvent)).toBe(false)
    listener(nullFrameEvent)
    expect(reload).not.toHaveBeenCalled()

    // Non-index URLs (remote or tray) are rejected.
    const remoteContents = new FakeContents()
    remoteContents.mainFrame.url = 'https://example.com/'
    windows.set(remoteContents, { id: 2, webContents: remoteContents, isDestroyed: () => false })
    expect(canReloadWindow(eventFrom(remoteContents))).toBe(false)
    listener(eventFrom(remoteContents))
    expect(reload).not.toHaveBeenCalled()

    // Tray panel is rejected even if URL looks like index.
    const panelContents = new FakeContents()
    const panelWindow = { id: 3, webContents: panelContents, isDestroyed: () => false }
    windows.set(panelContents, panelWindow)
    markPanel(panelWindow as never)
    expect(canReloadWindow(eventFrom(panelContents))).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:reload-window')).toBe(false)
    listener(eventFrom(panelContents))
    expect(reload).not.toHaveBeenCalled()

    // Page overlay is rejected.
    const overlayContents = new FakeContents()
    windows.set(overlayContents, {
      id: 4,
      webContents: overlayContents,
      isDestroyed: () => false,
    })
    markOverlay(overlayContents as unknown as WebContents)
    expect(canReloadWindow(eventFrom(overlayContents))).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:reload-window')).toBe(false)
    listener(eventFrom(overlayContents))
    expect(reload).not.toHaveBeenCalled()

    // Popped-out DevTools window is rejected.
    const dtWindow = createDevToolsWindow('DevTools - Test')
    const dtContents = new FakeContents()
    windows.set(dtContents, dtWindow)
    expect(canReloadWindow(eventFrom(dtContents))).toBe(false)
    expect(mayUse(eventFrom(dtContents), 'app:reload-window')).toBe(false)
    listener(eventFrom(dtContents))
    expect(reload).not.toHaveBeenCalled()

    // Destroyed window or mismatched webContents is rejected.
    const destroyedContents = new FakeContents()
    windows.set(destroyedContents, {
      id: 5,
      webContents: destroyedContents,
      isDestroyed: () => true,
    })
    expect(canReloadWindow(eventFrom(destroyedContents))).toBe(false)
    listener(eventFrom(destroyedContents))
    expect(reload).not.toHaveBeenCalled()

    const mismatchedContents = new FakeContents()
    windows.set(mismatchedContents, {
      id: 6,
      webContents: mainContents,
      isDestroyed: () => false,
    })
    expect(canReloadWindow(eventFrom(mismatchedContents))).toBe(false)
    listener(eventFrom(mismatchedContents))
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloadMainWindow hides views via callback, reloads index pages, falls back when crashed, and ignores panels', () => {
    const beforeReload = vi.fn()
    const reloadSpy = vi.fn()
    const loadUrlSpy = vi.fn(async () => {})
    const indexWindow = {
      isDestroyed: () => false,
      loadURL: loadUrlSpy,
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'http://localhost:5173/',
        isCrashed: () => false,
        reload: reloadSpy,
      },
    }
    expect(reloadMainWindow(indexWindow as never, beforeReload)).toBe(true)
    expect(beforeReload).toHaveBeenCalledWith(indexWindow)
    expect(reloadSpy).toHaveBeenCalledTimes(1)
    expect(loadUrlSpy).not.toHaveBeenCalled()

    const crashedWindow = {
      isDestroyed: () => false,
      loadURL: loadUrlSpy,
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'http://localhost:5173/',
        isCrashed: () => true,
        reload: reloadSpy,
      },
    }
    expect(reloadMainWindow(crashedWindow as never, beforeReload)).toBe(true)
    expect(loadUrlSpy).toHaveBeenCalledWith('http://localhost:5173/#page-recovery')

    loadUrlSpy.mockClear()
    const offPageWindow = {
      isDestroyed: () => false,
      loadURL: loadUrlSpy,
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'about:blank',
        isCrashed: () => false,
        reload: reloadSpy,
      },
    }
    expect(reloadMainWindow(offPageWindow as never, beforeReload)).toBe(true)
    expect(loadUrlSpy).toHaveBeenCalledWith('http://localhost:5173')

    expect(rendererLoadUrl('http://localhost:5173', 'page-recovery')).toBe(
      'http://localhost:5173/#page-recovery',
    )
    expect(rendererLoadUrl('http://localhost:5173/#old', '#page-recovery')).toBe(
      'http://localhost:5173/#page-recovery',
    )
    expect(rendererLoadUrl('http://localhost:5173/?v=1', 'page-recovery')).toBe(
      'http://localhost:5173/?v=1#page-recovery',
    )

    const panelWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        getURL: () => 'http://localhost:5173/',
        reload: vi.fn(),
      },
    }
    markPanel(panelWindow as never)
    expect(reloadMainWindow(panelWindow as never)).toBe(false)
    expect(reloadMainWindow(null)).toBe(false)
  })
})

describe('isTrusted for the page overlay', () => {
  it("refuses a page overlay's page, whatever URL it shows", () => {
    const contents = new FakeContents()
    watch(contents)
    contents.mainFrame.url = 'http://localhost:5173/overlay.html'
    expect(isTrusted(eventFrom(contents))).toBe(false)
    // history.pushState can give it the window page's URL; the contents still tells it apart.
    const moved = new FakeContents()
    watch(moved)
    markOverlay(moved as unknown as WebContents)
    expect(isTrusted(eventFrom(moved))).toBe(false)
    expect(mayUse(eventFrom(moved), 'settings:test-proxy')).toBe(false)
  })
})

describe('mayUse', () => {
  it("takes every channel from the window's page and only its own from the panel's", () => {
    const contents = new FakeContents()
    expect(mayUse(eventFrom(contents), 'settings:update')).toBe(true)
    expect(mayUse(eventFrom(contents), 'settings:test-proxy')).toBe(true)
    contents.mainFrame.url = 'http://localhost:5173/tray.html'
    for (const channel of [
      'settings:get',
      'themes:read-components',
      'remote:status',
      'island:status',
      'agent-host:connect',
      'agent-host:restart',
      'tray:open',
      'tray:switch',
      'tray:limits-due',
      'tray:host-agents',
    ]) {
      expect(mayUse(eventFrom(contents), channel)).toBe(true)
    }
    for (const channel of [
      'settings:update',
      'settings:test-proxy',
      'themes:read-css',
      'themes:install-marketplace',
      'shell:open-file',
      'editors:open-default',
      'terminal-host:connect',
      'host-sessions:connect',
      'hosts:status',
      'app:get-info',
      'remote:discovery-answer',
      'hosts:pair-discovered',
      'genui:open-frame',
      'genui:open-plugin-frame',
      'genui:close-frame',
      'island:retry',
      'island:displays',
    ]) {
      expect(mayUse(eventFrom(contents), channel)).toBe(false)
    }
  })

  it("takes no channel from computer use's overlay page", () => {
    const contents = new FakeContents()
    contents.mainFrame.url = 'http://localhost:5173/computer-overlay.html#label'
    for (const channel of [
      'settings:get',
      'settings:test-proxy',
      'agent-host:connect',
      'tray:open',
      'tray:host-agents',
      'app:get-info',
    ]) {
      expect(mayUse(eventFrom(contents), channel)).toBe(false)
    }
  })

  it("takes only its own channels from a window that shows another computer's screen", () => {
    const contents = new FakeContents()
    contents.mainFrame.url = 'http://localhost:5173/screen.html'
    for (const channel of [
      'settings:get',
      'themes:get',
      'themes:read-css',
      'remote-desktop:open-viewer',
      'remote-desktop:read-clipboard',
      'remote-desktop:clipboard-sequence',
      'remote-desktop:write-clipboard',
      'remote-desktop:clip-files',
      'remote-desktop:system-keys',
      'remote-desktop:recording',
      'remote-desktop:open-accessibility',
      'screen-window:target',
      'screen-window:select',
      'screen-window:small',
      'screen-window:display',
      'screen-window:shortcuts',
      'screen-window:shortcut-account',
      'screen-window:sound',
      'screen-window:quality',
      'screen-window:needs-consent',
      'screen-window:taken',
      'screen-window:failed',
      'screen-window:last-frame',
      'screen-window:give-back',
      'screen-window:hand-back-marked',
      'screen-window:close-own',
    ]) {
      expect(mayUse(eventFrom(contents), channel)).toBe(true)
    }
    for (const channel of [
      'settings:update',
      'account:status',
      'agent-host:connect',
      'host-sessions:connect',
      'hosts:status',
      'shell:open-file',
      'terminal-host:connect',
      'remote-desktop:connect',
      'tray:open',
      'screen-windows:list',
      'screen-window:sound-released',
      'screen-window:open',
      'screen-window:hand-back',
      'screen-window:close',
    ]) {
      expect(mayUse(eventFrom(contents), channel)).toBe(false)
    }
  })

  it("takes only the panel's channels from its window, whatever URL its page shows", () => {
    const contents = new FakeContents()
    const window = {}
    windows.set(contents, window)
    markPanel(window as never)
    // history.pushState can give the panel's page the window page's URL.
    expect(mayUse(eventFrom(contents), 'tray:resize')).toBe(true)
    expect(mayUse(eventFrom(contents), 'tray:host-agents')).toBe(true)
    expect(mayUse(eventFrom(contents), 'host-sessions:connect')).toBe(false)
    expect(mayUse(eventFrom(contents), 'hosts:status')).toBe(false)
    expect(mayUse(eventFrom(contents), 'settings:update')).toBe(false)
    expect(mayUse(eventFrom(contents), 'settings:test-proxy')).toBe(false)
  })
})

describe('registerTrayIpc', () => {
  it('serves tray:host-agents only to the panel own webContents', async () => {
    const panelContents = new FakeContents()
    panelContents.mainFrame.url = 'http://localhost:5173/tray.html'
    const panelWindow = {}
    windows.set(panelContents, panelWindow)
    markPanel(panelWindow as never)

    const otherContents = new FakeContents()
    const snapshot = vi.fn(() => [{ hostId: 'host-a', agents: [] }])
    const panel = {
      owns: (sender: WebContents) => sender === (panelContents as unknown as WebContents),
      open: vi.fn(),
      quit: vi.fn(),
      hide: vi.fn(),
      resize: vi.fn(),
    }

    registerTrayIpc(panel as never, { snapshot } as never)
    const handler = ipcHandlers.get('tray:host-agents')
    expect(handler).toBeTypeOf('function')

    await expect(handler!(eventFrom(panelContents))).resolves.toEqual([
      { hostId: 'host-a', agents: [] },
    ])
    expect(snapshot).toHaveBeenCalledTimes(1)

    await expect(handler!(eventFrom(otherContents))).rejects.toThrow(/Rejected "tray:host-agents"/)
    expect(snapshot).toHaveBeenCalledTimes(1)
  })

  it("checks a switch's and the limit reads' arguments and takes them from the panel alone", async () => {
    const panelContents = new FakeContents()
    panelContents.mainFrame.url = 'http://localhost:5173/tray.html'
    const panelWindow = {}
    windows.set(panelContents, panelWindow)
    markPanel(panelWindow as never)
    const otherContents = new FakeContents()
    const panel = {
      owns: (sender: WebContents) => sender === (panelContents as unknown as WebContents),
      switchTile: vi.fn(),
      limitsDue: vi.fn((keys: string[]) => keys.slice(0, 1)),
    }
    registerTrayIpc(panel as never, { snapshot: vi.fn() } as never)
    const toggle = ipcHandlers.get('tray:switch')!
    const due = ipcHandlers.get('tray:limits-due')!

    await expect(toggle(eventFrom(panelContents), 'island', 'retry')).resolves.toBeUndefined()
    expect(panel.switchTile).toHaveBeenCalledWith('island', 'retry')
    await expect(toggle(eventFrom(panelContents), 'updates', 'on')).rejects.toThrow()
    await expect(toggle(eventFrom(panelContents), 'remote', 'toggle')).rejects.toThrow()
    await expect(toggle(eventFrom(otherContents), 'remote', 'on')).rejects.toThrow(/Rejected/)
    expect(panel.switchTile).toHaveBeenCalledTimes(1)

    await expect(due(eventFrom(panelContents), ['a', 'b', 'a'])).resolves.toEqual(['a'])
    expect(panel.limitsDue).toHaveBeenCalledWith(['a', 'b'])
    await expect(due(eventFrom(panelContents), 'a')).rejects.toThrow()
    await expect(due(eventFrom(panelContents), [1])).rejects.toThrow()
    await expect(due(eventFrom(otherContents), ['a'])).rejects.toThrow(/Rejected/)
    expect(panel.limitsDue).toHaveBeenCalledTimes(1)
  })
})

describe('whenSettled', () => {
  it('runs at once, with whether the sender is trusted, while no frame is pending', () => {
    const contents = new FakeContents()
    watch(contents)
    expect(whenSettled(eventFrom(contents), (trusted) => trusted)).toBe(true)
  })

  it("holds a call while a frame is pending and runs it once the frame is an artifact's", async () => {
    const contents = new FakeContents()
    watch(contents)
    const frame = contents.addFrame()
    let answer: boolean | null = null
    const call = whenSettled(eventFrom(contents), (trusted) => (answer = trusted))
    await Promise.resolve()
    expect(answer).toBeNull()
    contents.commit(frame, ARTIFACT)
    await call
    expect(answer).toBe(true)
  })

  it('refuses a held call once the frame turns out to be something else', async () => {
    const contents = new FakeContents()
    watch(contents)
    const frame = contents.addFrame()
    const call = whenSettled(eventFrom(contents), (trusted) => trusted)
    contents.commit(frame, 'http://localhost:5173/')
    expect(await call).toBe(false)
  })

  it('runs held calls and messages in the order they came', async () => {
    const contents = new FakeContents()
    watch(contents)
    const frame = contents.addFrame()
    const order: string[] = []
    const call = whenSettled(eventFrom(contents), async () => {
      order.push('call')
      await Promise.resolve()
      order.push('call answered')
    })
    void whenSettled(eventFrom(contents), () => order.push('message'))
    contents.commit(frame, ARTIFACT)
    await call
    expect(order).toEqual(['call', 'message', 'call answered'])
  })
})

describe('browserTabId', () => {
  it('takes the ids main names its tabs', () => {
    expect(browserTabId('t1')).toBe('t1')
    expect(browserTabId('t123456')).toBe('t123456')
  })

  it.each([undefined, null, 1, '', 't', 'x1', 't1 ', 't-1', '../t1', 't1\0', 't'.padEnd(20, '1')])(
    'refuses %j',
    (value) => {
      expect(() => browserTabId(value)).toThrow()
    },
  )
})

describe('browser find and DevTools IPC validation', () => {
  it('validates browserFindText length and rejects NUL bytes or non-strings', () => {
    expect(browserFindText('')).toBe('')
    expect(browserFindText('hello world')).toBe('hello world')
    expect(browserFindText('a'.repeat(1_000))).toHaveLength(1_000)

    for (const bad of [null, undefined, 42, {}, 'a'.repeat(1_001), 'bad\0query']) {
      expect(() => browserFindText(bad)).toThrow()
    }
  })

  it('validates browserFindOptions booleans and strips unknown keys', () => {
    expect(browserFindOptions(undefined)).toBeUndefined()
    expect(browserFindOptions({})).toEqual({})
    expect(
      browserFindOptions({ forward: false, findNext: true, matchCase: true, extra: 1 }),
    ).toEqual({
      forward: false,
      findNext: true,
      matchCase: true,
    })

    for (const bad of [
      null,
      [],
      'true',
      { forward: 'yes' },
      { findNext: 1 },
      { matchCase: null },
    ]) {
      expect(() => browserFindOptions(bad)).toThrow()
    }
  })

  it('validates browserDevToolsMode against the closed/docked/detached allowlist', () => {
    expect(browserDevToolsMode('closed')).toBe('closed')
    expect(browserDevToolsMode('docked')).toBe('docked')
    expect(browserDevToolsMode('detached')).toBe('detached')

    for (const bad of [undefined, null, '', 'bottom', 'undocked', 1]) {
      expect(() => browserDevToolsMode(bad)).toThrow()
    }
  })

  it('refuses IPC channels from popped-out DevTools windows', () => {
    const dtWindow = createDevToolsWindow('DevTools - Test')
    const contents = new FakeContents()
    windows.set(contents, dtWindow)
    expect(mayUse(eventFrom(contents), 'settings:get')).toBe(false)
    expect(mayUse(eventFrom(contents), 'browser:set-devtools')).toBe(false)
    expect(mayUse(eventFrom(contents), 'browser:freeze-devtools')).toBe(false)
    expect(mayUse(eventFrom(contents), 'browser:thaw-devtools')).toBe(false)
    expect(mayUse(eventFrom(contents), 'browser:accept-cert-error')).toBe(false)
    expect(mayUse(eventFrom(contents), 'browser:revoke-cert-exception')).toBe(false)
    expect(mayUse(eventFrom(contents), 'window:color-mode')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:quit-shortcut')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:set-unsaved-guards')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:set-pending-flush')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:flush-before-quit-started')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:flush-before-quit-done')).toBe(false)
    expect(mayUse(eventFrom(contents), 'app:set-git-menu')).toBe(false)
  })

  it('window:color-mode 与 app:quit-shortcut 仅允许主窗口发送，拒绝托盘面板与覆盖层页面', () => {
    const mainContents = new FakeContents()
    expect(mayUse(eventFrom(mainContents), 'window:color-mode')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:quit-shortcut')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:set-unsaved-guards')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:set-pending-flush')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:flush-before-quit-started')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:flush-before-quit-done')).toBe(true)
    expect(mayUse(eventFrom(mainContents), 'app:set-git-menu')).toBe(true)

    const panelContents = new FakeContents()
    const panelWindow = {}
    windows.set(panelContents, panelWindow)
    markPanel(panelWindow as unknown as Electron.BrowserWindow)
    expect(mayUse(eventFrom(panelContents), 'window:color-mode')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:quit-shortcut')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:set-unsaved-guards')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:set-pending-flush')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:flush-before-quit-started')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:flush-before-quit-done')).toBe(false)
    expect(mayUse(eventFrom(panelContents), 'app:set-git-menu')).toBe(false)

    const overlayContents = new FakeContents()
    markOverlay(overlayContents as unknown as WebContents)
    expect(mayUse(eventFrom(overlayContents), 'window:color-mode')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:quit-shortcut')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:set-unsaved-guards')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:set-pending-flush')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:flush-before-quit-started')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:flush-before-quit-done')).toBe(false)
    expect(mayUse(eventFrom(overlayContents), 'app:set-git-menu')).toBe(false)
  })

  it('validates unsavedGuardNames payloads and rejects malformed or oversized arrays', () => {
    expect(unsavedGuardNames([])).toEqual([])
    expect(unsavedGuardNames(['Code Reviewer', 'Release notes'])).toEqual([
      'Code Reviewer',
      'Release notes',
    ])
    expect(unsavedGuardNames(['a'.repeat(500)])).toEqual(['a'.repeat(500)])

    for (const bad of [
      undefined,
      null,
      'Code Reviewer',
      {},
      [123],
      [null],
      ['ok', 42],
      ['a'.repeat(501)],
      Array.from({ length: 101 }, (_, i) => `item-${i}`),
    ]) {
      expect(unsavedGuardNames(bad)).toBeNull()
    }
  })
})

describe('notificationSoundPresetArg', () => {
  it('accepts built-in notification sound presets and rejects arbitrary values', () => {
    for (const preset of ['none', 'glass', 'pop', 'tink', 'chime', 'basso'] as const) {
      expect(notificationSoundPresetArg(preset)).toBe(preset)
    }
    for (const bad of [undefined, null, '', 'Glass', '../glass.wav', 'beep', 42, {}]) {
      expect(() => notificationSoundPresetArg(bad)).toThrow()
    }
  })
})

describe('optionalNotificationSoundScenarioArg', () => {
  it('accepts null/undefined and valid scenarios, rejecting arbitrary values', () => {
    expect(optionalNotificationSoundScenarioArg(null)).toBeUndefined()
    expect(optionalNotificationSoundScenarioArg(undefined)).toBeUndefined()
    for (const scenario of ['approval', 'turnEnded', 'bot', 'subtask', 'error'] as const) {
      expect(optionalNotificationSoundScenarioArg(scenario)).toBe(scenario)
    }
    for (const bad of ['', 'Approval', '../approval', 'other', 42, {}]) {
      expect(() => optionalNotificationSoundScenarioArg(bad)).toThrow()
    }
  })
})

describe('isValidBrowserSessionId', () => {
  it('accepts persisted session ids up to 256 chars and draft keys up to 4096 chars (#4907)', () => {
    expect(isValidBrowserSessionId('s_01abc')).toBe(true)
    expect(isValidBrowserSessionId('a'.repeat(256))).toBe(true)
    expect(isValidBrowserSessionId('a'.repeat(257))).toBe(false)

    const longDraft = `new-session:/${'segment/'.repeat(50)}repo`
    expect(longDraft.length).toBeGreaterThan(256)
    expect(isValidBrowserSessionId(longDraft)).toBe(true)
    expect(isValidBrowserSessionId(`new-session:${'x'.repeat(4_084)}`)).toBe(true)
    expect(isValidBrowserSessionId(`new-session:${'x'.repeat(4_085)}`)).toBe(false)

    for (const bad of ['', null, undefined, 123, 'new-session:/bad\0path', 's\0id']) {
      expect(isValidBrowserSessionId(bad)).toBe(false)
    }
  })
})

describe('openSessionBrowserLink', () => {
  it('preserves the browser binding when opening links from a remote session', async () => {
    const browserViews = { isReadOnly: () => false, openLink: vi.fn() }
    const externalBrowser = {
      engineOf: vi.fn(() => 'builtin'),
      setSessionEngine: () => ({ engine: 'extension' }),
      openLink: vi.fn(async () => true),
    }
    const onLocalBrowserBound = vi.fn()
    registerIpcHandlers({
      browserViews,
      externalBrowser,
      browserSessionHostOf: (id: string) => (id === 'remote' ? 'host' : null),
      onLocalBrowserBound,
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const event = eventFrom(new FakeContents())
    const url = 'https://example.com/docs'
    const open = (id: string) => ipcHandlers.get('browser:open-link')!(event, id, url)

    expect(await open('remote')).toBe('builtin')
    expect(browserViews.openLink).toHaveBeenCalledWith('remote', url)
    externalBrowser.engineOf.mockReturnValue('extension')
    expect(await open('remote')).toBe('external')
    expect(externalBrowser.openLink).toHaveBeenCalledWith('remote', url)
    expect(onLocalBrowserBound).not.toHaveBeenCalled()

    expect(await open('local')).toBe('external')
    expect(onLocalBrowserBound).toHaveBeenCalledExactlyOnceWith('local')
    await ipcHandlers.get('browser:set-session-engine')!(event, 'remote', 'extension')
    expect(onLocalBrowserBound).toHaveBeenLastCalledWith('remote')
  })

  it('routes built-in, connected external, offline external fallback, read-only, and invalid URLs (#4976)', async () => {
    const builtinOpen = vi.fn()
    const externalOpen = vi.fn(async () => true)
    const systemOpen = vi.fn(async () => {})

    // Built-in engine delegates to BrowserViews.openLink.
    await expect(
      openSessionBrowserLink('s1', 'https://example.com/a', {
        browserViews: { isReadOnly: () => false, openLink: builtinOpen },
        externalBrowser: { engineOf: () => 'builtin', openLink: externalOpen },
        openExternal: systemOpen,
      }),
    ).resolves.toBe('builtin')
    expect(builtinOpen).toHaveBeenCalledWith('s1', 'https://example.com/a')
    expect(externalOpen).not.toHaveBeenCalled()
    expect(systemOpen).not.toHaveBeenCalled()

    builtinOpen.mockClear()

    // Connected Desktop extension or Chrome direct opens in the external browser.
    await expect(
      openSessionBrowserLink('s2', 'https://example.com/b', {
        browserViews: { isReadOnly: () => false, openLink: builtinOpen },
        externalBrowser: { engineOf: () => 'extension', openLink: externalOpen },
        openExternal: systemOpen,
      }),
    ).resolves.toBe('external')
    expect(externalOpen).toHaveBeenCalledWith('s2', 'https://example.com/b')
    expect(builtinOpen).not.toHaveBeenCalled()
    expect(systemOpen).not.toHaveBeenCalled()

    externalOpen.mockReset().mockResolvedValue(false)

    // Offline external browser cleanly falls back to the system browser instead of a hidden built-in view.
    await expect(
      openSessionBrowserLink('s3', 'http://localhost:5173', {
        browserViews: { isReadOnly: () => false, openLink: builtinOpen },
        externalBrowser: { engineOf: () => 'autoconnect', openLink: externalOpen },
        openExternal: systemOpen,
      }),
    ).resolves.toBe('system')
    expect(externalOpen).toHaveBeenCalledWith('s3', 'http://localhost:5173/')
    expect(systemOpen).toHaveBeenCalledWith('http://localhost:5173/')
    expect(builtinOpen).not.toHaveBeenCalled()

    externalOpen.mockClear()
    systemOpen.mockClear()

    // Read-only Bot work sessions ignore browser:open-link without touching built-in or external drivers.
    await expect(
      openSessionBrowserLink('bot-ro', 'https://example.com', {
        browserViews: { isReadOnly: () => true, openLink: builtinOpen },
        externalBrowser: { engineOf: () => 'extension', openLink: externalOpen },
        openExternal: systemOpen,
      }),
    ).resolves.toBe('ignored')
    expect(builtinOpen).not.toHaveBeenCalled()
    expect(externalOpen).not.toHaveBeenCalled()
    expect(systemOpen).not.toHaveBeenCalled()

    // Non-http(s) URLs are rejected before touching any driver or shell.openExternal.
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings']) {
      await expect(
        openSessionBrowserLink('s4', bad, {
          browserViews: { isReadOnly: () => false, openLink: builtinOpen },
          externalBrowser: { engineOf: () => 'extension', openLink: externalOpen },
          openExternal: systemOpen,
        }),
      ).rejects.toThrow(/http or https/)
    }
    expect(externalOpen).not.toHaveBeenCalled()
    expect(systemOpen).not.toHaveBeenCalled()
  })

  it('resolves only regular files strictly inside a local Bot workspace for Save As', async () => {
    const { mkdir, mkdtemp, realpath, rm, symlink, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { resolveLocalBotWorkspaceFile } = await import('./bot-export')

    const userData = await mkdtemp(join(tmpdir(), 'kettu-bot-save-'))
    const botId = 'bot-aabbcc112233'
    const workspace = join(userData, 'bots', botId, 'workspace')
    const outside = join(userData, 'outside')
    try {
      await mkdir(join(workspace, 'notes', 'sub'), { recursive: true })
      await mkdir(outside, { recursive: true })
      const target = join(workspace, 'notes', 'sub', 'diagram.png')
      await writeFile(target, Buffer.from([1, 2, 3, 4]))
      const secret = join(outside, 'secret.txt')
      await writeFile(secret, 'secret', 'utf8')
      await symlink(secret, join(workspace, 'escape.txt'))

      const resolved = await resolveLocalBotWorkspaceFile(userData, botId, 'notes/sub/diagram.png')
      expect(resolved).toEqual({
        targetReal: await realpath(target),
        fileName: 'diagram.png',
      })

      await expect(
        resolveLocalBotWorkspaceFile(userData, '../evil', 'notes/sub/diagram.png'),
      ).rejects.toThrow(/botId/i)
      await expect(resolveLocalBotWorkspaceFile(userData, botId, '../bot.json')).rejects.toThrow(
        /\.\./,
      )
      await expect(resolveLocalBotWorkspaceFile(userData, botId, '/etc/passwd')).rejects.toThrow(
        /relative/i,
      )
      await expect(resolveLocalBotWorkspaceFile(userData, botId, 'notes/sub')).rejects.toThrow(
        /not a file/i,
      )
      await expect(resolveLocalBotWorkspaceFile(userData, botId, 'escape.txt')).rejects.toThrow(
        /symlink/i,
      )
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })

  it('normalizes Windows URL-style drive paths in absolutePath for Show in Explorer while keeping POSIX untouched', () => {
    expect(absolutePath('/C:/Users/Administrator/.gemini/rules/AGENTS.md', 'win32')).toBe(
      'C:\\Users\\Administrator\\.gemini\\rules\\AGENTS.md',
    )
    expect(absolutePath('/c%3A/Users/Administrator/My%20Docs/notes.md', 'win32')).toBe(
      'C:\\Users\\Administrator\\My Docs\\notes.md',
    )
    expect(absolutePath('/C:/literal/posix.md', 'darwin')).toBe('/C:/literal/posix.md')
    expect(absolutePath('/C:/literal/linux.md', 'linux')).toBe('/C:/literal/linux.md')
    expect(() => absolutePath('/C:/Users/Administrator/bad%00.md', 'win32')).toThrow(/NUL/i)
    expect(() => absolutePath('relative\\file.md', 'win32')).toThrow(/absolute/i)
  })
})

describe('openSshConfigFile', () => {
  it('routes ssh-vault:open-config through openLocalFile and refuses executables, .app bundles, symlinks to executables, and UNC paths without showItemInFolder fallback', async () => {
    const { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } =
      await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const dir = await mkdtemp(join(tmpdir(), 'kettu-ssh-open-cfg-'))
    try {
      const configFile = join(dir, 'config')
      const execScript = join(dir, 'run.sh')
      const execBitFile = join(dir, 'config-exec')
      const appBundle = join(dir, 'Calculator.app')
      const symlinkToExec = join(dir, 'config-link')
      await writeFile(configFile, 'Host demo\n  HostName 127.0.0.1\n', {
        encoding: 'utf8',
        mode: 0o644,
      })
      await writeFile(execScript, '#!/bin/sh\necho pwn\n', { encoding: 'utf8', mode: 0o755 })
      await writeFile(execBitFile, 'Host x\n', { encoding: 'utf8', mode: 0o755 })
      await chmod(execScript, 0o755)
      await chmod(execBitFile, 0o755)
      await mkdir(appBundle)
      await symlink(execScript, symlinkToExec)

      const openPath = vi.fn(async () => '')
      const showItemInFolder = vi.fn()

      // Valid non-executable config opens via openLocalFile -> openPath.
      await openSshConfigFile({ configFileFor: async () => configFile }, 'srv-ok', {
        openPath,
        showItemInFolder,
      })
      expect(openPath).toHaveBeenCalledTimes(1)
      expect(openPath).toHaveBeenCalledWith(await realpath(configFile))
      expect(showItemInFolder).not.toHaveBeenCalled()

      // Only when openLocalFile security checks pass and the OS has no default app does
      // showItemInFolder reveal the verified file.
      openPath.mockResolvedValueOnce('No application set')
      await openSshConfigFile({ configFileFor: async () => configFile }, 'srv-ok', {
        openPath,
        showItemInFolder,
      })
      expect(showItemInFolder).toHaveBeenCalledTimes(1)
      expect(showItemInFolder).toHaveBeenCalledWith(await realpath(configFile))

      openPath.mockClear()
      showItemInFolder.mockClear()

      // Security rejections from openLocalFile or configFileFor must never invoke openPath
      // or fall back to showItemInFolder.
      const blockedTargets = [
        execScript,
        ...(process.platform === 'win32' ? [] : [execBitFile]),
        appBundle,
        symlinkToExec,
        '\\\\attacker\\share\\payload.exe',
      ]
      for (const bad of blockedTargets) {
        await expect(
          openSshConfigFile({ configFileFor: async () => bad }, 'srv-bad', {
            openPath,
            showItemInFolder,
          }),
        ).rejects.toThrow()
      }
      await expect(
        openSshConfigFile(
          {
            configFileFor: async () => {
              throw new Error('Refused to open untrusted SSH config file.')
            },
          },
          'srv-poison',
          { openPath, showItemInFolder },
        ),
      ).rejects.toThrow(/untrusted SSH config/i)

      expect(openPath).not.toHaveBeenCalled()
      expect(showItemInFolder).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('localized native file dialog filter names and file-access fallback', () => {
  it('localizes dialog filter names for IPC and theme dialogs in en and zh-CN', async () => {
    const contents = new FakeContents()
    windows.set(contents, { isDestroyed: () => false })
    watch(contents)
    registerIpcHandlers({
      settings: { get: () => ({ cloud: { enabled: true } }) },
      remoteHost: { startFileTransfer: vi.fn(() => true) },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const event = eventFrom(contents)
    const themeStore = {
      add: vi.fn(),
      buildMergedPackage: vi.fn(async () => ({
        ok: true as const,
        pkg: { theme: { name: 'Ocean' }, files: [{ path: 'theme.json', data: Buffer.from('{}') }] },
      })),
    }

    const extractFilterName = (mock: ReturnType<typeof vi.fn>): string | undefined => {
      const lastCall = mock.mock.calls.at(-1)
      const opts = (lastCall?.[1] ?? lastCall?.[0]) as { filters?: { name: string }[] } | undefined
      return opts?.filters?.[0]?.name
    }

    try {
      for (const [lng, expected] of [
        [
          'en',
          {
            mcpb: 'MCP Bundle',
            extension: 'Extensions (.zip, .json, .yaml, .mcpb)',
            publishZip: 'Archive (.zip)',
            zipArchive: 'ZIP Archive',
            theme: 'Theme',
            themePkg: 'Theme Package (.zip)',
          },
        ],
        [
          'zh-CN',
          {
            mcpb: 'MCP 包',
            extension: '扩展文件（.zip / .json / .yaml / .mcpb）',
            publishZip: '压缩包（.zip）',
            zipArchive: 'ZIP 压缩包',
            theme: '主题',
            themePkg: '主题包（.zip）',
          },
        ],
      ] as const) {
        setLocale(lng)
        showOpenDialogMock.mockClear()
        showSaveDialogMock.mockClear()

        await ipcHandlers.get('dialog:choose-mcpb-file')!(event)
        expect(extractFilterName(showOpenDialogMock)).toBe(expected.mcpb)

        await ipcHandlers.get('dialog:choose-extension-file')!(event)
        expect(extractFilterName(showOpenDialogMock)).toBe(expected.extension)

        await ipcHandlers.get('dialog:choose-publish-zip')!(event)
        expect(extractFilterName(showOpenDialogMock)).toBe(expected.publishZip)

        await ipcHandlers.get('remote:download-archive')!(event, {
          hostId: 'h-1',
          paths: ['/tmp/dir'],
        })
        expect(extractFilterName(showSaveDialogMock)).toBe(expected.zipArchive)

        await installThemeFile(themeStore as never, null)
        expect(extractFilterName(showOpenDialogMock)).toBe(expected.theme)

        await exportThemePackage(themeStore as never, null, {
          id: 'ocean',
          format: 'zip',
          metadata: { name: 'Ocean' },
        })
        expect(extractFilterName(showSaveDialogMock)).toBe(expected.themePkg)
      }
    } finally {
      setLocale('en')
    }
  })

  it('localizes pickAndCopyFile non-macOS error in en and zh-CN', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    try {
      setLocale('en')
      expect(
        await pickAndCopyFile({
          sessionId: 's-1',
          defaultPath: '/tmp/a.txt',
          userDataPath: '/tmp',
        }),
      ).toEqual({ error: 'Only available on macOS.' })

      setLocale('zh-CN')
      expect(
        await pickAndCopyFile({
          sessionId: 's-1',
          defaultPath: '/tmp/a.txt',
          userDataPath: '/tmp',
        }),
      ).toEqual({ error: '仅在 macOS 上可用。' })
    } finally {
      setLocale('en')
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })
})

describe('browser dialog IPC validation (#7241)', () => {
  it('validates positive integer dialog ids and bounded optional prompt text', () => {
    expect(browserDialogId(1)).toBe(1)
    expect(browserDialogId(42)).toBe(42)
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined]) {
      expect(() => browserDialogId(bad)).toThrow(/positive integer/i)
    }

    expect(browserDialogPromptText(null)).toBeUndefined()
    expect(browserDialogPromptText(undefined)).toBeUndefined()
    expect(browserDialogPromptText('')).toBe('')
    expect(browserDialogPromptText('hello')).toBe('hello')
    expect(browserDialogPromptText('a'.repeat(10_000))).toBe('a'.repeat(10_000))
    for (const bad of [123, true, {}, [], 'a'.repeat(10_001)]) {
      expect(() => browserDialogPromptText(bad)).toThrow(/browser dialog prompt/i)
    }

    expect(browserCertErrorId(1)).toBe(1)
    expect(browserCertErrorId(99)).toBe(99)
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined]) {
      expect(() => browserCertErrorId(bad)).toThrow(/positive integer/i)
    }
  })
})

describe('chooseProgramDialogOptions (#7495)', () => {
  it('allows .cjs/.js/.mjs and an All Files fallback on Windows for agent programs', () => {
    const agentOpts = chooseProgramDialogOptions('Choose Agent Program', 'win32', {
      allowNodeScripts: true,
    })
    expect(agentOpts.properties).toEqual(['openFile', 'dontAddToRecent'])
    expect(agentOpts.filters).toHaveLength(2)
    expect(agentOpts.filters?.[0]?.extensions).toEqual([
      'exe',
      'cmd',
      'bat',
      'com',
      'cjs',
      'js',
      'mjs',
    ])
    expect(agentOpts.filters?.[1]?.extensions).toEqual(['*'])
  })

  it('keeps shell picker filters restricted to native Windows program extensions', () => {
    const shellOpts = chooseProgramDialogOptions('Choose Shell', 'win32')
    expect(shellOpts.filters).toHaveLength(1)
    expect(shellOpts.filters?.[0]?.extensions).toEqual(['exe', 'cmd', 'bat', 'com'])
  })

  it('omits extension filters on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const opts = chooseProgramDialogOptions('Choose Agent Program', platform, {
        allowNodeScripts: true,
      })
      expect(opts.filters).toBeUndefined()
      expect(opts.properties).toEqual(['openFile', 'dontAddToRecent'])
    }
  })
})

describe('outbound device key recovery', () => {
  function recoveryWindow(page: FakeContents, isFocused = () => true) {
    watch(page)
    const window = Object.assign(new EventEmitter(), {
      webContents: page,
      isDestroyed: () => false,
      isFocused,
    })
    windows.set(page, window)
    return window
  }

  async function savedHost(n: number, name: string) {
    const bytes = Buffer.alloc(32, n)
    return {
      id: await deviceId(bytes),
      publicKey: bytes.toString('base64'),
      name,
      platform: 'linux',
      version: '1',
      deviceName: 'Test',
      addresses: [],
      addedAt: 1,
      lastOnlineAt: null,
    }
  }

  async function previewFor(hosts: unknown[]) {
    const dir = await tempFolder('key-preview-')
    await mkdir(join(dir, 'remote'))
    await writeFile(join(dir, 'remote', 'hosts.json'), JSON.stringify({ version: 1, hosts }))
    const page = new FakeContents()
    recoveryWindow(page)
    let account: string | null = null
    registerIpcHandlers({
      account: { signedIn: () => (account === null ? null : { id: account }) },
      settings: { dataPath: dir },
      remoteHost: { recoverDeviceKey: async () => new DeviceKeyDecryptionError('sealed') },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const retry = ipcHandlers.get('hosts:retry-device-key')!
    await ipcHandlers.get('hosts:set-device-key-view')!(eventFrom(page), true)
    return async (current: string | null) => {
      account = current
      return retry(eventFrom(page), true)
    }
  }

  it('lists a previously signed-in host by its local name while signed out', async () => {
    const preview = await previewFor([
      { ...(await savedHost(1, 'Desktop')), displayName: 'Studio', account: 'alice' },
    ])
    expect(await preview(null)).toMatchObject({ names: ['Studio'], incomplete: false })
  })

  it('warns without naming folded hosts and refreshes the list after account switches', async () => {
    const preview = await previewFor([
      { ...(await savedHost(1, 'Office')), account: 'alice' },
      { ...(await savedHost(2, 'Lab')), otherAccount: 'bob' },
      { ...(await savedHost(3, 'Retired')), removed: true, account: 'bob' },
    ])
    expect(await preview('alice')).toMatchObject({ names: ['Office', 'Lab'], incomplete: false })
    expect(await preview('carol')).toMatchObject({ names: ['Lab'], incomplete: true })
    expect(await preview('bob')).toMatchObject({ names: [], incomplete: true })
    expect(await preview(null)).toMatchObject({ names: ['Office', 'Lab'], incomplete: false })
  })

  it('keeps only visible names when saved rows are damaged or superseded', async () => {
    const old = await savedHost(1, 'Former name')
    const preview = await previewFor([
      old,
      { ...old, name: 'Private', account: 'bob' },
      { ...(await savedHost(2, 'Gone')), removed: true },
      { ...(await savedHost(3, 'Damaged')), id: '0'.repeat(32) },
      { name: 'Partial' },
      await savedHost(4, 'Shared'),
    ])
    expect(await preview('alice')).toMatchObject({ names: ['Shared'], incomplete: true })
    expect(await preview(null)).toMatchObject({ names: ['Private', 'Shared'], incomplete: true })
  })

  it('rejects direct recovery calls outside the local computer settings view', async () => {
    const page = new FakeContents()
    recoveryWindow(page)
    const recoverDeviceKey = vi.fn(async () => new DeviceKeyDecryptionError('sealed'))
    const dir = await tempFolder('key-view-')
    registerIpcHandlers({
      account: { signedIn: () => null },
      settings: { dataPath: dir },
      remoteHost: { recoverDeviceKey },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    const retry = ipcHandlers.get('hosts:retry-device-key')!
    const answer = ipcHandlers.get('hosts:answer-device-key-reset')!
    const event = eventFrom(page)
    await expect(retry(event, true)).rejects.toThrow('Recovery unavailable')
    const show = ipcHandlers.get('hosts:set-device-key-view')!
    await show(event, true)
    const { approvalId } = (await retry(event, true)) as DeviceKeyPrompt
    await show(event, false)
    await expect(retry(event, false)).rejects.toThrow('Recovery unavailable')
    const confirm = () => answer(event, { approvalId, approve: true })
    await expect(confirm()).rejects.toThrow('Recovery unavailable')
    await show(event, true)
    expect(await confirm()).toBe('failed')
    expect(recoverDeviceKey).toHaveBeenCalledTimes(1)
  })

  it('revokes a reset on blur even after the same window regains focus', async () => {
    const page = new FakeContents()
    let focused = true
    const window = recoveryWindow(page, () => focused)
    const event = eventFrom(page)
    let writes = 0
    const recoverDeviceKey = async (active: () => boolean, approved?: DeviceKeyDecryptionError) => {
      if (!approved) return new DeviceKeyDecryptionError('sealed')
      if (!active()) return 'failed'
      writes++
      return 'reset'
    }
    registerIpcHandlers({
      account: { signedIn: () => null },
      settings: { dataPath: await tempFolder('key-focus-') },
      remoteHost: { recoverDeviceKey },
    } as unknown as Parameters<typeof registerIpcHandlers>[0])
    await ipcHandlers.get('hosts:set-device-key-view')!(event, true)
    const prepare = async () =>
      (await ipcHandlers.get('hosts:retry-device-key')!(event, true)) as DeviceKeyPrompt
    const approve = ({ approvalId }: DeviceKeyPrompt) =>
      ipcHandlers.get('hosts:answer-device-key-reset')!(event, { approvalId, approve: true })
    const old = await prepare()
    focused = false
    window.emit('blur')
    focused = true
    window.emit('focus')
    expect(await approve(old)).toBe('failed')
    expect(writes).toBe(0)
    expect(await approve(await prepare())).toBe('reset')
    expect(writes).toBe(1)
  })

  it('requires the current local window and consumes only its own approval once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'key-confirm-'))
    try {
      const contents = new FakeContents()
      const other = new FakeContents()
      let focused = true
      for (const page of [contents, other]) recoveryWindow(page, () => focused)
      let account = 'alice'
      let writes = 0
      const recoverDeviceKey = vi.fn(
        async (active: () => boolean, approved?: DeviceKeyDecryptionError) => {
          if (!active()) return 'failed'
          if (!approved) return new DeviceKeyDecryptionError('sealed')
          writes++
          return 'reset'
        },
      )
      const remoteHost = { recoverDeviceKey, daemonEpoch: 1 }
      registerIpcHandlers({
        account: { signedIn: () => ({ id: account }) },
        settings: { dataPath: dir },
        remoteHost,
      } as unknown as Parameters<typeof registerIpcHandlers>[0])
      const retry = ipcHandlers.get('hosts:retry-device-key')!
      const answer = ipcHandlers.get('hosts:answer-device-key-reset')!
      const event = eventFrom(contents)
      const show = ipcHandlers.get('hosts:set-device-key-view')!
      await show(event, true)
      await show(eventFrom(other), true)
      const prepare = async () => (await retry(event, true)) as DeviceKeyPrompt
      const decide = (approvalId: string, approve: boolean, page = contents) =>
        answer(eventFrom(page), { approvalId, approve })
      const web = new FakeContents()
      web.mainFrame.url = 'https://example.com/'
      await expect(retry(eventFrom(web), true)).rejects.toThrow('untrusted')
      await expect(decide('a'.repeat(43), true, web)).rejects.toThrow('untrusted')
      await expect(retry(event, { hostId: 'other', prepare: true })).rejects.toThrow()
      await expect(retry({ ...event, senderFrame: null }, true)).rejects.toThrow('untrusted')
      focused = false
      await expect(retry(event, true)).rejects.toThrow()
      focused = true
      expect(recoverDeviceKey).not.toHaveBeenCalled()
      await mkdir(join(dir, 'remote'))
      const path = join(dir, 'remote', 'hosts.json')
      await writeFile(path, '{')
      const first = await prepare()
      expect(first.incomplete).toBe(true)
      await decide(first.approvalId, false)
      await decide(first.approvalId, true)
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          hosts: [
            { ...(await savedHost(1, 'Office')), account: 'alice' },
            { ...(await savedHost(2, 'Private')), account: 'bob' },
            { ...(await savedHost(3, 'Hidden')), otherAccount: 'alice' },
            {},
          ],
        }),
      )
      const next = await prepare()
      expect(next.names).toEqual(['Office'])
      expect(next.incomplete).toBe(true)
      await decide(next.approvalId, true, other)
      account = 'bob'
      await decide(next.approvalId, true)
      account = 'alice'
      const expired = await prepare()
      const now = vi.spyOn(Date, 'now').mockReturnValue(expired.expiresAt)
      try {
        expect(await decide(expired.approvalId, true)).toBe('failed')
      } finally {
        now.mockRestore()
      }
      const stale = await prepare()
      remoteHost.daemonEpoch++
      expect(await decide(stale.approvalId, true)).toBe('failed')
      const blurred = await prepare()
      focused = false
      await expect(decide(blurred.approvalId, true)).rejects.toThrow('Recovery unavailable')
      focused = true
      const last = await prepare()
      const frame = contents.addFrame()
      const heldRetry = retry(event, true)
      const heldApproval = decide(last.approvalId, true)
      contents.commit(frame, ARTIFACT)
      await expect(heldRetry).rejects.toThrow('Recovery unavailable')
      await expect(heldApproval).rejects.toThrow('Recovery unavailable')
      expect(writes).toBe(0)
      await Promise.all([decide(last.approvalId, true), decide(last.approvalId, true)])
      expect(writes).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('restart IPC boundaries', () => {
  it('allows tray:restart only from the tray panel and keeps app:restart restricted to main windows', () => {
    const panelContents = new FakeContents()
    panelContents.mainFrame.url = 'http://localhost:5173/tray.html'
    const panelWindow = {}
    windows.set(panelContents, panelWindow)
    markPanel(panelWindow as unknown as Electron.BrowserWindow)

    const otherContents = new FakeContents()
    otherContents.id = 2

    expect(mayUse(eventFrom(panelContents), 'tray:restart')).toBe(true)
    expect(mayUse(eventFrom(panelContents), 'app:restart')).toBe(false)
    expect(mayUse(eventFrom(otherContents), 'app:restart')).toBe(true)

    const restart = vi.fn()
    registerTrayIpc(
      {
        owns: (sender: unknown) => sender === panelContents,
        open: vi.fn(),
        restart,
        quit: vi.fn(),
        hide: vi.fn(),
        resize: vi.fn(),
        switchTile: vi.fn(),
        saveWidgets: vi.fn(),
        limitsDue: vi.fn(() => []),
      } as unknown as Parameters<typeof registerTrayIpc>[0],
      { snapshot: vi.fn(() => []) } as unknown as Parameters<typeof registerTrayIpc>[1],
    )

    const trayRestartListener = ipcListeners.get('tray:restart')
    expect(trayRestartListener).toBeTypeOf('function')
    trayRestartListener?.(eventFrom(otherContents))
    expect(restart).not.toHaveBeenCalled()
    trayRestartListener?.(eventFrom(panelContents))
    expect(restart).toHaveBeenCalledTimes(1)
  })
})

it.each(['remote:check-firewall', 'remote:allow-firewall', 'remote:open-firewall'])(
  'rejects arguments to %s',
  async (channel) => {
    const contents = new FakeContents()
    watch(contents)
    registerIpcHandlers({} as Parameters<typeof registerIpcHandlers>[0])
    const handler = ipcHandlers.get(channel)
    expect(handler).toBeDefined()
    await expect(handler!(eventFrom(contents), 'other.exe')).rejects.toThrow()
  },
)
