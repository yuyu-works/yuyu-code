import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { HOST_METHODS, type AgentsApi, type HostEvent } from '@shared/agent-host'
import type { AddConfirmation } from '@shared/remote/hosts'
import type { GrantedAttachment } from '@shared/attachments'
import type { AppCommand, YuyuApi, QuitRequest } from '@shared/ipc'
import { isLocale, type Locale } from '@shared/locale'
import { TERMINAL_METHODS, type TerminalEvent, type TerminalsApi } from '@shared/terminal-host'
import { DEVICE_METHODS, type DeviceEvent } from '@shared/device-host'
import { REMOTE_DESKTOP_METHODS, type RemoteDesktopEvent } from '@shared/remote-desktop'
import { hostRequestLimit } from '@shared/host-request-limits'
import type { TeamTasksApi } from '@shared/teams'
import { HOSTED_TEAMS, TEAM_INSTANCES, TEAM_TASKS } from '@shared/yuyu/features'
import { filePaths } from './attachments'
import { HostsClient } from './hosts-client'
import { followSilentHost, hostTransport, invoke, send, subscribe } from './ipc'
import { PortClient, type ClientPort } from './port-client'
import { openRemoteDesktopBinaryViewer, ownClipboard, systemKeys } from './rd-viewer'

const agents = new PortClient<HostEvent>({
  label: 'agent host',
  methods: HOST_METHODS,
  transport: hostTransport('agent-host'),
  lazy: false,
  limitMs: hostRequestLimit,
})

const onSilentHost = followSilentHost()

const requestHost = agents.request.bind(agents) as AgentsApi['request']

const otherHosts = new HostsClient({
  requestPort: () => ipcRenderer.send('host-sessions:connect'),
  onPort: (listener) => {
    ipcRenderer.on('host-sessions:port', (event) => {
      const [port] = event.ports as unknown as ClientPort[]
      if (port) listener(port)
    })
  },
  onEventPort: (listener) => {
    ipcRenderer.on('host-events:port', (event) => {
      const [port] = event.ports as unknown as ClientPort[]
      if (port) listener(port)
    })
  },
  limitMs: hostRequestLimit,
})

const terminals = new PortClient<TerminalEvent>({
  label: 'terminal host',
  methods: TERMINAL_METHODS,
  transport: hostTransport('terminal-host'),
  lazy: true,
})
subscribe('terminals:ready')(() => terminals.connect())
void invoke('terminal-host:running')
  .then((running) => {
    if (running) terminals.connect()
  })
  .catch((error: unknown) => console.warn('Could not read terminal host status', error))

const devices = new PortClient<DeviceEvent>({
  label: 'device host',
  methods: DEVICE_METHODS,
  transport: hostTransport('device-host'),
  lazy: true,
})

const remoteDesktop = new PortClient<RemoteDesktopEvent>({
  label: 'remote desktop',
  methods: REMOTE_DESKTOP_METHODS,
  transport: hostTransport('remote-desktop'),
  lazy: true,
})

// Without a listener, main falls back to a native dialog instead of waiting forever.
const quitListeners = new Set<(request: QuitRequest) => void>()
ipcRenderer.on('app:confirm-quit', (_, request: QuitRequest) => {
  if (quitListeners.size === 0) {
    send('app:confirm-quit-unhandled', request.id)
    return
  }
  for (const listener of quitListeners) listener(request)
  send('app:confirm-quit-shown', request.id)
})

const beforeQuitFlushListeners = new Set<() => Promise<boolean | void> | void>()
ipcRenderer.on('app:flush-before-quit', (_, id: number) => {
  send('app:flush-before-quit-started', id)
  // A slow write must not hide a known failure until main's deadline expires.
  void Promise.all(
    [...beforeQuitFlushListeners].map(async (listener) => {
      if ((await listener()) === false) throw new Error('Pending work was not saved')
    }),
  ).then(
    () => send('app:flush-before-quit-done', id, true),
    () => send('app:flush-before-quit-done', id, false),
  )
})

// A command can arrive before the page subscribes, for example from a notification that
// opened the window; it is held for the first listener.
const commandListeners = new Set<(command: AppCommand) => void>()
let heldCommands: AppCommand[] = []
ipcRenderer.on('app:command', (_, command: AppCommand) => {
  if (commandListeners.size === 0) {
    heldCommands = [...heldCommands.slice(-9), command]
    return
  }
  for (const listener of commandListeners) listener(command)
})

// 缓存最近一次主窗口原生全屏态，避免 did-finish-load 早于页面订阅时丢失初始状态。
const fullScreenListeners = new Set<(fullScreen: boolean) => void>()
let lastFullScreen: boolean | null = null
ipcRenderer.on('window:fullscreen', (_, fullScreen: boolean) => {
  lastFullScreen = Boolean(fullScreen)
  for (const listener of fullScreenListeners) listener(lastFullScreen)
})

// Kept for a listener that subscribes after the load's first report.
const focusListeners = new Set<(focused: boolean) => void>()
let lastFocused: boolean | null = null
ipcRenderer.on('window:focus', (_, focused: boolean) => {
  lastFocused = Boolean(focused)
  for (const listener of focusListeners) listener(lastFocused)
})

const presenceListeners = new Set<(present: boolean) => void>()
let lastPresent: boolean | null = null
ipcRenderer.on('app:presence', (_, present: boolean) => {
  lastPresent = Boolean(present)
  for (const listener of presenceListeners) listener(lastPresent)
})

const onSettingsChanged = subscribe('settings:changed')
const onGlobalShortcutStatusChanged = subscribe('shortcuts:global-status-changed')
const onThemesChanged = subscribe('themes:changed')
const onPowerChanged = subscribe('power:changed')
const onKeyringChanged = subscribe('keyring:changed')

function systemLocale(): Locale {
  const prefix = '--kettu-system-locale='
  const value = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
  return isLocale(value) ? value : 'en'
}
const onUpdateChanged = subscribe('update:changed')
const onBetaChanged = subscribe('update:beta-changed')
const onConfirmQuitResolved = subscribe('app:confirm-quit-resolved')
const onDebugChanged = subscribe('debug:changed')
const onRecordingChanged = subscribe('report:recording-changed')
const onPerfSamplingChanged = subscribe('perf:sampling-changed')
const onPerfRecordingChanged = subscribe('perf:recording-changed')
const onShortcut = subscribe('app:shortcut')
const onAttention = subscribe('app:attention')
const onArtifactBlocked = subscribe('artifact:blocked')
const onArtifactStopped = subscribe('artifact:stopped')
const onArtifactFrameFailed = subscribe('artifact:frame-failed')
const onArtifactNavigated = subscribe('artifact:navigated')
const onArtifactSelected = subscribe('artifact:selected')
const onArtifactPageError = subscribe('artifact:page-error')
const onAccountChanged = subscribe('account:changed')
const onInstancesChanged = subscribe('instances:changed')
const onInstanceSignInFailed = subscribe('instances:sign-in-failed')
const onTeamsChanged = subscribe('teams:changed')
const onTeamTasksChanged = subscribe('team-tasks:changed')
const onTeamTaskRunChanged = subscribe('team-tasks:run-changed')
const onSharingChanged = subscribe('sharing:changed')
const onSshVaultChanged = subscribe('ssh-vault:changed')
const onRemoteChanged = subscribe('remote:changed')
const onRemoteUserForwardsChanged = subscribe('remote:user-forwards-changed')
const onRemoteInboxChanged = subscribe('remote:inbox-changed')
const onRemoteInboxAsks = subscribe('remote:inbox-asks')
const onRemoteTransferEvent = subscribe('remote:transfer-event')
const onConfigSyncChanged = subscribe('config-sync:changed')
const onIslandChanged = subscribe('island:changed')
const onIslandDisplaysChanged = subscribe('island:displays-changed')
const onNativePluginsChanged = subscribe('native-plugins:changed')
const onRemotePairing = subscribe('remote:pairing')
const onRemoteDiscovery = subscribe('remote:discovery')
const onRemoteOffer = subscribe('remote:offer')
const onHostsChanged = subscribe('hosts:changed')
const addListeners = new Set<(request: AddConfirmation) => void>()
ipcRenderer.on('hosts:confirm-add', (_, request: AddConfirmation) => {
  if (!addListeners.size) {
    void invoke('hosts:answer-add', { approvalId: request.approvalId, approve: false }).catch(
      () => {},
    )
    return
  }
  for (const listener of addListeners) listener(request)
})
const onHostPairing = subscribe('hosts:pairing')
const onTwoWayPrompt = subscribe('hosts:two-way-prompt')
const onBrowserState = subscribe('browser:state')
const onBrowserExternalState = subscribe('browser:external-state')
const onBrowserExternalNotice = subscribe('browser:external-notice')
const onBrowserExtensionUpdateChanged = subscribe('browser:extension-update-changed')
const onBrowserOpenExtensionUpdateDialog = subscribe('browser:open-extension-update-dialog')
const onBrowserOpened = subscribe('browser:opened')
const onBrowserAnnotated = subscribe('browser:annotated')
const onBrowserFindResult = subscribe('browser:find-result')
const onBrowserConsoleErrors = subscribe('browser:console-errors')
const onDeviceOpened = subscribe('devices:opened')
const onSiteIcon = subscribe('browser:site-icon')
const onSignInsChanged = subscribe('sign-ins:changed')

const pathOf = (file: File) => webUtils.getPathForFile(file)

// Only a drop, a paste or a file input yields a File with a path, so a page names none itself.
async function fromFiles(files: File[]): Promise<(GrantedAttachment | null)[]> {
  const paths = filePaths(files, pathOf)
  const granted = await invoke(
    'attachments:grant',
    paths.filter((path) => path !== ''),
  )
  let next = 0
  return paths.map((path) => (path === '' ? null : (granted[next++] ?? null)))
}

const api: YuyuApi = {
  platform: process.platform,
  ...(process.platform === 'darwin' && { macVersion: process.getSystemVersion() }),
  client: 'desktop',
  hostPlatform: () => process.platform,
  systemLocale: systemLocale(),
  app: {
    getInfo: () => invoke('app:get-info'),
    userAtWindow: () => invoke('app:user-at-window'),
    defaultBrowser: () => invoke('app:default-browser'),
    dockIconStatus: () => invoke('app:dock-icon-status'),
    bundleIconStatus: () => invoke('app:bundle-icon-status'),
    captureRect: (rect) => invoke('app:capture-rect', rect),
    respondQuit: (id, answer) => invoke('app:respond-quit', id, answer),
    restart: () => invoke('app:restart'),
    onConfirmQuit: (listener) => {
      quitListeners.add(listener)
      return () => {
        quitListeners.delete(listener)
      }
    },
    onConfirmQuitResolved,
    onBeforeQuitFlush: (listener) => {
      beforeQuitFlushListeners.add(listener)
      return () => {
        beforeQuitFlushListeners.delete(listener)
      }
    },
    setPendingFlush: (pending) => send('app:set-pending-flush', pending),
    onCommand: (listener) => {
      commandListeners.add(listener)
      const held = heldCommands
      heldCommands = []
      for (const command of held) listener(command)
      return () => {
        commandListeners.delete(listener)
      }
    },
    onFullScreen: (listener) => {
      fullScreenListeners.add(listener)
      if (lastFullScreen !== null) listener(lastFullScreen)
      return () => {
        fullScreenListeners.delete(listener)
      }
    },
    onWindowFocus: (listener) => {
      focusListeners.add(listener)
      if (lastFocused !== null) listener(lastFocused)
      return () => {
        focusListeners.delete(listener)
      }
    },
    onPresence: (listener) => {
      presenceListeners.add(listener)
      if (lastPresent !== null) listener(lastPresent)
      return () => {
        presenceListeners.delete(listener)
      }
    },
    checkPresence: () => send('app:check-presence'),
    onAttention,
    reportInteractive: () => send('perf:interactive'),
    setUnsaved: (files) => send('app:set-unsaved', files),
    setUnsavedGuards: (names) => send('app:set-unsaved-guards', names),
    setPageVisibility: (hidden) => send('app:page-visibility', Boolean(hidden)),
    syncColorMode: (mode) => send('window:color-mode', mode),
    reportContent: (main, side) => send('window:content', main, side),
    closeWindow: () => send('app:close-window'),
    reloadWindow: () => send('app:reload-window'),
    quitByShortcut: () => send('app:quit-shortcut'),
    onShortcut,
  },
  artifacts: {
    open: (id) => invoke('artifact:open', id),
    close: (url) => invoke('artifact:close', url),
    thumbnail: (id, version, layout) => invoke('artifact:thumbnail', id, version, layout),
    partThumbnail: (id, version, part) => invoke('artifact:part-thumbnail', id, version, part),
    openExternal: (id, version) => invoke('artifact:open-external', id, version),
    reveal: (id, version) => invoke('artifact:reveal', id, version),
    export: (id, version) => invoke('artifact:export', id, version),
    exportAs: (id, version, format, sheet) =>
      invoke('artifact:export-as', id, version, format, sheet ?? null),
    import: (project, kind) => invoke('artifact:import', project, kind),
    onSelected: onArtifactSelected,
    onPageError: onArtifactPageError,
    png: (id, version, page, size, name) => invoke('artifact:png', id, version, page, size, name),
    pageImage: (id, version, page, size) => invoke('artifact:page-image', id, version, page, size),
    onBlocked: onArtifactBlocked,
    onStopped: onArtifactStopped,
    onFrameFailed: onArtifactFrameFailed,
    onNavigated: onArtifactNavigated,
  },
  results: {
    copyFiles: (files) => invoke('result:copy-files', files),
    readyDrag: (file) => invoke('result:ready-drag', file),
    drag: () => invoke('result:drag'),
  },
  genui: {
    openFrame: (html) => invoke('genui:open-frame', html),
    openPluginFrame: (html) => invoke('genui:open-plugin-frame', html),
    closeFrame: (url) => invoke('genui:close-frame', url),
  },
  remote: {
    status: () => invoke('remote:status'),
    pair: () => invoke('remote:pair'),
    closePairing: (codeId) => invoke('remote:pair-close', codeId),
    answerPairing: (codeId, add, name, attempt) =>
      invoke('remote:pair-answer', codeId, add, name, attempt),
    createShortCode: (link, expiresAt) => invoke('remote:short-code-create', link, expiresAt),
    redeemShortCode: (code) => invoke('remote:short-code-redeem', code),
    revokeShortCode: (code) => invoke('remote:short-code-revoke', code),
    pendingDiscovery: () => invoke('remote:discovery-pending'),
    answerDiscovery: (requestId, add, name) =>
      invoke('remote:discovery-answer', requestId, add, name),
    onDiscovery: onRemoteDiscovery,
    // Main tells this computer's user of a device that joined with a system notification.
    onDeviceJoined: () => () => {},
    offer: () => invoke('remote:offer'),
    answerOffer: (clientId, turnOn) => invoke('remote:answer-offer', clientId, turnOn),
    onOffer: onRemoteOffer,
    renameDevice: (id, name) => invoke('remote:rename-device', id, name),
    removeDevice: (id) => invoke('remote:remove-device', id),
    disconnectDevice: (id) => invoke('remote:disconnect-device', id),
    activity: (id) => invoke('remote:activity', id),
    reset: () => invoke('remote:reset'),
    retryDirect: () => invoke('remote:retry-direct'),
    firewall: {
      check: () => invoke('remote:check-firewall'),
      allow: () => invoke('remote:allow-firewall'),
      open: () => invoke('remote:open-firewall'),
    },
    listenChoices: () => invoke('remote:listen-choices'),
    retryRelay: () => invoke('remote:retry-relay'),
    measureRelays: () => invoke('remote:measure-relays'),
    useOwnRelay: (input) => invoke('remote:use-own-relay', input),
    addOwnRelay: (input) => invoke('remote:add-own-relay', input),
    updateOwnRelay: (input) => invoke('remote:update-own-relay', input),
    removeOwnRelay: (id) => invoke('remote:remove-own-relay', id),
    reorderRelays: (order) => invoke('remote:reorder-relays', order),
    setRelayMode: (mode) => invoke('remote:set-relay-mode', mode),
    userForwardsStatus: () => invoke('remote:user-forwards-status'),
    disconnectAllUserForwards: () => invoke('remote:user-forwards-disconnect-all'),
    inboxStatus: () => invoke('remote:inbox-status'),
    chooseInboxDir: () => invoke('remote:inbox-choose-dir'),
    openInboxDir: () => invoke('remote:inbox-open-dir'),
    pendingInboxAsks: () => invoke('remote:inbox-asks-pending'),
    answerInboxAsk: (askId, receive) => invoke('remote:inbox-answer', askId, receive),
    listHostPorts: () => invoke('remote:list-host-ports'),
    downloadFile: (input) => invoke('remote:download-file', input),
    downloadArchive: (input) => invoke('remote:download-archive', input),
    uploadFile: (input) => invoke('remote:upload-file', input),
    cancelTransfer: (transferId) => invoke('remote:cancel-transfer', transferId),
    retryTransfer: (transferId) => invoke('remote:retry-transfer', transferId),
    openTunnel: (input) => invoke('remote:open-tunnel', input),
    closeTunnel: (tunnelId) => invoke('remote:close-tunnel', tunnelId),
    listTunnels: (hostId) => invoke('remote:list-tunnels', hostId ?? null),
    discoverPorts: (hostId) => invoke('remote:discover-ports', hostId),
    onChanged: onRemoteChanged,
    onUserForwardsChanged: onRemoteUserForwardsChanged,
    onInboxChanged: onRemoteInboxChanged,
    onInboxAsks: onRemoteInboxAsks,
    onTransferEvent: onRemoteTransferEvent,
    onPairing: onRemotePairing,
  },
  configSync: {
    getState: () => invoke('config-sync:get-state'),
    enableFresh: () => invoke('config-sync:enable-fresh'),
    restoreWithRecoveryCode: (code) => invoke('config-sync:restore-recovery-code', code),
    requestKeyHandoff: (targetHostId) =>
      invoke('config-sync:request-key-handoff', targetHostId ?? null),
    approveKeyHandoff: (requestId) => invoke('config-sync:approve-key-handoff', requestId),
    rejectKeyHandoff: (requestId) => invoke('config-sync:reject-key-handoff', requestId),
    getRecoveryCode: () => invoke('config-sync:get-recovery-code'),
    setEnabled: (enabled) => invoke('config-sync:set-enabled', enabled),
    setDomainEnabled: (domain, enabled) =>
      invoke('config-sync:set-domain-enabled', domain, enabled),
    setBotPersonasBackupOnly: (backupOnly) =>
      invoke('config-sync:set-bot-personas-backup-only', backupOnly),
    takeoverBot: (botId, fallback) => invoke('config-sync:takeover-bot', botId, fallback ?? null),
    setRelayPushEnabled: (enabled) => invoke('config-sync:set-relay-push-enabled', enabled),
    setAutoTrustKeyHandoff: (enabled) => invoke('config-sync:set-auto-trust-handoff', enabled),
    setRequireExecutableGate: (enabled) =>
      invoke('config-sync:set-require-executable-gate', enabled),
    setBackend: (backendId) => invoke('config-sync:set-backend', backendId),
    syncNow: () => invoke('config-sync:sync-now'),
    confirmSync: (kind) => invoke('config-sync:confirm', kind),
    resolveGateItems: (input) => invoke('config-sync:resolve-gate-items', input),
    resolveConflict: (input) => invoke('config-sync:resolve-conflict', input),
    restoreSnapshot: (snapshotId) => invoke('config-sync:restore-snapshot', snapshotId),
    retrySnapshot: (snapshotId, token) => invoke('config-sync:retry-snapshot', snapshotId, token),
    resetCloudVault: () => invoke('config-sync:reset-cloud-vault'),
    leavePendingReset: (id) => invoke('config-sync:leave-pending-reset', id),
    onChange: onConfigSyncChanged,
  },
  sessionPages: {
    list: (hostId) => invoke('session-pages:list', hostId),
    read: (hostId, sessionId) => invoke('session-pages:read', hostId, sessionId),
    save: (hostId, page) => invoke('session-pages:save', hostId, page),
    remove: (hostId, sessionIds) => invoke('session-pages:remove', hostId, sessionIds),
  },
  hosts: {
    status: () => invoke('hosts:status'),
    setDeviceKeyView: (visible) => invoke('hosts:set-device-key-view', visible),
    retryDeviceKey: (prepareReset) => invoke('hosts:retry-device-key', prepareReset),
    answerDeviceKeyReset: (answer) => invoke('hosts:answer-device-key-reset', answer),
    onConfirmAdd: (listener) => {
      addListeners.add(listener)
      return () => {
        addListeners.delete(listener)
      }
    },
    answerAdd: (answer) => invoke('hosts:answer-add', answer),
    answerReapproval: (answer) => invoke('hosts:answer-reapproval', answer),
    requestTwoWay: (target) => invoke('hosts:request-two-way', target),
    answerTwoWay: (requestId, allow) => invoke('hosts:answer-two-way', requestId, allow),
    onTwoWay: (listener) => {
      // A new window may have missed a prompt. Never replay it over a newer event.
      let replay = true
      const off = onTwoWayPrompt((prompt) => {
        replay = false
        listener(prompt)
      })
      void invoke('hosts:pending-two-way')
        .then((prompt) => {
          if (replay && prompt) listener(prompt)
        })
        .catch(() => {})
      return () => {
        replay = false
        off()
      }
    },
    pair: (link, hostId, redemptionId) =>
      redemptionId === undefined
        ? invoke('hosts:pair', link, hostId ?? null)
        : invoke('hosts:pair-redeemed', link, hostId ?? null, redemptionId),
    sshConfig: () => invoke('hosts:ssh-config'),
    addSsh: (address, source) =>
      invoke(source === 'batch' ? 'hosts:add-ssh-queued' : 'hosts:add-ssh', address),
    chooseKeyFile: () => invoke('hosts:choose-key-file'),
    closePairing: (pairId) => invoke('hosts:pair-close', pairId),
    discover: () => invoke('hosts:discover'),
    pairDiscovered: (relayId, options) => invoke('hosts:pair-discovered', relayId, options ?? {}),
    matchPairing: (pairId, match, reverse) =>
      invoke('hosts:pair-match', pairId, match, reverse === true),
    rename: (id, name) => invoke('hosts:rename', id, name),
    setDisplayName: (id, name) => invoke('hosts:set-display-name', id, name),
    setAddresses: (id, addresses) => invoke('hosts:set-addresses', id, addresses),
    setRelayRoute: (id, route) => invoke('hosts:set-relay-route', id, route),
    remove: (id) => invoke('hosts:remove', id),
    disconnect: (id) => invoke('hosts:disconnect', id),
    retry: () => invoke('hosts:retry'),
    measureRelays: () => invoke('hosts:measure-relays'),
    updateSsh: (id) => invoke('hosts:update-ssh', id),
    changeSsh: (id, address) => invoke('hosts:change-ssh', id, address),
    reconnect: (id) => invoke('hosts:reconnect', id),
    setSshStartup: (id, startup) => invoke('hosts:set-ssh-startup', id, startup),
    setSshIdleTimeout: (id, minutes) => invoke('hosts:set-ssh-idle-timeout', id, minutes),
    uninstall: (id, data) => invoke('hosts:uninstall', id, data),
    wslDistros: () => invoke('hosts:wsl-distros'),
    addWsl: (distro, startup) => invoke('hosts:add-wsl', distro, startup ?? 'on_launch'),
    updateWsl: (id) => invoke('hosts:update-wsl', id),
    wakeWsl: (id) => invoke('hosts:wake-wsl', id),
    disconnectWsl: (id) => invoke('hosts:disconnect-wsl', id),
    setWslStartup: (id, startup) => invoke('hosts:set-wsl-startup', id, startup),
    uninstallWsl: (id, data) => invoke('hosts:uninstall-wsl', id, data),
    onChanged: onHostsChanged,
    onPairing: onHostPairing,
    request: (hostId, method, params) => otherHosts.request(hostId, method, params),
    cancellable: (hostId, method, params) => otherHosts.cancellable(hostId, method, params),
    onSession: (listener) => otherHosts.onSession(listener),
  },
  account: {
    status: () => invoke('account:status'),
    check: () => invoke('account:check'),
    signIn: () => invoke('account:sign-in'),
    cancelSignIn: () => invoke('account:cancel-sign-in'),
    signOut: () => invoke('account:sign-out'),
    onChanged: onAccountChanged,
  },
  ...(TEAM_INSTANCES
    ? {
        instances: {
          snapshot: () => invoke('instances:snapshot'),
          probe: (rawInput: string) => invoke('instances:probe', rawInput),
          trustAndAdd: (input: Parameters<NonNullable<YuyuApi['instances']>['trustAndAdd']>[0]) =>
            invoke('instances:trust-and-add', input),
          switchInstance: (targetId: string) => invoke('instances:switch', targetId),
          removeInstance: (instanceId: string, myAccountId: string | null) =>
            invoke('instances:remove', instanceId, myAccountId),
          signIn: (instanceId: string) => invoke('instances:sign-in', instanceId),
          cancelSignIn: (instanceId: string) => invoke('instances:cancel-sign-in', instanceId),
          signOut: (instanceId: string) => invoke('instances:sign-out', instanceId),
          checkSession: (instanceId: string) => invoke('instances:check-session', instanceId),
          previewInvite: (rawLink: string) => invoke('instances:invite-preview', rawLink),
          claimInvite: (rawLink: string) => invoke('instances:invite-claim', rawLink),
          declineInvite: (rawLink: string) => invoke('instances:invite-decline', rawLink),
          onChanged: onInstancesChanged,
          onSignInFailed: onInstanceSignInFailed,
        },
      }
    : {}),
  ...(HOSTED_TEAMS && !TEAM_INSTANCES
    ? {
        hostedInvites: {
          declineInvite: (link: string) => invoke('instances:invite-decline', link),
        },
      }
    : {}),
  ...(TEAM_INSTANCES || HOSTED_TEAMS
    ? {
        teams: {
          snapshot: () => invoke('teams:snapshot'),
          syncAll: () => invoke('teams:sync-all'),
          syncTeam: (instanceId, teamId) => invoke('teams:sync-team', instanceId, teamId),
          setActiveTeam: (teamId) => invoke('teams:set-active', teamId),
          formDraft: (input) => invoke('teams:form-draft', input),
          prepareRecoveryCode: (kind) => invoke('teams:prepare-recovery-code', kind),
          cancelRecoveryDraft: (draftToken) => invoke('teams:cancel-recovery-draft', draftToken),
          createTeam: (input) => invoke('teams:create', input),
          createInvite: (input) => invoke('teams:invite-create', input),
          revokeInvite: (teamId, inviteId) => invoke('teams:invite-revoke', teamId, inviteId),
          previewInviteWithChain: (rawInput, explicitInstanceId) =>
            invoke('teams:invite-preview-chain', rawInput, explicitInstanceId),
          joinAndEnrollFromInvite: (rawInput, explicitInstanceId, alarmId) =>
            invoke('teams:invite-join-enroll', rawInput, explicitInstanceId, alarmId),
          startOwnDeviceEnrollment: (teamId, explicitInstanceId, alarmId) =>
            invoke('teams:device-enroll-own', teamId, explicitInstanceId, alarmId),
          startSasChallenge: (teamId, requestId) =>
            invoke('teams:device-sas-challenge', teamId, requestId),
          lockAndRevealSas: (teamId, approverDeviceId) =>
            invoke('teams:device-sas-reveal', teamId, approverDeviceId),
          answerSafetyCode: (teamId, requestId, matches) =>
            invoke('teams:device-sas-answer', teamId, requestId, matches),
          approveDeviceRequest: (params) => invoke('teams:device-approve', params),
          confirmMethod4Join: (teamId, accept) => invoke('teams:confirm-method4', teamId, accept),
          changeMemberRole: (teamId, accountId, newRole) =>
            invoke('teams:member-role', teamId, accountId, newRole),
          restoreMember: (input) => invoke('teams:member-restore', input),
          removeOrSuspendMember: (params) => invoke('teams:member-remove-suspend', params),
          togglePostRemovalExternalItem: (teamId, memberAccountId, itemId) =>
            invoke('teams:post-removal-toggle', teamId, memberAccountId, itemId),
          revokeDevice: (teamId, deviceId) => invoke('teams:device-revoke', teamId, deviceId),
          rotateScopeKeys: (teamId, projectId) => invoke('teams:rotate-keys', teamId, projectId),
          recoverTeamWithCode: (params) => invoke('teams:recover-team', params),
          rotateTeamRecoveryCode: (params) => invoke('teams:rotate-team-recovery', params),
          recoverEmptyProjectWithCode: (params) => invoke('teams:recover-project', params),
          prepareTransferAccept: (params) => invoke('teams:transfer-accept', params),
          revokeTransferAccept: (teamId) => invoke('teams:transfer-accept-revoke', teamId),
          executeOwnerTransfer: (params) => invoke('teams:transfer-execute', params),
          replayRestoreHistory: (teamId) => invoke('teams:replay-restore', teamId),
          leave: (input) => invoke('teams:leave', input),
          createProject: (input) => invoke('teams:project-create', input),
          updateProjectMetadata: (input) => invoke('teams:project-update', input),
          setProjectMemberRole: (params) => invoke('teams:project-member-role', params),
          removeProjectMember: (teamId, projectId, accountId) =>
            invoke('teams:project-member-remove', teamId, projectId, accountId),
          rotateProjectRecoveryCode: (params) => invoke('teams:project-recovery-rotate', params),
          registerProjectRepo: (input) => invoke('teams:repo-register', input),
          inspectLocalRepoFolder: (teamId, projectId, folderPath) =>
            invoke('teams:repo-inspect', teamId, projectId, folderPath),
          bindLocalRepoFolder: (teamId, projectId, folderPath) =>
            invoke('teams:repo-bind', teamId, projectId, folderPath),
          unbindLocalRepoFolder: (teamId, projectId) =>
            invoke('teams:repo-unbind', teamId, projectId),
          publishResourceVersion: (input) => invoke('teams:resource-publish', input),
          activateProjectResources: (params) => invoke('teams:resource-activate', params),
          withdrawResourceVersion: (input) => invoke('teams:resource-withdraw', input),
          republishRestoredList: (teamId, projectId, kind) =>
            invoke('teams:republish-restored-list', teamId, projectId, kind),
          rebuildRestoredList: (teamId, projectId, kind, publishedVersion) =>
            invoke('teams:republish-restored-list', teamId, projectId, {
              action: 'rebuild',
              kind,
              publishedVersion,
            }),
          resyncScope: (teamId, projectId) => invoke('teams:resync-scope', teamId, projectId),
          acceptRolledBack: (teamId, shown) => invoke('teams:accept-rolled-back', teamId, shown),
          dismissRemovedTeam: (teamId) => invoke('teams:dismiss-removed', teamId),
          onChanged: onTeamsChanged,
        },
      }
    : {}),
  ...(TEAM_INSTANCES && TEAM_TASKS
    ? {
        teamTasks: {
          list: (input) => invoke('team-tasks:list', input),
          get: (input) => invoke('team-tasks:get', input),
          inbox: () => invoke('team-tasks:inbox'),
          presence: (input) => invoke('team-tasks:presence', input),
          create: (input) => invoke('team-tasks:create', input),
          updateContent: (input) => invoke('team-tasks:update-content', input),
          assign: (input) => invoke('team-tasks:assign', input),
          claim: (input) => invoke('team-tasks:claim', input),
          reject: (input) => invoke('team-tasks:reject', input),
          reconfirm: (input) => invoke('team-tasks:reconfirm', input),
          cancel: (input) => invoke('team-tasks:cancel', input),
          startManual: (input) => invoke('team-tasks:start-manual', input),
          finishManual: (input) => invoke('team-tasks:finish-manual', input),
          checkDelivery: (input) => invoke('team-tasks:check-delivery', input),
          deliver: (input) => invoke('team-tasks:deliver', input),
          review: (input) => invoke('team-tasks:review', input),
          recheck: (input) => invoke('team-tasks:recheck', input),
          previewRun: (input) => invoke('team-tasks:preview-run', input),
          startRun: (input) => invoke('team-tasks:start-run', input),
          runs: () => invoke('team-tasks:runs'),
          runsForLeave: (input) => invoke('team-tasks:runs-for-leave', input),
          previewRemoval: (input) => invoke('team-tasks:preview-removal', input),
          finishRemoval: (input) => invoke('team-tasks:finish-removal', input),
          removalResults: () => invoke('team-tasks:removal-results'),
          ackRemoval: (input) => invoke('team-tasks:ack-removal', input),
          answerConfirmation: (input) => invoke('team-tasks:answer-confirmation', input),
          stop: (input) => invoke('team-tasks:stop', input),
          modelPolicy: (input) => invoke('team-tasks:model-policy', input),
          inspectOrigin: (input) => invoke('team-tasks:inspect-origin', input),
          copyChanges: (input) => invoke('team-tasks:copy-changes', input),
          localResult: (input) => invoke('team-tasks:local-result', input),
          recoveryCopies: (input) => invoke('team-tasks:recovery-copies', input),
          inspectWorktree: (input) => invoke('team-tasks:inspect-worktree', input),
          openWorktree: (input) => invoke('team-tasks:open-worktree', input),
          removeWorktree: (input) => invoke('team-tasks:remove-worktree', input),
          onChanged: onTeamTasksChanged,
          onRunChanged: onTeamTaskRunChanged,
        } satisfies TeamTasksApi,
      }
    : {}),
  sharing: {
    status: () => invoke('sharing:status'),
    refresh: () => invoke('sharing:refresh'),
    connect: (token, accountId) => invoke('sharing:connect', token, accountId),
    remove: () => invoke('sharing:remove'),
    publish: (id, version, target, access, code) =>
      invoke('sharing:publish', id, version, target, access, code ?? null),
    update: (id, version) => invoke('sharing:update', id, version),
    setAccess: (id, access, code) => invoke('sharing:set-access', id, access, code ?? null),
    setCode: (id, code) => invoke('sharing:set-code', id, code),
    newCode: (id) => invoke('sharing:new-code', id),
    openLink: (id) => invoke('sharing:open-link', id),
    visitors: (id) => invoke('sharing:visitors', id),
    unpublish: (id) => invoke('sharing:unpublish', id),
    openPage: (ref) => invoke('sharing:open-page', ref),
    stopPage: (ref) => invoke('sharing:stop-page', ref),
    setAuto: (enabled) => invoke('sharing:set-auto', enabled),
    onChanged: onSharingChanged,
  },
  marketplace: {
    setKeys: (patch) => invoke('marketplace:set-keys', patch),
    confirmKeys: (serverId, now) => invoke('marketplace:confirm-keys', serverId, now),
    setAgentEnv: (agentId, variable, value) =>
      invoke('marketplace:set-agent-env', agentId, variable, value),
  },
  sshVault: {
    get: () => invoke('ssh-vault:get'),
    setEnabled: (enabled) => invoke('ssh-vault:set-enabled', enabled),
    upsertServer: (input) => invoke('ssh-vault:upsert-server', input),
    bulkUpdateServers: (ids, patch) => invoke('ssh-vault:bulk-update-servers', ids, patch),
    deleteServers: (ids) => invoke('ssh-vault:delete-servers', ids),
    trustHostKeys: (entries) => invoke('ssh-vault:trust-host-keys', entries),
    upsertCredential: (input) => invoke('ssh-vault:upsert-credential', input),
    deleteCredential: (id) => invoke('ssh-vault:delete-credential', id),
    discoverConfig: () => invoke('ssh-vault:discover-config'),
    importServers: (candidates, options) => invoke('ssh-vault:import-servers', candidates, options),
    queryAudit: (query) => invoke('ssh-vault:query-audit', query),
    exportAudit: () => invoke('ssh-vault:export-audit'),
    openConfig: (serverId) => invoke('ssh-vault:open-config', serverId),
    chooseKeyFile: (defaultPath) => invoke('ssh-vault:choose-key-file', defaultPath),
    inspectKeyFile: (filePath) => invoke('ssh-vault:inspect-key-file', filePath),
    onChanged: onSshVaultChanged,
  },
  settings: {
    get: () => invoke('settings:get'),
    testProxy: (url) => invoke('settings:test-proxy', url),
    update: (patch) => invoke('settings:update', patch),
    onChanged: onSettingsChanged,
    addAgent: (harnessId, name, folder, options) =>
      invoke('settings:add-agent', harnessId, name, folder, options ?? null),
    renameAgent: (agentId, name) => invoke('settings:rename-agent', agentId, name),
    setAgentColor: (agentId, color) => invoke('settings:set-agent-color', agentId, color),
    setAgentSharedConfig: (agentId, sharedConfig) =>
      invoke('settings:set-agent-shared-config', agentId, sharedConfig),
    removeAgent: (agentId, trash, options) =>
      invoke('settings:remove-agent', agentId, trash, options ?? null),
  },
  shortcuts: {
    globalStatus: (id) => invoke('shortcuts:global-status', id),
    retryGlobal: (id) => invoke('shortcuts:retry-global', id),
    onGlobalStatusChanged: onGlobalShortcutStatusChanged,
  },
  areaCapture: {
    start: () => invoke('area-capture:start'),
    take: () => invoke('area-capture:take'),
  },
  themes: {
    get: (options) => (options?.force ? invoke('themes:refresh') : invoke('themes:get')),
    install: () => invoke('themes:install'),
    installFolder: () => invoke('themes:install-folder'),
    replace: (token) => invoke('themes:replace', token),
    remove: (id) => invoke('themes:remove', id),
    export: (text) => invoke('themes:export', text),
    reveal: (id) => invoke('themes:reveal', id),
    installMarketplace: (listingId, options) =>
      invoke('themes:install-marketplace', listingId, options ?? {}),
    readCss: (id) => invoke('themes:read-css', id),
    readComponents: (id) => invoke('themes:read-components', id),
    readTweakCss: (id) => invoke('themes:read-tweak-css', id),
    readCodeTheme: (id, asset) => invoke('themes:read-code-theme', id, asset),
    setTweak: (id, input) => invoke('themes:set-tweak', id, input),
    clearTweak: (id) => invoke('themes:clear-tweak', id),
    pickTweakAsset: (id, category) => invoke('themes:pick-tweak-asset', id, category),
    removeTweakAsset: (id, asset) => invoke('themes:remove-tweak-asset', id, asset),
    exportPackage: (options) => invoke('themes:export-package', options),
    enterSafeMode: () => invoke('themes:enter-safe-mode'),
    exitSafeMode: (keepBuiltin) => invoke('themes:exit-safe-mode', keepBuiltin),
    onChanged: onThemesChanged,
  },
  power: {
    get: () => invoke('power:get'),
    onChanged: onPowerChanged,
  },
  keyring: {
    locked: () => invoke('keyring:locked'),
    onChanged: onKeyringChanged,
  },
  avatars: {
    load: (url) => invoke('avatars:load', url),
    draw: (source) => invoke('avatars:draw', source),
  },
  loginItem: {
    getStatus: () => invoke('login-item:status'),
    openSettings: () => invoke('login-item:open-settings'),
  },
  dialogs: {
    openProject: () => invoke('dialog:open-project'),
    chooseFolder: () => invoke('dialog:choose-folder'),
    chooseScratchRoot: (defaultPath = null) => invoke('dialog:choose-scratch-root', defaultPath),
    chooseRepository: (defaultPath = null) => invoke('dialog:choose-repository', defaultPath),
    chooseAgentBinary: (harnessId) => invoke('dialog:choose-agent-binary', harnessId),
    useFoundBinary: (harnessId, path) => invoke('agents:use-found-binary', harnessId, path),
    chooseAgentFolder: () => invoke('dialog:choose-agent-folder'),
    chooseMcpbFile: () => invoke('dialog:choose-mcpb-file'),
    chooseExtensionFile: () => invoke('dialog:choose-extension-file'),
    // Only a drop yields a File with a path, so a page names none itself.
    droppedPath: (file) => filePaths([file], pathOf)[0] || null,
    choosePublishZip: () => invoke('dialog:choose-publish-zip'),
    choosePath: (kind, current = null) => invoke('dialog:choose-path', kind, current),
    chooseMigrationFolder: (defaultPath = null) =>
      invoke('dialog:choose-migration-folder', defaultPath),
    chooseMigrationPackage: (mode = 'auto') => invoke('dialog:choose-migration-package', mode),
    chooseShell: () => invoke('dialog:choose-shell'),
    agentInstallLocation: (action) => invoke('dialog:agent-install-location', action),
    exportConversation: (title, markdown) => invoke('dialog:export-conversation', title, markdown),
    exportUsage: (name, format, content) => invoke('dialog:export-usage', name, format, content),
    exportBot: (name, zip) => invoke('dialog:export-bot', name, zip),
    exportFile: (name, content) => invoke('dialog:export-file', name, content),
    saveBotFile: (botId, path) => invoke('dialog:save-bot-file', botId, path),
  },
  debug: {
    get: () => invoke('debug:get'),
    restart: (debug) => invoke('debug:restart', debug),
    onChanged: onDebugChanged,
  },
  report: {
    capture: () => invoke('report:capture'),
    prepare: (request) => invoke('report:prepare', request),
    adopt: (zip) => invoke('report:adopt', zip),
    view: (id, path) => invoke('report:view', id, path),
    save: (id) => invoke('report:save', id),
    discard: (id) => invoke('report:discard', id),
    assistantOffer: (accountId) => invoke('report:assistant-offer', accountId),
    submit: (id, offer = null) => invoke('report:submit', id, offer),
    recording: () => invoke('report:recording'),
    record: (on) => invoke('report:record', on),
    onRecording: onRecordingChanged,
    crashNotice: () => invoke('report:crash-notice'),
    dismissCrashNotice: () => invoke('report:dismiss-crash-notice'),
  },
  graphics: {
    get: () => invoke('graphics:get'),
    setAcceleration: (on) => invoke('graphics:set-acceleration', on),
    dismissNotice: () => invoke('graphics:dismiss-notice'),
    restart: () => invoke('graphics:restart'),
    reportLoad: (load) => send('window:load', load),
  },
  diagnostics: {
    clearVerbose: () => invoke('diagnostics:clear-verbose'),
    recordActions: (actions) => send('diagnostics:actions', actions),
    recordPerf: (records) => send('perf:records', records),
    isPerfSampling: () => invoke('perf:get-sampling'),
    onPerfSamplingChanged,
    perfRecording: () => invoke('perf:recording'),
    recordPerfSession: (on) => invoke('perf:record', on),
    onPerfRecording: onPerfRecordingChanged,
  },
  storage: {
    scan: () => invoke('storage:scan'),
    clean: (categories) => invoke('storage:clean', categories),
  },
  shell: {
    showDataFolder: () => invoke('shell:show-data-folder'),
    showItem: (path, withinRoot) => invoke('shell:show-item', path, withinRoot),
    locateItem: (path) => invoke('shell:locate-item', path),
    openFile: (path, withinRoot) => invoke('shell:open-file', path, withinRoot),
  },
  editors: {
    list: () => invoke('editors:list'),
    open: (editorId, path) => invoke('editors:open', editorId, path),
    openDefault: (path) => invoke('editors:open-default', path),
    choose: (path) => invoke('editors:choose', path),
  },
  media: {
    copyImage: (source, options) => invoke('media:copy-image', source, options ?? null),
    saveAs: (source) => invoke('media:save-as', source),
    reveal: (url) => invoke('media:reveal', url),
    openExternal: (url) => invoke('media:open-external', url),
  },
  notifications: {
    test: () => invoke('notifications:test'),
    previewSound: (sound, scenario) =>
      invoke('notifications:preview-sound', sound, scenario ?? null),
  },
  island: {
    status: () => invoke('island:status'),
    retry: () => invoke('island:retry'),
    onChanged: onIslandChanged,
    displays: () => invoke('island:displays'),
    onDisplaysChanged: onIslandDisplaysChanged,
  },
  pluginProfiles: {
    read: (id) => invoke('plugin-profiles:read', id),
    save: (id, version, change) => invoke('plugin-profiles:save', id, version, change),
    checkAddress: (address) => invoke('plugin-profiles:check-address', address),
    onManage: (listener) =>
      subscribe('plugin-profiles:manage')((event) => {
        const opened = listener(event)
        void invoke('plugin-profiles:acknowledge', event.requestId, opened).catch(() => {})
      }),
  },
  nativePlugins: {
    list: () => invoke('native-plugins:list'),
    install: (id, acceptRecall) => invoke('native-plugins:install', id, acceptRecall ?? null),
    uninstall: (id) => invoke('native-plugins:uninstall', id),
    setEnabled: (id, enabled, acceptRecall) =>
      invoke('native-plugins:set-enabled', id, enabled, acceptRecall ?? null),
    restart: (id) => invoke('native-plugins:restart', id),
    checkUpdates: (id) => invoke('native-plugins:check-updates', id ?? null),
    update: (id) => invoke('native-plugins:update', id),
    deferUpdate: (id, defer = true) => invoke('native-plugins:defer-update', id, defer),
    rollback: (id) => invoke('native-plugins:rollback', id),
    onChanged: onNativePluginsChanged,
  },
  computer: {
    status: () => invoke('computer:status'),
    requestPermission: (kind, both = false) => invoke('computer:request-permission', kind, both),
    appIcon: (path) => invoke('computer:app-icon', path),
    pickApp: () => invoke('computer:pick-app'),
  },
  fileAccess: {
    status: () => invoke('file-access:status'),
    startRecovery: (error) => invoke('file-access:start-recovery', error),
    restart: () => invoke('file-access:restart'),
    openSettings: () => invoke('file-access:open-settings'),
    startAppDrag: () => invoke('file-access:start-app-drag'),
  },
  browser: {
    show: (id, agent, readOnly = false) => invoke('browser:show', id, agent, Boolean(readOnly)),
    hide: (id) => invoke('browser:hide', id),
    close: (id) => invoke('browser:close', id),
    newTab: (id) => invoke('browser:new-tab', id),
    openTab: (id, url) => invoke('browser:open-tab', id, url),
    restoreTab: (id, url) => invoke('browser:restore-tab', id, url),
    selectTab: (id, tab) => invoke('browser:select-tab', id, tab),
    closeTab: (id, tab) => invoke('browser:close-tab', id, tab),
    revokeTab: (id, tab) => invoke('browser:revoke-tab', id, tab),
    setBounds: (id, bounds) => invoke('browser:bounds', id, bounds),
    setResizing: (resizing) => invoke('browser:resizing', resizing),
    navigate: (id, url) => invoke('browser:navigate', id, url),
    openLink: (id, url) => invoke('browser:open-link', id, url),
    back: (id) => invoke('browser:back', id),
    forward: (id) => invoke('browser:forward', id),
    reload: (id) => invoke('browser:reload', id),
    stop: (id) => invoke('browser:stop', id),
    openExternal: (id) => invoke('browser:open-external', id),
    setPageSize: (id, size) => invoke('browser:page-size', id, size),
    setAnnotate: (id, enabled) => invoke('browser:set-annotate', id, enabled),
    find: (id, text, options) => invoke('browser:find', id, text, options),
    stopFind: (id) => invoke('browser:stop-find', id),
    focusPage: (id) => invoke('browser:focus-page', id),
    setDevTools: (id, mode) => invoke('browser:set-devtools', id, mode),
    setDevToolsBounds: (id, bounds) => invoke('browser:devtools-bounds', id, bounds),
    consoleErrors: (id) => invoke('browser:console-errors', id),
    clearConsoleErrors: (id) => invoke('browser:clear-console-errors', id),
    freeze: (id) => invoke('browser:freeze', id),
    thaw: (id) => invoke('browser:thaw', id),
    freezeDevTools: (id) => invoke('browser:freeze-devtools', id),
    thawDevTools: (id) => invoke('browser:thaw-devtools', id),
    capture: (id) => invoke('browser:capture', id),
    takeOver: (id) => invoke('browser:take-over', id),
    handBack: (id) => invoke('browser:hand-back', id),
    releaseTakeover: (id) => invoke('browser:release-takeover', id),
    transfer: (from, to, projectPath = null) => invoke('browser:transfer', from, to, projectPath),
    answerAsk: (id, outcome) => invoke('browser:answer-ask', id, outcome),
    answerOrigin: (id, requestId, decision) =>
      invoke('browser:answer-origin', id, requestId, decision),
    answerDialog: (id, dialogId, accept, promptText = null) =>
      invoke('browser:answer-dialog', id, dialogId, accept, promptText),
    acceptCertError: (id, certErrorId) => invoke('browser:accept-cert-error', id, certErrorId),
    revokeCertException: (id, origin) => invoke('browser:revoke-cert-exception', id, origin),
    allowedSites: () => invoke('browser:allowed-sites'),
    removeAllowedSite: (projectPath, origin) =>
      invoke('browser:remove-allowed-site', projectPath, origin),
    clearData: () => invoke('browser:clear-data'),
    siteIcons: () => invoke('browser:site-icons'),
    loadSiteIcon: (url) => invoke('browser:load-site-icon', url),
    onSiteIcon,
    siteOpened: (url) => invoke('browser:site-opened', url),
    setSessions: (ids) => send('browser:sessions', ids),
    onState: onBrowserState,
    onOpened: onBrowserOpened,
    onAnnotated: onBrowserAnnotated,
    onFindResult: onBrowserFindResult,
    onConsoleErrors: onBrowserConsoleErrors,
    externalStatus: () => invoke('browser:external-status'),
    externalTest: () => invoke('browser:external-test'),
    externalDisconnect: () => invoke('browser:external-disconnect'),
    externalSessionState: (id) => invoke('browser:external-session-state', id),
    setSessionEngine: (id, engine) => invoke('browser:set-session-engine', id, engine),
    setSessionExtensionInstance: (id, instanceId) =>
      invoke('browser:set-session-extension-instance', id, instanceId),
    externalChromeTabs: (id) => invoke('browser:external-chrome-tabs', id),
    externalShareTab: (id, targetId) => invoke('browser:external-share-tab', id, targetId),
    externalRevokeTab: (id, targetId) => invoke('browser:external-revoke-tab', id, targetId),
    externalFocusTab: (targetId) => invoke('browser:external-focus-tab', targetId),
    externalCloseTab: (id, targetId) => invoke('browser:external-close-tab', id, targetId),
    externalCloseAllTabs: (id) => invoke('browser:external-close-all-tabs', id),
    externalRegisterHost: () => invoke('browser:external-register-host'),
    externalSetDefaultInstance: (instanceId) =>
      invoke('browser:external-set-default-instance', instanceId),
    externalPingInstance: (instanceId) => invoke('browser:external-ping-instance', instanceId),
    setActiveSession: (active) => send('browser:active-session', active),
    onExternalState: onBrowserExternalState,
    onExternalNotice: onBrowserExternalNotice,
    extensionUpdateStatus: () => invoke('browser:extension-update-status'),
    checkExtensionUpdates: () => invoke('browser:check-extension-updates'),
    downloadExtensionUpdate: (target) =>
      invoke('browser:download-extension-update', target ?? null),
    revealExtensionDownload: () => invoke('browser:reveal-extension-download'),
    dismissExtensionUpdate: (version) => invoke('browser:dismiss-extension-update', version),
    onExtensionUpdateChanged: onBrowserExtensionUpdateChanged,
    onOpenExtensionUpdateDialog: onBrowserOpenExtensionUpdateDialog,
  },
  signIns: {
    sources: () => invoke('sign-ins:sources'),
    sites: (choice) => invoke('sign-ins:sites', choice),
    bring: (request) => invoke('sign-ins:bring', request),
    cancel: () => invoke('sign-ins:cancel'),
    brought: () => invoke('sign-ins:brought'),
    remove: (site) => invoke('sign-ins:remove', site),
    offer: (url) => invoke('sign-ins:offer', url),
    onChanged: onSignInsChanged,
  },
  attachments: {
    pick: (kind, defaultPath) => invoke('dialog:add-attachments', kind, defaultPath),
    pathOf,
    fromFiles,
    // Chromium's paste event can carry fewer files than were copied, so main reads them from the
    // clipboard, and only while it lists the file this paste carried.
    fromClipboard: (files) => {
      const [pasted] = filePaths(files, pathOf)
      if (!pasted) return null
      return invoke('attachments:clipboard-files', pasted).then(
        async (granted) =>
          granted ?? (await fromFiles(files)).flatMap((item) => (item ? [item] : [])),
      )
    },
  },
  updates: {
    getStatus: () => invoke('update:get-status'),
    check: () => invoke('update:check'),
    download: () => invoke('update:download'),
    downloadOnly: () => invoke('update:download-only'),
    cancel: () => invoke('update:cancel'),
    restart: () => invoke('update:restart'),
    runningWork: () => invoke('update:running-work'),
    restartConfirmed: () => invoke('update:restart-confirmed'),
    restartWhenIdle: () => invoke('update:restart-when-idle'),
    cancelRestartWhenIdle: () => invoke('update:cancel-restart-when-idle'),
    dismiss: () => invoke('update:dismiss'),
    skip: (version) => invoke('update:skip', version),
    releaseNotes: (version, options) => invoke('update:release-notes', version, options),
    releaseNotesRange: (version, options) => invoke('update:release-notes-range', version, options),
    releaseNotesHighlight: (version, options) =>
      invoke('update:release-notes-highlight', version, options),
    betaStatus: (revalidate) => invoke('update:beta-status', revalidate),
    betaVote: (input) => invoke('update:beta-vote', input),
    dismissBetaPrompt: () => invoke('update:dismiss-beta-prompt'),
    snoozeBetaPrompt: () => invoke('update:snooze-beta-prompt'),
    onChanged: onUpdateChanged,
    onBetaChanged,
  },
  agents: {
    request: (method, params) => agents.request(method, params),
    onEvent: (listener) => agents.onEvent(listener),
    onConnection: (listener) => agents.onConnection(listener),
    onSilent: onSilentHost,
    restart: () => invoke('agent-host:restart'),
  } as AgentsApi,
  providers: {
    list: () => requestHost('providers.list', undefined),
    get: (providerId) => requestHost('providers.get', { providerId }),
    presets: (options) => requestHost('providers.presets', options),
    create: (input) => requestHost('providers.create', input),
    update: (providerId, patch) => requestHost('providers.update', { providerId, patch }),
    setKey: (providerId, apiKey) => requestHost('providers.setKey', { providerId, apiKey }),
    confirmKey: (providerId, endpoints) =>
      requestHost('providers.confirmKey', { providerId, endpoints }),
    clearKey: (providerId) => requestHost('providers.clearKey', { providerId }),
    remove: (providerId) => requestHost('providers.remove', { providerId }),
    test: (input) => requestHost('providers.test', input),
    refreshBalance: (providerId) => requestHost('providers.refreshBalance', { providerId }),
    syncModels: (providerId) => requestHost('providers.syncModels', { providerId }),
    applyModelSync: (input) => requestHost('providers.applyModelSync', input),
    refreshModels: (input) => requestHost('providers.refreshModels', input),
    discover: (input) => requestHost('providers.discover', input),
    import: (input) => requestHost('providers.import', input),
    onChanged: (listener) =>
      agents.onEvent((event) => {
        if (event.type === 'providers.changed') listener()
      }),
  },
  agentProviders: {
    listAll: () => requestHost('agentProviders.listAll', undefined),
    get: (agentId) => requestHost('agentProviders.get', { agentId }),
    setSelected: (agentId, selections) =>
      requestHost('agentProviders.setSelected', { agentId, selections }),
    updateBinding: (agentId, binding) =>
      requestHost('agentProviders.updateBinding', { agentId, binding }),
    disconnect: (agentId, providerId) =>
      requestHost('agentProviders.disconnect', { agentId, providerId }),
    setDefault: (agentId, choice) => requestHost('agentProviders.setDefault', { agentId, choice }),
    setOfficialDisabled: (agentId, disabled) =>
      requestHost('agentProviders.setOfficialDisabled', { agentId, disabled }),
    discover: (agentId) => requestHost('agentProviders.discover', { agentId }),
    importDiscovered: (input) => requestHost('agentProviders.import', input),
    onChanged: (listener) =>
      agents.onEvent((event) => {
        if (event.type === 'agentProviders.changed') listener(event.agentId)
      }),
  },
  terminals: {
    request: (method, params) => terminals.request(method, params),
    notify: (method, params) => terminals.notify(method, params),
    onEvent: (listener) => terminals.onEvent(listener),
    onConnection: (listener) => terminals.onConnection(listener),
    restart: () => invoke('terminal-host:restart'),
    running: () => invoke('terminal-host:running'),
  } as TerminalsApi,
  devices: {
    request: (method, params) => devices.request(method, params),
    onEvent: (listener) => devices.onEvent(listener),
    onConnection: (listener) => devices.onConnection(listener),
    restart: () => invoke('device-host:restart'),
    onOpened: onDeviceOpened,
    saveCapture: (device, kind, data) => invoke('devices:save-capture', device, kind, data),
  } as YuyuApi['devices'],
  remoteDesktop: {
    qualityPreference: (hostId, value) => invoke('screen-window:quality', hostId, value),
    soundPreference: (hostId, value, mute) =>
      invoke('screen-window:sound', hostId, value, mute === true),
    request: (method, params) => remoteDesktop.request(method, params),
    onEvent: (listener) => remoteDesktop.onEvent(listener),
    onConnection: (listener) => remoteDesktop.onConnection(listener),
    openBinaryViewer: (hostId, params) => openRemoteDesktopBinaryViewer(hostId, params),
    clipboard: ownClipboard,
    systemKeys,
  } as YuyuApi['remoteDesktop'],
  smallScreen: (ratio) => invoke('screen-window:small', ratio),
  displayWindows: {
    select: (id, index) => invoke('screen-window:select', id, index),
    send: (action) => send('screen-window:display', action),
    subscribe: subscribe('screen-window:displays'),
  },
  screenWindows: {
    onDisconnect: subscribe('screen-window:disconnect'),
    showMain: () => send('screen-window:show-main'),
    soundReleased: (hostId, requestId) => send('screen-window:sound-released', hostId, requestId),
    list: () => invoke('screen-windows:list'),
    onChanged: subscribe('screen-windows:changed'),
    onOpenFailed: subscribe('screen-window:open-failed'),
    onLastFrame: subscribe('screen-window:last-frame'),
    open: (handover) => send('screen-window:open', handover),
    focus: (hostId) => send('screen-window:focus', hostId),
    askBack: (hostId) => send('screen-window:ask-back', hostId),
    handBack: (hostId, requestId, id, cancel) =>
      invoke('screen-window:hand-back', hostId, requestId, id, cancel),
    close: (hostId, requestId) => send('screen-window:close', hostId, requestId),
  },
  caret: { usualBlink: () => invoke('caret:usual-blink') },
  unreadFiles: {
    list: () => invoke('unread-files:list'),
    takeRemoteDesktopNotice: () => invoke('unread-files:take-remote-desktop-notice'),
    retry: () => invoke('unread-files:retry'),
    onChanged: subscribe('unread-files:changed'),
  },
  gitMenu: {
    setState: (state) => send('app:set-git-menu', state),
  },
}

contextBridge.exposeInMainWorld('kettu', api)
