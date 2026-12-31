import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, mountedComponents, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { botPauseActionKey, botActionFailedLead } from '../main/ets/state/BotActionFeedback.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { mergeComposerCommands } from '../main/ets/state/ComposerInput.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { ownAnswers } from '../main/ets/state/HostSessions.ts';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { homeWords } from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import { fill, returnCopy } from '../main/ets/yuyu/YuyuWorkflowReturnText.ts';
import * as workflowWords from '../main/ets/yuyu/YuyuWorkflowWords.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { teamInFront } from '../main/ets/yuyu/YuyuTeamPageText.ts';
import { openApp } from './app-store.mjs';

const noop = () => {};
const { LIGHT_PALETTE: palette } = load('theme/Palette.ets', kit);
const strings = { language: 'en', back: 'Back', retry: 'Retry' };
const getUIContext = () => ({
  getFocusController: () => ({ clearFocus: noop }),
  getContextMenuController: () => ({ close: noop }),
  getMeasureUtils: () => ({ measureTextSize: () => ({ width: 100 }) }),
  px2vp: n => n,
});

function partsFor(enabled) {
  const backSteps = new BackSteps();
  const parts = {
    ...kit, homeWords, teamInFront, ...botHelpers, ...place, ...motion, ...swarm, IOS_PARITY_UI: enabled, backSteps,
    ATTACHMENT_COUNT: 10, botPauseActionKey, botActionFailedLead, formatBotCount, formatCount, ownAnswers, PendingActionTracker, mergeComposerCommands, ThreadPlace, personalAgentCopy,
    ...workflowWords, fill, returnCopy,
    ThreadRefDirectory: class { sync() {} find() { return null; } },
    accountSession: { sessionGeneration: 1 }, securityLock: { lockCount: 0, isLocked: false },
    LengthMetrics: { vp: n => n }, scaledFont: n => n, animateTo: (_, run) => run(),
    display: { getDefaultDisplaySync: () => ({ width: 390 }) },
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    agentMarkMedia: () => null, signalColor: () => '', loadStoredStringPref: () => '',
    writeAppearancePref: noop, planStripVisible: () => false,
    AppStorage: { get: () => 'files', setOrCreate: noop },
  };
  for (const file of [
    'theme/Metrics', 'theme/PullColors', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/SessionStrings',
    'theme/HomeNewSessionStrings', 'theme/ProjectStrings', 'theme/PinStrings', 'theme/WorkbenchSwarmStrings', 'components/BackStep', 'components/Scrim',
    'components/GlassParts', 'components/PopMenu', 'components/SessionBarMenus', 'components/SwarmMarks', 'components/WorkflowTabs', 'components/SessionHeader',
    'components/BotBadges', 'components/BotAVComponents', 'yuyu/parity/YuyuWaitCount', 'yuyu/parity/YuyuBotChatHeader', 'yuyu/parity/YuyuSessionHeader',
    'pages/BotChatPage', 'pages/SessionDetailPage', 'pages/Index',
  ]) Object.assign(parts, load(file + '.ets', parts));
  return parts;
}

function fixture(enabled = true) {
  const parts = partsFor(enabled);
  const { store } = openApp(new Map(), { ...botHelpers, ...swarm, relayRegions: { officialPinOf: () => null } });
  const session = {
    id: 'h1/s', rawId: 's', hostId: 'h1', hostName: 'Mac', title: 'Build report', agentId: 'pi',
    agentName: 'Pi', status: 'ready', phase: 'idle', pendingRequestCount: 0, updatedAt: 100,
    projectName: 'Project', projectPath: '/code', branch: 'topic',
  };
  Object.assign(store, {
    activeSessionId: session.id, activeSummary: session, activeHost: store.hosts[0],
    activeThread: { sessionId: session.id, agentId: 'pi', entries: [], sideChat: {}, projectPath: '/code' },
    refreshSurfaces: async () => {}, refreshHostAgents: async () => {}, refreshHostNotifications: async () => {}, botSessions: [session],
    isLive: () => true,
  });
  const shell = Object.assign(new parts.Index.struct(), {
    store, isSplitLayout: () => false, isGated: () => false, clearRoutes: noop,
  });
  const page = Object.assign(new parts.SessionDetailPage.struct(), {
    store, sessionId: session.id, palette, strings, getUIContext, hideComposer: true,
    syncPanelWatch: noop, onOpenWorkbench: panel => shell.openSessionWorkbench(panel),
  });
  return { parts, store, page, shell, back: parts.backSteps };
}

function tap(page, name) {
  const buttons = controls(page);
  const hit = buttons.find(item => item.label === name) ?? buttons.sort((a, b) => a.label.length - b.label.length).find(item => item.label.includes(name));
  assert.ok(hit, 'Missing ' + name + ' in ' + buttons.map(item => item.label).join(', '));
  hit.press();
}

test('the default session header is unchanged, including when embedded inside a Bot chat', () => {
  const { page } = fixture(false);
  assert.equal(all(page, 'SessionHeader').length, 1);
  assert.equal(all(page, 'YuyuSessionHeader').length, 0);
  page.hideHeader = true;
  page.finding = true;
  assert.equal(all(page, 'SessionHeader').length, 0);
  assert.equal(all(page, 'SessionFindBar').length, 1);
});

for (const enabled of [false, true]) {
  test(`a chat and the workflow it started stay a switch apart in the ${enabled ? 'new' : 'classic'} header`, () => {
    const { page, parts, store } = fixture(enabled);
    const run = { id: 'run', hostId: 'h1', hostName: 'Mac', title: 'Check the report', workflowName: 'Check', status: 'running',
      running: true, needsYou: false, from: { sessionId: 's' }, projectPath: '/code', agents: ['pi'], createdAt: 1, updatedAt: 2,
      steps: [{ id: 'a', name: 'Write', state: 'done', rounds: 1 }, { id: 'b', name: 'Check', state: 'running', rounds: 1 }] };
    const switches = () => mountedComponents(page, parts.WorkflowTabs);
    store.reduceMotion = true;
    const opened = [];
    page.onOpenTask = (host, task) => opened.push([host, task]);
    store.tasks = [{ ...run, from: { sessionId: 'other' } }];
    assert.equal(switches().length, 0);

    store.tasks = [run];
    const [tabs] = switches();
    assert.deepEqual([tabs.at, tabs.name, tabs.agentId, tabs.states, tabs.label],
      ['source', 'Build report', 'pi', 'done,running', 'Workflow 2/2']);
    tap(page, 'Workflow 2/2');
    assert.deepEqual(opened, [['h1', 'run']]);
    assert.equal(page.barMenu, 'none');
    tap(page, 'Build report');
    assert.equal(page.barMenu, 'session');
    page.barMenu = 'none';
    page.renaming = true;
    assert.equal(switches().length, 0);
    page.renaming = false;

    // The bar in the composer's place offers to connect again, and nothing is known to be at work.
    const retry = () => controls(page).filter(button => button.label === 'Retry').length;
    store.activeHost = { ...store.activeHost, signal: 'offline' };
    assert.equal(retry(), 1);
    store.isHostCutOff = () => true;
    assert.equal(retry(), 0);
    assert.deepEqual([switches()[0].icon, switches()[0].states], ['wifi-off', 'done,waiting']);
    store.activeHost = { ...store.activeHost, connectionReason: 'update_host' };
    assert.equal(retry(), 1);
  });
}

test('the back button counts the other sessions that wait in white on orange', () => {
  const { page, parts, store } = fixture();
  let waiting = 2;
  store.waitingElsewhereCount = () => waiting;
  const header = () => mountedComponent(page, parts.YuyuSessionHeader);
  const count = text => textNodes(header()).find(node => node.text === text)?.set;
  const spoken = () => mountedComponents(page, parts.GlassButton).find(button => button.icon === 'back').label;
  assert.deepEqual([count('2').fontColor[0], count('2').backgroundColor[0]], ['Color.White', palette.attDot]);
  assert.equal(spoken(), 'Back, 2 need you');
  waiting = 100;
  assert.ok(count('99+'));
  waiting = 0;
  assert.equal(spoken(), 'Back');
  assert.equal(count('0'), undefined);
});

test('the title uses the page menu and system back preserves the draft, find query and scroll owner', () => {
  const { page, back } = fixture();
  const scroller = page.scroller;
  page.finding = true;
  page.findQuery = 'needle';
  page.store.activeDraft.text = 'unsent';
  assert.equal(all(page, 'SessionHeader').length, 0);
  assert.equal(all(page, 'YuyuSessionHeader').length, 1);
  tap(page, 'Build report');
  assert.equal(page.barMenu, 'session');
  assert.equal(all(page, 'SessionBarMenuLayer').length, 1);
  assert.equal(back.back(), true);
  assert.equal(page.barMenu, 'none');
  assert.equal(all(page, 'SessionFindBar').length, 1);
  assert.equal(page.findQuery, 'needle');
  assert.equal(page.store.activeDraft.text, 'unsent');
  assert.equal(page.scroller, scroller);
  assert.equal(back.back(), false);
});

test('title actions reach the original sheets, inline rename and find; unavailable items stay hidden', () => {
  const { page, parts, store } = fixture();
  const labels = parts.sessionStrings('en');
  for (const [key, target] of [
    ['sessionInfo', 'info'], ['outlineAction', 'outline'], ['exportAction', 'export'],
    ['branchesAction', 'branches'], ['delegateAction', 'delegate'], ['sideChat', 'sideChat'],
  ]) {
    tap(page, 'Build report');
    if (!['sessionInfo', 'exportAction'].includes(key)) tap(page, labels.more);
    tap(page, labels[key]);
    assert.equal(page.activeSheetKind, target);
    assert.equal(page.sheetOpen, true);
    assert.equal(page.barMenu, 'none');
    page.sheetOpen = false;
  }
  tap(page, 'Build report');
  tap(page, labels.renameAction);
  assert.equal(page.renaming, true);
  assert.equal(page.renameDraft, 'Build report');
  const edit = all(page, 'TextInput').find(field => field.defaultFocus?.[0]);
  edit.onChange[0]('Renamed');
  assert.equal(page.renameDraft, 'Renamed');
  page.renaming = false;
  store.activeThread = { ...store.activeThread, agentId: 'codex', sideChat: undefined };
  store.activeSummary = { ...store.activeSummary, agentId: 'codex' };
  tap(page, 'Build report');
  tap(page, labels.more);
  assert.ok(!textOn(page).includes(labels.branchesAction));
  assert.ok(!textOn(page).includes(labels.sideChat));
  tap(page, 'back ' + labels.more);
  tap(page, labels.findInSession);
  assert.equal(page.finding, true);
  assert.equal(all(page, 'SessionFindBar').length, 1);
});

test('the title keeps all menu actions on both a regular session and a Bot work session', () => {
  for (const extra of [{}, { origin: 'bot_work', bot: { role: 'work', botId: 'bot', hostId: 'h1' } }]) {
    const labels = enabled => {
      const { page, parts, store } = fixture(enabled);
      store.activeSummary = { ...store.activeSummary, ...extra };
      store.canMuteHost = () => true;
      page.canForkSession = () => true;
      tap(page, 'Build report');
      const menu = mountedComponent(page, parts.SessionBarMenuLayer);
      const copy = parts.sessionStrings('en');
      const visible = () => {
        const whole = textOn(menu);
        return controls(menu).filter(b => b.label && b.label !== whole && !b.label.includes(copy.more));
      };
      const buttons = visible();
      if (enabled) {
        tap(menu, copy.more);
        buttons.push(...visible());
      }
      for (const label of [copy.forkAction, copy.newSubSession, copy.markAsUnread, copy.muteAction,
        copy.copySessionId, copy.archiveAction, copy.deleteAction]) {
        assert.ok(buttons.some(button => button.label.includes(label)), label);
      }
      // The renderer reuses row props across levels. Compare actions independently of the disclosure glyph.
      return buttons.map(button => button.label.replace(/ chevron-right$/, ''));
    };
    assert.deepEqual(labels(true).sort(), labels(false).sort());
  }
});

test('viewers, swarm, retry and back keep their own targets while finding on a narrow screen', () => {
  const { page, store, back } = fixture();
  const calls = [];
  page.finding = true;
  page.findQuery = 'search';
  page.strings = { language: 'zh-CN', retry: '重试', back: '返回' };
  page.isDark = true;
  store.textSizeIndex = 5;
  store.viewersForSession = () => [{ kind: 'device', name: 'Other phone' }];
  store.hasSwarmFor = () => true;
  store.activeHost = { ...store.activeHost, signal: 'offline' };
  page.onOpenSwarm = () => calls.push('swarm');
  page.handleRetrySession = () => calls.push('retry');
  page.onBack = () => calls.push('back');
  tap(page, 'eye 2');
  assert.equal(page.barMenu, 'viewers');
  assert.ok(textOn(page).includes('Other phone'));
  assert.equal(back.back(), true);
  assert.equal(page.barMenu, 'none');
  tap(page, 'swarm');
  tap(page, '重试');
  tap(page, 'back');
  assert.deepEqual(calls, ['swarm', 'retry', 'back']);
  assert.equal(page.findQuery, 'search');
  page.hideHeader = true;
  assert.equal(all(page, 'YuyuSessionHeader').length, 0);
  assert.equal(all(page, 'SessionFindBar').length, 1);
});

test('the original phone workbench still opens and closes with the new shell off', () => {
  const { shell } = fixture(false);
  shell.openSessionWorkbench('files');
  assert.equal(shell.phoneWorkbenchOpen, true);
  assert.deepEqual(shell.phoneWorkbenchTarget, { kind: 'files' });
  assert.equal(shell.workbenchOpen, false);
  assert.equal(shell.onBackPress(), true);
  assert.equal(shell.phoneWorkbenchOpen, false);
});

test('the tools button opens the shared workbench on phones, back closes it and long press restores the panel', () => {
  const { page, shell } = fixture();
  shell.viewportWidth = 390;
  shell.viewportHeight = 844;
  tap(page, 'panel');
  assert.equal(shell.workbenchOpen, true);
  assert.equal(shell.workbenchTarget, null);
  assert.equal(shell.phoneWorkbenchOpen, false);
  assert.equal(shell.onBackPress(), true);
  assert.equal(shell.workbenchOpen, false);
  const longPress = all(page, 'GlassButton').find(button => button.gesture);
  longPress.gesture[0].set.onAction[0]();
  assert.deepEqual(shell.workbenchTarget, { kind: 'files' });
  assert.equal(shell.onBackPress(), true);
  assert.equal(shell.workbenchOpen, false);
  shell.isSplitLayout = () => true;
  page.showPanelButton = false;
  assert.equal(controls(page).some(button => button.label === 'panel'), false);
  shell.openSessionWorkbench('changes');
  assert.deepEqual(shell.workbenchTarget, { kind: 'changes' });
  assert.equal(shell.phoneWorkbenchOpen, false);
  page.showPanelButton = true;
  page.onOpenWorkbench = undefined;
  tap(page, 'panel');
  assert.equal(page.barMenu, 'panel');
});

test('the tools grid keeps every target, the session actions, plugin panels and marketplace', () => {
  const { parts, store, page } = fixture();
  const targets = [];
  let picker;
  let market = false;
  const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
    ...parts, panelThread: () => store.activeThread,
    AddPluginPanelSheet: props => { picker = props; },
    pluginViewDeclTitle: view => view.title, pluginPanelTitle: plugin => plugin.name,
    getOpenedPluginPanelEntries: (_, entries) => entries, markPluginPanelOpened: noop,
  });
  const grid = Object.assign(new SessionWorkbenchGrid.struct(), {
    store, sessionId: page.sessionId, hostId: 'h1', palette, strings, projectPath: '/code',
    onSelectPanel: target => targets.push(target.kind), onSessionAction: action => targets.push(action),
    onOpenMarketplace: () => { market = true; },
  });
  const copy = parts.workbenchSwarmCopy('en');
  let hasSwarm = false;
  store.hasSwarmFor = () => hasSwarm;
  assert.ok(!textOn(grid).includes(copy.tileSwarm));
  hasSwarm = true;
  const plugin = { id: 'a/b', pluginId: 'a', viewId: 'b', view: { title: 'Inspector' }, plugin: { name: 'Dev' } };
  grid.openedPluginEntries = [plugin];
  const tiles = () => grid.tileRows().flat().map(tile => tile.kind);
  assert.deepEqual(tiles(), ['files', 'changes', 'terminal', 'browser', 'devices', 'computer',
    'swarm', 'board', 'artifacts', 'plugin', 'addPlugin']);
  const labels = textOn(grid);
  assert.match(labels, /Side chat.*Outline.*Sub-sessions.*Session info.*Requests/);
  for (const key of ['Files', 'Changes', 'Terminal', 'Browser', 'Devices', 'Computer', 'Board',
    'SubSessions', 'Requests', 'Artifacts', 'Swarm']) {
    tap(grid, copy['tile' + key]);
    assert.equal(targets.pop(), key[0].toLowerCase() + key.slice(1));
  }
  for (const key of ['SideChat', 'Outline', 'FindInSession', 'SessionInfo']) {
    tap(grid, copy['row' + key]);
    assert.equal(targets.pop(), key[0].toLowerCase() + key.slice(1));
  }
  tap(grid, 'Inspector');
  assert.equal(targets.pop(), 'plugin');
  tap(grid, copy.tileAddPanel);
  textOn(grid);
  picker.onSelectPanel(plugin);
  assert.equal(targets.pop(), 'plugin');
  tap(grid, copy.tileAddPanel);
  textOn(grid);
  picker.onOpenMarketplace();
  assert.equal(market, true);
});

function botPage(enabled = true, about = true) {
  const { parts, store, back } = fixture(enabled);
  const clicks = [];
  const chat = (id, title, time) => ({
    id, kind: id === 'main' ? 'main' : 'user', title, sessionId: id === 'main' ? 's' : id,
    createdAt: time, updatedAt: time, archived: false,
  });
  const bot = {
    id: 'helper', name: 'Helper', hostId: 'h1', handle: 'helper', agentId: 'pi',
    avatar: kit.defaultBotAvatar(), roleMarkdown: '', description: '', memoryCount: 0, status: 'idle', paused: false, activeCount: 0,
    mainSessionId: 's', defaultChatId: 'main', targets: [], createdAt: 10, updatedAt: 30,
    chats: [chat('main', 'Main', 1), chat('other', 'Second', 2), { ...chat('past', 'Old', 3), archived: true }],
  };
  Object.assign(store, {
    bots: [bot], isHostConnected: () => true,
    listMemory: async () => [], botMemoryProposals: async () => [], botSpaceList: async () => kit.emptyBotSpaceList(),
  });
  const page = Object.assign(new parts.BotChatPage.struct(), {
    store, hostId: 'h1', botId: 'helper', palette, strings, getUIContext,
    onAbout: about ? (...args) => clicks.push(args) : undefined,
    onArchivedChats: about ? (...args) => clicks.push(['archived', ...args]) : undefined,
    onBack: () => clicks.push('back'),
    onOpenSettings: (...args) => clicks.push(args), onOpenPanel: (...args) => clicks.push(args),
    startAndSwitchNewChat: () => clicks.push('new'), resetForChatSwitch: () => clicks.push('switch'),
  });
  const header = () => mountedComponent(page, parts.YuyuBotChatHeader);
  return { page, store, parts, back, clicks, header, bot };
}

test('Open Bot chat from a work session returns to the requesting chat on the owning computer', () => {
  const { page, parts, store } = fixture();
  store.hosts.push({ ...store.hosts[0], id: 'h2' });
  store.remoteAccessStatusByHost = { h1: { devices: [{ id: 'owner', twoWayHostId: 'h2' }] } };
  store.activeSummary = {
    ...store.activeSummary, origin: 'bot_work',
    bot: { role: 'work', botId: 'helper', homeHostId: 'owner', requestId: 'job' },
  };
  store.bots = [{
    hostId: 'h2', id: 'helper', name: 'Helper', defaultChatId: 'main',
    chats: [{ id: 'main', kind: 'main', sessionId: 'primary' }, { id: 'side', kind: 'user', sessionId: 'source' }],
  }];
  store.botRequests = [{ hostId: 'h2', botId: 'helper', id: 'job', source: { sessionId: 'source' } }];
  const opened = [];
  page.onOpenBot = (...args) => opened.push(['profile', ...args]);
  page.onOpenBotChat = (...args) => opened.push(['chat', ...args]);
  tap(page, 'Build report');
  tap(mountedComponent(page, parts.SessionBarMenuLayer), parts.sessionStrings('en').openBotChat);
  assert.deepEqual(opened, [['chat', 'h2', 'helper', 'side']]);
  assert.equal(page.barMenu, 'none');
  store.bots[0].defaultChatId = 'side';
  store.botRequests[0].source.sessionId = 'primary';
  tap(page, 'Build report');
  tap(mountedComponent(page, parts.SessionBarMenuLayer), parts.sessionStrings('en').openBotChat);
  assert.deepEqual(opened.at(-1), ['chat', 'h2', 'helper', 'main']);
});

test('the old Bot header still opens the switcher with the flag off or no profile route', () => {
  assert.equal(botPage(false, true).header(), undefined);
  for (const enabled of [false, true]) {
    const { page, clicks, header } = botPage(enabled, false);
    assert.equal(header(), undefined);
    assert.equal(all(page, 'BotStatusCapsuleButton').length, 1);
    tap(page, 'Main');
    assert.equal(page.switcherOpen, true);
    assert.deepEqual(clicks, []);
  }
});

function chatButton(header) {
  return all(header, 'Stack').find(node => node.bindPopup);
}

function selectBotChat(header, name) {
  const button = chatButton(header);
  assert.ok(button?.onClick && button.accessibilityText[0].includes('Helper'));
  assert.equal(button.bindPopup[0], false);
  button.onClick[0]();
  const [visible, options] = chatButton(header).bindPopup;
  assert.equal(visible, true);
  tap(Object.assign(Object.create(header), { build: () => options.builder.call(header) }), name);
  assert.equal(chatButton(header).bindPopup[0], false);
}

test('the Bot chat button opens the chooser and closes on dismissal or Back without leaving the chat', () => {
  const { header, back, clicks, parts } = botPage();
  const bar = header();
  const button = () => chatButton(bar);
  button().onClick[0]();
  assert.equal(button().bindPopup[0], true);
  button().bindPopup[1].onStateChange({ isVisible: false });
  assert.equal(button().bindPopup[0], false);
  button().onClick[0]();
  assert.equal(button().bindPopup[0], true);
  assert.equal(back.back(), true);
  assert.equal(button().bindPopup[0], false);
  parts.securityLock.isLocked = true;
  button().onClick[0]();
  assert.equal(button().bindPopup[0], false);
  assert.deepEqual(clicks, []);
});

test('Bot title opens this profile and the chat menu starts, selects and manages chats separately', () => {
  const { header, page, clicks, back, parts } = botPage();
  assert.equal(all(page, 'BotStatusCapsuleButton').length, 0);
  tap(header(), 'Helper');
  assert.deepEqual(clicks.pop(), ['h1', 'helper']);
  assert.equal(page.switcherOpen, false);
  selectBotChat(header(), 'New chat');
  assert.equal(clicks.pop(), 'new');
  selectBotChat(header(), 'star-filled Main chat check');
  assert.equal(clicks.length, 0);
  selectBotChat(header(), 'Second');
  assert.equal(page.currentChatId, 'other');
  assert.equal(clicks.pop(), 'switch');
  selectBotChat(header(), 'Archived chats');
  assert.deepEqual(clicks, [['archived', 'h1', 'helper']]);
  clicks.pop();
  assert.equal(page.archivedOpen, false);
  selectBotChat(header(), 'This chat');
  assert.equal(page.switcherOpen, true);
  assert.ok(textOn(page).includes(parts.sessionStrings('en').findInSession));
  let switcherOpenOnArchived = true;
  const openArchived = page.onArchivedChats;
  page.onArchivedChats = (...args) => {
    switcherOpenOnArchived = page.switcherOpen;
    openArchived(...args);
  };
  assert.ok(mountedComponent(page, parts.BotChatSwitcherSheet));
  tap(page, parts.botV2Strings('en').archivedChats);
  assert.equal(switcherOpenOnArchived, false);
  assert.equal(page.switcherOpen, false);
  assert.equal(page.archivedOpen, false);
  assert.deepEqual(clicks, [['archived', 'h1', 'helper']]);
  clicks.pop();
  textOn(page);
  page.switcherOpen = true;
  switcherOpenOnArchived = true;
  mountedComponent(page, parts.BotChatSwitcherSheet).onOpenArchived();
  assert.equal(switcherOpenOnArchived, false);
  assert.equal(page.switcherOpen, false);
  assert.equal(page.archivedOpen, false);
  assert.deepEqual(clicks, [['archived', 'h1', 'helper']]);
  clicks.pop();
  textOn(page);
  page.onArchivedChats = undefined;
  selectBotChat(header(), 'Archived chats');
  assert.equal(page.archivedOpen, true);
  assert.deepEqual(clicks, []);
  page.archivedOpen = false;
  textOn(page);
  selectBotChat(header(), 'This chat');
  assert.equal(page.switcherOpen, true);
  assert.ok(mountedComponent(page, parts.BotChatSwitcherSheet));
  tap(page, parts.botV2Strings('en').archivedChats);
  assert.equal(page.switcherOpen, false);
  assert.equal(page.archivedOpen, true);
  assert.deepEqual(clicks, []);
  page.archivedOpen = false;
  textOn(page);
  page.onArchivedChats = openArchived;
  selectBotChat(header(), 'This chat');
  assert.equal(page.switcherOpen, true);
  textOn(page);
  assert.equal(back.back(), true);
  assert.equal(page.switcherOpen, false);
  textOn(page);
  assert.deepEqual(clicks, []);
  assert.equal(back.back(), true);
  assert.equal(clicks.pop(), 'back');
});

test('an old Bot menu cannot open an archived chat or act after lock, account or computer changes', () => {
  const { header, page, bot, parts, store, clicks } = botPage();
  const entries = header().chats();
  assert.ok(!entries.some(row => row.name === 'Old'));
  const second = entries.find(row => row.name === 'Second');
  const create = entries.find(row => row.name === 'New chat');
  const archived = entries.find(row => row.name === 'Archived chats');
  assert.ok(archived);
  bot.chats[1].archived = true;
  second.action();
  parts.securityLock.isLocked = true;
  tap(header(), 'Helper');
  assert.deepEqual(header().chats(), []);
  create.action();
  archived.action();
  page.openArchivedChats();
  assert.deepEqual(clicks, []);
  assert.equal(page.archivedOpen, false);
  parts.securityLock.isLocked = false;
  parts.securityLock.lockCount++;
  create.action();
  archived.action();
  assert.deepEqual(clicks, [], 'a menu opened before locking is stale even after unlock');
  assert.equal(page.archivedOpen, false);
  const beforeSignOut = header().chats().find(row => row.name === 'New chat');
  const archivedBeforeSignOut = header().chats().find(row => row.name === 'Archived chats');
  parts.accountSession.sessionGeneration++;
  beforeSignOut.action();
  archivedBeforeSignOut.action();
  const fresh = header().chats().find(row => row.name === 'New chat');
  const archivedFresh = header().chats().find(row => row.name === 'Archived chats');
  store.hostConnectionGeneration = () => 999;
  fresh.action();
  archivedFresh.action();
  const archivedBeforeHost = header().chats().find(row => row.name === 'Archived chats');
  page.hostId = 'h2';
  store.bots = [{ ...bot, hostId: 'h2' }];
  textOn(page);
  assert.deepEqual(clicks.splice(0), ['switch']);
  archivedBeforeHost.action();
  assert.deepEqual(clicks, []);
  assert.equal(page.archivedOpen, false);
  page.hostId = 'h1';
  store.bots = [bot];
  textOn(page);
  assert.deepEqual(clicks.splice(0), ['switch']);
  assert.equal(page.currentChatId, 'main');
  assert.deepEqual(clicks, []);
  assert.equal(page.archivedOpen, false);
  const archivedBeforeRemove = header().chats().find(row => row.name === 'Archived chats');
  store.bots = [];
  archivedBeforeRemove.action();
  page.openArchivedChats();
  assert.deepEqual(clicks, []);
  assert.equal(page.archivedOpen, false);
  store.bots = [bot];
  textOn(page);
  store.isHostConnected = () => false;
  assert.equal(header().chats().find(row => row.name === 'New chat').disabled, true);
  bot.chats = undefined;
  assert.ok(!header().chats().some(row => row.name === 'New chat' && row.icon === 'plus'));
  page.aboutToDisappear();
  page.openArchivedChats();
  assert.deepEqual(clicks, []);
  assert.equal(page.archivedOpen, false);
});

test('the Bot tools still expose dispatch, panels, terminal and settings, and close before the page', () => {
  const { header, page, clicks, parts, back } = botPage();
  page.canOpenTerminal = () => true;
  tap(header(), 'more');
  assert.equal(page.columnOpen, true);
  const tools = mountedComponent(page, parts.BotColumnSheet);
  assert.equal(tools.showTerminal, true);
  const copy = parts.botV2Strings('en');
  for (const [tab, label] of [['tasks', copy.tasks], ['memory', copy.memory], ['space', copy.filesTab]]) {
    const sheet = mountedComponent(page, parts.BotColumnSheet);
    tap(sheet, label);
    assert.equal(sheet.selectedTab, tab);
    tap(sheet, copy.allChevron);
    assert.deepEqual(clicks.pop().slice(0, 3), ['h1', 'helper', tab]);
    assert.equal(page.columnOpen, false);
    tap(header(), 'more');
  }
  assert.equal(back.back(), true);
  assert.equal(page.columnOpen, false);
  textOn(page);
  assert.deepEqual(clicks, []);
  tap(header(), 'more');
  tap(mountedComponent(page, parts.BotColumnSheet), copy.terminalTab);
  assert.equal(page.terminalOf, 'h1/s');
  page.terminalOf = '';
  tap(header(), 'more');
  tap(mountedComponent(page, parts.BotColumnSheet), 'settings');
  assert.deepEqual(clicks.pop(), ['h1', 'helper', 'brain']);
  tap(header(), 'more');
  tap(mountedComponent(page, parts.BotColumnSheet), parts.botStrings('en').quickDispatch);
  assert.equal(page.quickDispatchOpen, true);
});

test('Bot headers distinguish a plain label from active and waiting work in both themes', () => {
  const { header } = botPage();
  const bar = header();
  const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
  for (const colors of [LIGHT_PALETTE, DARK_PALETTE]) {
    Object.assign(bar, { palette: colors, badge: 'Assistant', online: true, active: 3, waiting: 0 });
    const label = text => textNodes(bar).find(node => node.text === text).set;
    assert.equal(label('Assistant').backgroundColor[0], colors.subtle);
    assert.deepEqual([label('3').fontColor[0], label('3').backgroundColor[0]], [colors.att, colors.attTint]);
    bar.waiting = 2;
    assert.deepEqual([label('2').fontColor[0], label('2').backgroundColor[0]], ['Color.White', colors.attDot]);
  }
});

test('only other unarchived conversations contribute to the chat button count', () => {
  const { header, store } = botPage();
  const bar = header();
  const sessions = new Map();
  store.findSession = id => sessions.get(id);
  for (const id of ['h1/s', 'h1/past']) sessions.set(id, { unread: true });
  assert.equal(bar.otherCount(), 0);
  sessions.set('h1/other', { attention: 'permission' });
  assert.equal(bar.otherCount(), 1);
  assert.match(textOn(bar), /chat 1 /);
  sessions.set('h1/other', { unread: true });
  assert.equal(bar.otherCount(), 1);
});

test('the chat picker prioritizes a request, work, unread status and then the time', () => {
  const { header, store, parts, bot } = botPage();
  bot.chats[1].updatedAt = Date.now();
  const bar = header();
  const other = { pendingRequestCount: 1, phase: 'running', unread: true };
  store.findSession = id => id === 'h1/other' ? other : undefined;
  const status = () => bar.chats().find(row => row.name === 'Second').value;
  assert.equal(bar.chats()[0].name, 'Main chat');
  assert.equal(status(), parts.botV2Strings('en').waitingForYou);
  other.pendingRequestCount = 0;
  assert.equal(status(), 'Working');
  other.phase = 'idle';
  assert.equal(status(), 'Unread');
  other.unread = false;
  assert.equal(status(), parts.shortRowTimeText(bot.chats[1].updatedAt, 'en'));
  bar.chatId = 'other';
  assert.equal(status(), '');
});

test('the new title groups names before reading tools and puts the remaining actions last', () => {
  const { page, parts, store } = fixture();
  store.canMuteHost = () => true;
  page.canForkSession = () => true;
  tap(page, 'Build report');
  const menu = mountedComponent(page, parts.SessionBarMenuLayer);
  const buttons = textOn(menu);
  const copy = parts.sessionStrings('en');
  const first = ['renameAction', 'muteAction', 'findInSession', 'sessionInfo', 'exportAction',
    'more', 'archiveAction', 'deleteAction'];
  const rest = ['outlineAction', 'newSubSession', 'forkAction', 'delegateAction', 'markAsUnread', 'copySessionId'];
  const ordered = (text, keys) => {
    let previous = -1;
    for (const key of keys) {
      const index = text.indexOf(copy[key]);
      assert.ok(index > previous, key + ' in ' + text);
      previous = index;
    }
  };
  ordered(buttons, first);
  for (const key of rest) assert.ok(!buttons.includes(copy[key]), key);
  tap(menu, copy.more);
  const more = textOn(menu);
  ordered(more, rest);
  for (const key of first.filter(key => key !== 'more')) assert.ok(!more.includes(copy[key]), key);
});

test('task steps open their owning task from the new title on the same computer', () => {
  for (const enabled of [false, true]) {
    const { page, parts, store } = fixture(enabled);
    const calls = [];
    page.onOpenTask = (...args) => calls.push(args);
    store.activeSummary = { ...store.activeSummary, task: { taskId: 'task-a', stepId: 'step', roundId: '1' } };
    tap(page, 'Build report');
    const menu = mountedComponent(page, parts.SessionBarMenuLayer);
    assert.equal(textOn(menu).includes('Open task'), enabled);
    if (!enabled) continue;
    tap(menu, 'Open task');
    assert.deepEqual(calls, [['h1', 'task-a']]);
    assert.equal(page.barMenu, 'none');
  }
});

test('only the new drawer hides unavailable session actions and keeps panels without a row handler', () => {
  for (const enabled of [true, false]) {
    const { parts, page, store } = fixture(enabled);
    const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
      ...parts, panelThread: () => store.activeThread,
    });
    store.activeThread.sideChat = undefined;
    store.botSessions[0].origin = 'subagent';
    const grid = Object.assign(new SessionWorkbenchGrid.struct(), {
      store, palette, strings, sessionId: page.sessionId, hostId: 'h1', onSessionAction: noop,
    });
    const copy = parts.workbenchSwarmCopy('en');
    assert.equal(textOn(grid).includes(copy.rowSideChat), !enabled);
    assert.equal(textOn(grid).includes(copy.tileSubSessions), !enabled);
    assert.equal(grid.tileRows().flat().some(t => t.kind === 'requests'), !enabled);
    grid.onSessionAction = undefined;
    assert.ok(grid.tileRows().flat().some(t => t.kind === 'requests'));
  }
});

test('a session opens its active project or explicit scratch space on its own computer', () => {
  for (const [extra, path] of [[{}, '/code'], [{ scratch: true }, null], [{ parentId: 'other' }, '/code']]) {
    const { page, store, parts } = fixture();
    const opened = [];
    page.onOpenProject = (...args) => opened.push(args);
    store.activeSummary = { ...store.activeSummary, ...extra };
    store.hostProjectsByHost = { h1: [{ path: '/code', name: 'Code' }] };
    tap(page, 'Build report');
    tap(mountedComponent(page, parts.SessionBarMenuLayer), 'Open project');
    assert.deepEqual(opened, [['h1', path]]);
    assert.equal(page.barMenu, 'none');
  }
});

test('only the new menu offers an existing project, and a stale menu cannot open it', () => {
  for (const [enabled, extra] of [[false, {}], [true, { origin: 'bot_main' }], [true, { origin: 'routine' }],
    [true, { origin: 'bot_work' }], [true, { task: { taskId: 'task' } }], [true, { projectPath: '/missing' }],
    [true, { projectPath: '/old' }]]) {
    const { page, store } = fixture(enabled);
    page.onOpenProject = assert.fail;
    store.activeSummary = { ...store.activeSummary, ...extra };
    store.hostProjectsByHost = { h1: [{ path: '/code' }, { path: '/old', archivedAt: 1 }] };
    tap(page, 'Build report');
    assert.doesNotMatch(textOn(page), /Open project/);
  }
  const { page, store } = fixture();
  store.hostProjectsByHost = { h1: [{ path: '/code' }] };
  page.onOpenProject = assert.fail;
  tap(page, 'Build report');
  const open = controls(page).find(button => button.label.includes('Open project'));
  assert.ok(open);
  store.hostProjectsByHost = {};
  open.press();
});

test('going to the project pops only an immediately preceding matching route', () => {
  const { shell } = fixture();
  const actions = [];
  shell.openProject = (...args) => actions.push(args);
  shell.popRoute = () => actions.push('back');
  const project = { kind: 'project', hostId: 'h1', projectPath: '/code' };
  const session = { kind: 'session', sessionId: 'h1/s' };
  shell.navStack = [project, session];
  shell.openSessionProject('h1', '/code');
  shell.openSessionProject('h2', '/code');
  shell.openSessionProject('h1', '/other');
  shell.openSessionProject('h1', null);
  shell.navStack = [{ kind: 'noProject', hostId: 'h1' }, session];
  shell.openSessionProject('h1', null);
  shell.navStack = [project, { kind: 'search' }, session];
  shell.openSessionProject('h1', '/code');
  shell.navStack = [];
  shell.openSessionProject('h1', '/code');
  assert.deepEqual(actions, ['back', ['h2', '/code'], ['h1', '/other'], ['h1', null], 'back',
    ['h1', '/code'], ['h1', '/code']]);
});

test('back climbs one menu level and reopening the title never restores More', () => {
  const { page, parts, back } = fixture();
  const copy = parts.sessionStrings('en');
  tap(page, 'Build report');
  tap(page, copy.more);
  assert.ok(textOn(page).includes(copy.copySessionId));
  assert.equal(back.back(), true);
  assert.equal(page.barMenu, 'session');
  assert.ok(!textOn(page).includes(copy.copySessionId));
  tap(page, copy.more);
  tap(page, copy.outlineAction);
  assert.equal(page.barMenu, 'none');
  page.sheetOpen = false;
  textOn(page);
  tap(page, 'Build report');
  assert.ok(!textOn(page).includes(copy.copySessionId));
  assert.equal(back.back(), true);
  assert.equal(page.barMenu, 'none');
});

test('quick dispatch closes on Bot removal but keeps its editor until reconnection resolves the Bot', () => {
  for (const change of ['removed', 'restored', 'removed offline', 'account']) {
    const { page, header, store, bot, parts } = botPage();
    let online = true;
    let generation = 1;
    let owner = 'first';
    let loaded = false;
    store.isHostConnected = () => online;
    store.hostConnectionGeneration = () => generation;
    store.overviewResolutionScope = () => owner;
    store.hasCurrentBotList = () => loaded;
    tap(header(), 'more');
    tap(mountedComponent(page, parts.BotColumnSheet), parts.botStrings('en').quickDispatch);
    assert.equal(page.quickDispatchOpen, true);
    store.bots = [];
    if (change === 'account') owner = 'second';
    if (change === 'restored' || change === 'removed offline') {
      online = false;
      page.onStoreChanged();
      assert.equal(page.quickDispatchOpen, true);
      assert.equal(all(page, 'BotQuickDispatchSheet').length, 1);
      generation++;
      online = true;
      page.onStoreChanged();
      assert.equal(page.quickDispatchOpen, true);
      assert.equal(all(page, 'BotQuickDispatchSheet').length, 1);
      loaded = true;
      if (change === 'restored') store.bots = [bot];
    }
    page.onStoreChanged();
    assert.equal(page.quickDispatchOpen, change === 'restored', change);
    if (change !== 'restored') assert.ok(textOn(page).includes(parts.botStrings('en').botNotFound));
  }
});

for (const reason of ['deletion', 'refresh', 'account change']) {
  test('a mounted Bot header can redraw while its Bot is missing after ' + reason, () => {
    const { page, store, header, bot, parts, clicks } = botPage();
    const bar = header();
    const oldMenu = bar.chats().find(row => row.name === 'New chat');
    assert.match(textOn(bar), /Helper/);
    if (reason === 'account change') parts.accountSession.sessionGeneration++;
    store.bots = [];
    // ArkUI can update the child prop before it retires the old branch of the parent.
    bar.bot = page.liveBot();
    assert.doesNotMatch(textOn(bar), /Helper|Main/);
    assert.deepEqual(bar.chats(), []);
    oldMenu.action();
    assert.deepEqual(clicks, []);
    assert.ok(textOn(page).includes(parts.botStrings('en').botNotFound));
    assert.equal(header(), undefined);
    if (reason === 'refresh') {
      store.bots = [{ ...bot, name: 'Restored' }];
      assert.match(textOn(header()), /Restored/);
    }
  });
}
