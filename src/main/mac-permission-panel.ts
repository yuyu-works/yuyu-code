import { join } from 'node:path'
import {
  app,
  ipcMain,
  nativeTheme,
  screen,
  systemPreferences,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import {
  PERMISSION_CHANNELS as channels,
  type PermissionPanelState,
} from '@shared/computer-overlay'
import type { RemoteDesktopPermissionKind } from '@shared/remote-desktop'
import { shownReduceMotion } from '@shared/settings'
import { macPermissionFlow, type MacPermission } from '@shared/yuyu/mac-permissions'
import { mayRecordScreen, screenRecording, requestComputerPermission } from './computer-use'
import { fullDiskAccessStatus, openFullDiskAccessSettings, startYuyuAppDrag } from './file-access'
import { locale } from './i18n'
import { liveContents } from './live-contents'
import { createLogger } from './log'
import {
  dockPermission,
  ownsPermissionFrame,
  PermissionFlow,
  requestedPermissions,
  type Grants,
} from './mac-permission-flow'
import { watchSettings, type SettingsWindow } from './mac-settings-watch'
import type { RemoteDesktopHostService } from './remote-desktop/host-service'
import type { SettingsStore } from './settings'
import { loadRenderer, rendererPage } from './renderer'
import { createOverlayWindow, currentWindow } from './window'

const log = createLogger('mac-permission-panel')
type RemoteRequest = (kind: RemoteDesktopPermissionKind, active?: () => boolean) => Promise<void>
interface Request {
  permission: MacPermission
  both: boolean
  remote?: RemoteRequest
  enabled?: () => boolean
}

let panel: PermissionPanel | undefined
let fallback: Request | undefined
let canControl = () => false
let panelDesktop: () => RemoteDesktopHostService | null = () => null
let reduceMotion = () => false
let refreshScreen: () => Promise<void>

export function permissionHandlers(
  settings: SettingsStore,
  desktop: () => RemoteDesktopHostService | null,
) {
  panelDesktop = desktop
  canControl = () => {
    const file = settings.get()
    if (!file.remote.enabled || !file.remoteDesktop.enabled) return false
    const status = desktop()?.getStatus()
    return Boolean(
      status?.enabled &&
      status.permissionsReady &&
      status.permissions.screenRecording &&
      status.permissions.accessibility,
    )
  }
  configurePermissionPanel(
    () => shownReduceMotion(settings.get().appearance) === 'always',
    async () => desktop()?.screenPermissionGranted(),
  )
  return {
    hasScreenRecording: mayRecordScreen,
    hasAccessibility: () => systemPreferences.isTrustedAccessibilityClient(false),
    guidePermission: guideRemotePermission,
  }
}

function configurePermissionPanel(reduced: () => boolean, refresh: () => Promise<void>): void {
  if (process.platform !== 'darwin') return
  reduceMotion = reduced
  refreshScreen = refresh
  app.on('will-quit', () => {
    fallback = undefined
    panel?.close()
  })
  const own = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    ownsPermissionFrame(panel?.contents() ?? null, event, rendererPage)
  ipcMain.on(channels.close, (event) => {
    if (own(event)) panel?.close()
  })
  ipcMain.on(channels.height, (event, height: unknown) => {
    if (
      own(event) &&
      typeof height === 'number' &&
      Number.isFinite(height) &&
      height >= 32 &&
      height <= 512
    )
      panel?.resize(Math.ceil(height))
  })
  ipcMain.handle(channels.drag, (event) => {
    if (!own(event)) return false
    return panel?.drag() ?? false
  })
}

function guideRemotePermission(
  first: RemoteDesktopPermissionKind,
  remote: RemoteRequest,
  enabled: () => boolean,
): Promise<void> {
  return requestMacPermission({
    permission: first === 'screenRecording' ? 'screen-recording' : 'accessibility',
    both: true,
    remote,
    enabled,
  })
}

async function openPane(
  request: Request,
  kind: MacPermission,
  direct: boolean,
  current: () => boolean,
  grants?: Grants,
): Promise<void> {
  const active = () => current() && request.enabled?.() !== false
  if (!active()) return
  if (kind === 'full-disk-access') return openFullDiskAccessSettings()
  if (request.remote && !direct)
    return request.remote(kind === 'screen-recording' ? 'screenRecording' : 'accessibility', active)
  return requestComputerPermission(kind, {
    direct,
    active,
    ...(grants && { checked: grants[kind] }),
  })
}

async function check(request: Request): Promise<Grants> {
  const grants: Grants = {}
  for (const kind of requestedPermissions(request.permission, request.both)) {
    try {
      if (kind === 'screen-recording') grants[kind] = await screenRecording.fresh()
      else if (kind === 'accessibility')
        grants[kind] = systemPreferences.isTrustedAccessibilityClient(false)
      else {
        const status = await fullDiskAccessStatus()
        if (status !== 'unknown') grants[kind] = status === 'granted'
      }
    } catch {
      // No answer. Leave this step pending.
    }
  }
  return grants
}

async function withoutPanel(request: Request): Promise<void> {
  fallback = request
  try {
    await openPane(request, request.permission, false, () => fallback === request)
  } finally {
    if (fallback === request) fallback = undefined
  }
}

export async function requestMacPermission(request: Request): Promise<void> {
  if (process.platform !== 'darwin') return
  fallback = undefined
  try {
    panel ??= new PermissionPanel()
  } catch (error) {
    log.error('Could not create the permission panel', error)
    return withoutPanel(request)
  }
  return panel.start(request)
}

class PermissionPanel {
  private readonly version = process.getSystemVersion()
  private readonly window: BrowserWindow
  private readonly ready: Promise<void>
  private firstHeight?: () => void
  private dragEnd?: () => void
  private loaded = false
  private height = 0
  private request?: Request
  private desktop: RemoteDesktopHostService | null = null
  private flow?: PermissionFlow
  private target: BrowserWindow | null = null
  private sampledAt = 0
  private settings: SettingsWindow = { visibility: 'unknown' }
  private stopWatch?: () => void
  private timer?: ReturnType<typeof setInterval>
  private checking = false
  private lastCheck = 0
  private lastDraw = ''
  private opening = true
  private closed = false

  constructor() {
    const win = (this.window = createOverlayWindow({
      width: 484,
      height: 64,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      type: 'panel',
      alwaysOnTop: true,
      acceptFirstMouse: true,
      focusable: true,
      skipTaskbar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/computer-overlay.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        additionalArguments: ['--kettu-overlay-part=permission'],
      },
    }))
    win.on('closed', () => this.close())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    })
    // A successful navigation alone does not mean that the instructions can actually render.
    this.ready = new Promise<void>((resolve, reject) => {
      win.webContents.on('render-process-gone', () => {
        if (this.firstHeight) reject(new Error('Permission panel failed to load'))
        else this.close()
      })
      const timeout = setTimeout(() => reject(new Error('Permission panel did not render')), 5000)
      this.firstHeight = () => {
        clearTimeout(timeout)
        resolve()
      }
      void loadRenderer(win, 'computer-overlay', 'permission')
        .then(() => {
          this.loaded = true
          this.draw()
        })
        .catch(reject)
    })
  }

  contents() {
    return liveContents(this.window)
  }

  resize(height: number): void {
    this.height = height
    this.firstHeight?.()
    this.firstHeight = undefined
    this.position()
  }

  async drag(): Promise<boolean> {
    const state = this.flow?.state
    const contents = this.contents()
    if (!contents || !this.window.isVisible() || this.dragEnd || state?.stage !== 'guide')
      return false
    if (state.permission !== 'screen-recording' && macPermissionFlow(this.version) !== 'drag')
      return false
    this.flow?.touch(Date.now())
    // startDrag can return before the native drop. Keep the placeholder until mouse-up.
    const { promise, resolve } = Promise.withResolvers<void>()
    const timeout = setTimeout(resolve, 30000)
    this.dragEnd = resolve
    try {
      if (!(await startYuyuAppDrag(contents))) return false
      await promise
      return true
    } finally {
      this.dragEnd = undefined
      clearTimeout(timeout)
    }
  }

  async start(request: Request): Promise<void> {
    if (
      Boolean(this.request?.remote) === Boolean(request.remote) &&
      this.flow?.repeat(request.permission, request.both, Date.now())
    ) {
      const current = this.request
      if (this.flow.state?.stage === 'guide' && !this.opening && current)
        await openPane(current, this.flow.state.permission, true, () => this.request === current)
      return
    }
    const desktop = request.remote ? panelDesktop() : null
    if (desktop !== this.desktop) {
      this.desktop?.setPermissionPanelOpen(false)
      this.desktop = desktop
      desktop?.setPermissionPanelOpen(true)
    }
    this.target = currentWindow()
    this.request = request
    this.flow = undefined
    this.opening = true
    this.draw()
    let grants: Grants
    try {
      ;[grants] = await Promise.all([check(request), this.ready])
    } catch (error) {
      if (this.request !== request) return
      this.close()
      log.error('Permission panel unavailable', error)
      return withoutPanel(request)
    }
    if (this.request !== request) return
    if (request.enabled?.() === false) return this.close()
    if (grants['screen-recording']) this.refreshRecording()
    this.flow = new PermissionFlow(request.permission, request.both, grants, Date.now())
    if (!this.flow.state) return this.close()
    this.stopWatch ??= watchSettings(
      (snapshot) => {
        if (snapshot.released || snapshot.visibility === 'unknown') this.dragEnd?.()
        if (snapshot.visibility === 'closed') return this.close()
        if (
          snapshot.bounds &&
          JSON.stringify(snapshot.bounds) !== JSON.stringify(this.settings.bounds)
        )
          this.flow?.touch(Date.now())
        this.sampledAt = Date.now()
        this.settings = snapshot
        this.position()
      },
      () => !!this.dragEnd,
    )
    this.timer ??= setInterval(() => this.tick(), 150)
    this.position()
    await this.open(request, grants)
  }

  private async open(request: Request, grants?: Grants): Promise<void> {
    const state = this.flow?.state
    if (!state) return
    this.opening = true
    try {
      await openPane(
        request,
        state.permission,
        macPermissionFlow(this.version) === 'drag',
        () => this.request === request,
        grants,
      )
      if (this.request !== request) return
      this.opening = false
      this.lastCheck = 0
      this.draw()
      this.tick()
    } catch (error) {
      if (this.request === request) this.close()
      throw error
    }
  }

  private tick(fresh?: Grants): void {
    const flow = this.flow,
      request = this.request
    if (!flow || !request) return
    if (request.enabled?.() === false) return this.close()
    const now = Date.now()
    const action = flow.tick(now, this.settings.visibility, fresh, this.sampledAt)
    if (action === 'close' || action === 'return') {
      this.close()
      if (
        action === 'return' &&
        this.target &&
        !this.target.isDestroyed() &&
        this.target.isVisible()
      )
        this.target.focus()
      return
    }
    if (action === 'open') {
      void this.open(request, fresh).catch((error: unknown) =>
        log.error('Could not open the next permission', error),
      )
      return
    }
    this.draw()
    if (
      this.opening ||
      this.checking ||
      (action !== 'check' && flow.state?.stage !== 'guide') ||
      now - this.lastCheck < 1500
    )
      return
    this.lastCheck = now
    this.checking = true
    void check(request)
      .then((grants) => {
        if (this.flow !== flow) return
        if (request.enabled?.() === false) return this.close()
        const before = flow.state
        const screenPending =
          before?.next === 'screen-recording' ||
          (action !== 'check' && before?.permission === 'screen-recording')
        if (screenPending && grants['screen-recording']) this.refreshRecording()
        if (action === 'check') this.tick(grants)
        else {
          flow.observe(grants, Date.now())
          this.draw()
        }
      })
      .finally(() => {
        this.checking = false
      })
  }

  private refreshRecording(): void {
    void refreshScreen()
      .catch((error: unknown) => log.error('Could not refresh screen access', error))
      .finally(() => this.draw())
  }

  private draw(): void {
    const request = this.request
    if (!request || this.closed || !this.loaded) return
    const state: PermissionPanelState = {
      ...(this.flow?.state ?? {
        permission: request.permission,
        stage: 'opening',
        index: 1,
        count: 1,
      }),
      ...(this.opening ? { stage: 'opening' } : {}),
      locale: locale(),
      version: this.version,
      dark: nativeTheme.shouldUseDarkColors,
      reduceMotion: reduceMotion(),
      remoteDesktop: !!request.remote && canControl(),
    }
    const key = JSON.stringify(state)
    if (key === this.lastDraw) return
    this.lastDraw = key
    this.contents()?.send(channels.state, state)
  }

  private position(): void {
    if (this.closed || !this.height || !this.flow) return
    const win = this.window
    const { visibility, bounds, sheet } = this.settings
    if (visibility === 'hidden') {
      if (win.isVisible()) win.hide()
      return
    }
    const display = bounds
      ? screen.getDisplayMatching(bounds)
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const rect = dockPermission(display.workArea, bounds ?? null, this.height, sheet)
    if (!rect) {
      if (win.isVisible()) win.hide()
      return
    }
    const old = win.getBounds()
    if (
      rect.x !== old.x ||
      rect.y !== old.y ||
      rect.width !== old.width ||
      rect.height !== old.height
    )
      win.setBounds(rect)
    if (!win.isVisible()) win.showInactive()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (panel === this) panel = undefined
    this.desktop?.setPermissionPanelOpen(false)
    this.desktop = null
    this.request = undefined
    this.flow?.close()
    this.flow = undefined
    this.firstHeight?.()
    this.dragEnd?.()
    this.stopWatch?.()
    clearInterval(this.timer)
    if (!this.window.isDestroyed()) this.window.destroy()
  }
}
