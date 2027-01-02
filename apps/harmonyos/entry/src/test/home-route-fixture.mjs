import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { withSessionChanges } from '../main/ets/state/SessionUpdates.ts';
import { HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
import * as actionFeedback from '../main/ets/state/ActionFeedback.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listText from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import * as lists from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import * as chats from '../main/ets/yuyu/parity/YuyuBotChatsModel.ts';
import { asksToStart } from '../main/ets/yuyu/YuyuWorkflowSuggestion.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import { openApp } from './app-store.mjs';

export const host = id => ({ id, name: 'Computer ' + id, connection: 'direct', signal: 'connected',
  terminalAllowed: true, personalAgentSupported: true });
export const project = { name: 'Code', path: '/code', folders: ['/code', '/added'], lastOpenedAt: 10 };
export const summary = (id, name, more = {}) => ({ id: id + '/' + name, hostId: id, hostName: host(id).name,
  title: name, projectPath: '/code', projectName: 'Code', agentId: 'codex', pendingRequestCount: 0,
  phase: 'idle', updatedAt: 99, ...more });
export const helper = id => parseBotView({ id: 'bot', name: 'Bot ' + id, agentId: 'codex',
  mainSessionId: 'main', showWorkInProjects: true, chats: [
    { id: 'main', sessionId: 'main', kind: 'main', title: 'Hello' },
    { id: 'second', sessionId: 'second', title: 'Second' },
    { id: 'closed', sessionId: 'closed', title: 'Closed', archived: true },
  ] }, id);

export function fixture(route = 'Home', extra = {}) {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const disk = new Map();
  const scope = { server: 'one', generation: 0, locked: false, ready: true };
  const view = {};
  const ui = {
    showAlertDialog(options) { view.alert = options; },
    getComponentUtils: () => ({ getRectangleById: () => ({
      size: { width: 400, height: 640 }, windowOffset: { x: 0, y: 0 },
    }) }), px2vp: x => x,
  };
  const securityLock = { snapshot: () => scope, lockCount: 0 };
  const accountSession = { sessionGeneration: 1, state: { status: 'signedOut' } };
  const store = Object.assign(openApp(disk, {
    securityLock, accountSession, HostRequestNotStarted,
    ...botFeedback, IOS_PARITY_UI: true, writeAppearancePref: (key, value) => disk.set(key, value),
  }).store, {
    hosts: [host('a')], hostProjectsByHost: { a: [project] }, workflowOwner: () => scope.server,
    hostPairingKey: id => scope.server + '/' + id,
    selectedHostId: null, hostConnectionGeneration: () => scope.generation, sessionCardListReady: () => scope.ready,
    swarmSidebarMembersFor: () => [], homeProjectStyle: 'tree', homeShowEmptyProjects: false,
    refreshHostProjects: record('projects'), refreshBots: record('bots'), retryCardList: record('retry'),
    reconnect: record('connect'), isHostConnected(id) { return this.hostById(id)?.signal === 'connected'; },
    hasCurrentBotList(id) { return this.isHostConnected(id) && scope.ready; },
    ...extra,
  });
  Object.defineProperty(store, 'sessionCardHostsReady', { get: () => !store.hostsUnread });
  const parts = { ...kit, HOST_FOREGROUND_KEY: 'kettu_host_foreground', APP_INACTIVE_PRIVACY_KEY: 'kettu_app_inactive_privacy', scaledFont: n => n, ...home, ...homeText, ...listText, ...lists, ...chats, ...botFeedback, ...actionFeedback, withSessionChanges, IOS_PARITY_UI: true,
    asksToStart, targetComputerNotPairedText, openRequestHeadline: request => request.title ?? '',
    securityLock, emptySecuritySnapshot: () => scope,
    accountScopeKey: () => scope.server, accountSession,
    loadStoredStringPref: (key, fallback) => disk.get(key) ?? fallback,
    loadStoredNumberPref: (key, fallback) => disk.get(key) ?? fallback,
    writeAppearancePref: (key, value) => disk.set(key, value), deleteAppearancePref: key => disk.delete(key),
    ...load('theme/PinStrings.ets', kit), userSubSessionsOf: () => [],
    ...load('theme/SessionStrings.ets', kit), ...load('theme/WorkflowStrings.ets', kit),
    ...load('theme/BotV2Strings.ets', kit), ...load('theme/ProjectStrings.ets', kit),
  };
  if (route === 'BotChats' || route === 'Home') {
    const storage = new Map();
    parts.AppStorage = { get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value) };
    Object.assign(parts, load('components/ToastOverlay.ets', { AppStorage: parts.AppStorage,
      friendlyToastErrorWords: message => message }));
  }
  for (const name of ['CatalogHost', 'ArchiveUndo', 'HomeCountRows', 'HomeModeStore', 'HomePreferences', 'HomeMoreTail', 'ListActions', 'HomeSource', 'ChatActions', 'WorkActions']) {
    Object.assign(parts, load('yuyu/parity/Yuyu' + name + '.ets', parts));
  }
  parts['Yuyu' + route + 'Page'] = props => { view.page = props; };
  const name = 'Yuyu' + route + 'Route';
  const Route = load('yuyu/parity/' + name + '.ets', parts)[name];
  const props = { store, hostId: 'a', botId: 'bot', path: '/code', palette: {}, getUIContext: () => ui,
    onOpenSession: record('session'), onOpenProject: record('project'), onOpenTask: record('task'),
    onOpenChat: record('chat'), onOpenBotChats: record('chats'), onOpenArchived: record('archived'),
    onOpenPanel: record('panel'), onAction: record('action'), onDisplayOptions: record('display'),
    onOpenUpdates: record('updates'), onNewChat: record('newChat'), onNewSession: record('new'), onLeave: record('back'),
  };
  const page = open(Route, props);
  const render = () => { textOn(page); return view.page; };
  render();
  return { scope, calls, record, store, parts, props, disk, view, page, render };
}
