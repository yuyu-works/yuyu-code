import { formatCount } from '../main/ets/state/CountWords.ts';
// Verifies HarmonyOS Bot home-host views re-render after the first frame when cross-host
// ownership arrives late (remote.status / Bots list) or when the owning host is removed.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { usageLimitsClosest } from '../main/ets/state/UsageLimitsModel.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as requestStore from '../main/ets/state/RequestStore.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

const HOST_A = 'host-mac-studio';
const HOST_B = 'host-mac-mini';
const DEVICE_A = 'dev-client-studio';
const BOT_ID = 'bot-shared-dev';

let drawnAvatars = [];

const baseParts = {
  ...kit,
  personalAgentCopy,
  PendingActionTracker,
  pendingErrorMessage,
  scaledFont: (size) => size,
  MONO_FONT_FAMILY: 'monospace',
  BOTTOM_INSET_KEY: 'bottomInset',
  showAppToast: () => {},
  agentMarkMedia: () => '',
  showsAskedAccess: () => false,
  grantLevelShort: () => '',
  grantLevelTitle: () => '',
  sshLevelTitle: () => '',
  BotAvatarView: (props) => { drawnAvatars.push(props); },
};
for (const path of [
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/HomeNewSessionStrings.ets',
  'theme/RequestStrings.ets',
  'theme/Strings.ets',
]) {
  Object.assign(baseParts, load(path, baseParts));
}

const { BotWorkReadOnlyBar } = load('components/BotThreadCardsV2.ets', baseParts);
const { ProjectBotsAtWorkSheet } = load('components/ProjectBotsAtWorkSheet.ets', baseParts);

function renderSnapshot(page) {
  drawnAvatars = [];
  const text = textOn(page);
  const avatars = drawnAvatars.slice();
  return { text, avatars };
}

function makeHost(id, name) {
  return {
    id,
    name,
    version: '0.2.6',
    platform: 'darwin',
    connection: 'direct',
    signal: 'connected',
    latencyMs: 5,
    addresses: [],
    activeSessions: 1,
    needsYouCount: 0,
    pairedAt: 1000,
  };
}

function makeBot(hostId, name, updatedAt = 2000) {
  return {
    id: BOT_ID,
    hostId,
    name,
    handle: 'dev',
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    status: 'running',
    createdAt: 1000,
    updatedAt,
    chats: [{ id: 'main', kind: 'main', sessionId: 'main-s', title: 'Main', archived: false, createdAt: 1000, updatedAt }],
    mainSessionId: 'main-s',
    defaultChatId: 'main',
    activeCount: 1,
  };
}

function makeCrossWorkSession() {
  return {
    id: `${HOST_B}/work-1`,
    hostId: HOST_B,
    title: 'Fix cross-host refresh',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    projectPath: '/repo',
    projectName: 'repo',
    phase: 'running',
    origin: 'bot_work',
    updatedAt: 5000,
    pendingRequestCount: 0,
    bot: {
      botId: BOT_ID,
      role: 'work',
      botName: 'Snapshot Bot',
      homeHostId: DEVICE_A,
    },
  };
}

function makeCrossWorkThread() {
  return {
    id: `${HOST_B}/work-1`,
    title: 'Fix cross-host refresh',
    agentId: 'claude-code',
    status: 'running',
    origin: 'bot_work',
    entries: [],
  };
}

function makeStore({ withRemoteStatus }) {
  const { store } = openApp(new Map(), {
    ...botHelpers,
    ...requestStore,
    writeAppearancePref: () => {},
    writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent',
    APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null },
  });
  store.hosts = [makeHost(HOST_A, 'Studio'), makeHost(HOST_B, 'Mini')];
  // Both hosts carry a synced Bot with the same ID so fallback bugs show up immediately.
  store.bots = [
    makeBot(HOST_A, 'Studio Alpha'),
    makeBot(HOST_B, 'Mini Impostor'),
  ];
  store.botSessions = [makeCrossWorkSession()];
  if (withRemoteStatus) {
    store.remoteAccessStatusByHost = {
      [HOST_B]: {
        enabled: true,
        devices: [{ id: DEVICE_A, name: 'Studio', twoWayHostId: HOST_A }],
      },
    };
  }
  return store;
}

test('BotWorkReadOnlyBar updates after first frame when remote.status arrives late', () => {
  const store = makeStore({ withRemoteStatus: false });
  const told = [];
  const bar = open(BotWorkReadOnlyBar, {
    store,
    sessionId: `${HOST_B}/work-1`,
    summary: makeCrossWorkSession(),
    thread: makeCrossWorkThread(),
    online: true,
    palette: {},
    lang: 'en',
    isDark: false,
    onTellBot: (hostId, botId, chatId) => told.push({ hostId, botId, chatId }),
  });

  // First frame: remote.status has not arrived yet, so the sender deviceId is unresolved.
  const first = renderSnapshot(bar);
  assert.equal(first.avatars.length, 0);
  assert.ok(first.text.includes('Snapshot Bot'));
  assert.ok(!first.text.includes('Tell '));

  // Second frame: remote.status arrives with twoWayHostId -> HOST_A.
  store.remoteAccessStatusByHost = {
    [HOST_B]: {
      enabled: true,
      devices: [{ id: DEVICE_A, name: 'Studio', twoWayHostId: HOST_A }],
    },
  };

  const second = renderSnapshot(bar);
  assert.equal(second.avatars.length, 1);
  assert.equal(second.avatars[0].botHostId, HOST_A);
  assert.equal(second.avatars[0].fallbackName, 'Studio Alpha');
  assert.ok(second.text.includes('Studio Alpha'));
  const tellControl = controls(bar).find((c) => c.label.includes('Tell Studio Alpha'));
  assert.ok(tellControl, 'expected Tell Studio Alpha button after remote.status arrives');
  tellControl.press();
  assert.deepEqual(told, [{ hostId: HOST_A, botId: BOT_ID, chatId: 'main' }]);
});

test('BotWorkReadOnlyBar drops avatar and Tell button after first frame when home host is removed', () => {
  const store = makeStore({ withRemoteStatus: true });
  const bar = open(BotWorkReadOnlyBar, {
    store,
    sessionId: `${HOST_B}/work-1`,
    summary: makeCrossWorkSession(),
    thread: makeCrossWorkThread(),
    online: true,
    palette: {},
    lang: 'en',
    isDark: false,
  });

  // First frame: resolved to HOST_A.
  const first = renderSnapshot(bar);
  assert.equal(first.avatars.length, 1);
  assert.equal(first.avatars[0].botHostId, HOST_A);
  assert.ok(first.text.includes('Tell Studio Alpha'));

  // Second frame: HOST_A is removed from paired hosts.
  store.hosts = store.hosts.filter((h) => h.id !== HOST_A);
  store.bots = store.bots.filter((b) => b.hostId !== HOST_A);

  const second = renderSnapshot(bar);
  assert.equal(second.avatars.length, 0);
  assert.ok(second.text.includes('Snapshot Bot'));
  assert.ok(!second.text.includes('Tell '));
});

test('ProjectBotsAtWorkSheet updates row after first frame when remote.status arrives late', () => {
  const store = makeStore({ withRemoteStatus: false });
  const opened = [];
  const sheet = open(ProjectBotsAtWorkSheet, {
    store,
    projectName: 'repo',
    workSessions: [makeCrossWorkSession()],
    palette: {},
    lang: 'en',
    isDark: false,
    onOpenBot: (hostId, botId) => opened.push({ hostId, botId }),
  });

  // First frame: unresolved -> no avatar, snapshot name, no Open <Bot> button.
  const first = renderSnapshot(sheet);
  assert.equal(first.avatars.length, 0);
  assert.ok(first.text.includes('Snapshot Bot'));
  assert.ok(!first.text.includes('Open Studio Alpha'));

  // Second frame: remote.status arrives -> row re-renders with HOST_A's Bot and Open button.
  store.remoteAccessStatusByHost = {
    [HOST_B]: {
      enabled: true,
      devices: [{ id: DEVICE_A, name: 'Studio', twoWayHostId: HOST_A }],
    },
  };

  const second = renderSnapshot(sheet);
  assert.equal(second.avatars.length, 1);
  assert.equal(second.avatars[0].botHostId, HOST_A);
  assert.equal(second.avatars[0].fallbackName, 'Studio Alpha');
  assert.ok(second.text.includes('Studio Alpha'));
  const openBtn = controls(sheet).find((c) => c.label.includes('Open Studio Alpha'));
  assert.ok(openBtn, 'expected Open Studio Alpha button after remote.status arrives');
  openBtn.press();
  assert.deepEqual(opened, [{ hostId: HOST_A, botId: BOT_ID }]);
});

test('ProjectBotsAtWorkSheet drops avatar and Open button after first frame when home host is removed', () => {
  const store = makeStore({ withRemoteStatus: true });
  const sheet = open(ProjectBotsAtWorkSheet, {
    store,
    projectName: 'repo',
    workSessions: [makeCrossWorkSession()],
    palette: {},
    lang: 'en',
    isDark: false,
  });

  // First frame: resolved to HOST_A.
  const first = renderSnapshot(sheet);
  assert.equal(first.avatars.length, 1);
  assert.equal(first.avatars[0].botHostId, HOST_A);
  assert.ok(first.text.includes('Open Studio Alpha'));

  // Second frame: HOST_A is removed from paired hosts.
  store.hosts = store.hosts.filter((h) => h.id !== HOST_A);
  store.bots = store.bots.filter((b) => b.hostId !== HOST_A);

  const second = renderSnapshot(sheet);
  assert.equal(second.avatars.length, 0);
  assert.ok(second.text.includes('Snapshot Bot'));
  assert.ok(!second.text.includes('Open Studio Alpha'));
});

const projectParts = {
  ...workflowParts(), formatCount, homeWorkflowLine: () => undefined,
  ...baseParts, IOS_PARITY_UI: false,
  botWorkAskedInChats: () => new Set(),
  openRequestHeadline: () => '',
  archiveSessionOnly: () => {},
  copyResumeCommandToClipboard: () => {},
  homeNodeKey: (node) => node.id,
  openPullRequestLink: () => {},
  primaryPullRequestOf: () => undefined,
  userSubSessionsOf: () => [],
  rowDustCoordinator: { has: () => false },
};
Object.assign(projectParts, load('theme/ProjectStrings.ets', projectParts));
const { ProjectPage } = load('pages/ProjectPage.ets', projectParts);

test('ProjectPage active Bots pill renders same-ID Bots from two hosts without key collision and refreshes', () => {
  const store = makeStore({ withRemoteStatus: false });
  const localWork = {
    id: `${HOST_B}/work-local`,
    hostId: HOST_B,
    title: 'Local Bot job',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    projectPath: '/repo',
    projectName: 'repo',
    phase: 'running',
    origin: 'bot_work',
    updatedAt: 4000,
    pendingRequestCount: 0,
    bot: { botId: BOT_ID, role: 'work', botName: 'Mini Local' },
  };
  store.botSessions = [localWork, makeCrossWorkSession()];
  const page = open(ProjectPage, {
    store,
    hostId: HOST_B,
    initialPath: '/repo',
    palette: {},
    strings: { language: 'en' },
    isDark: false,
  });
  try {
  // First frame: only local HOST_B Bot resolves.
  const first = renderSnapshot(page);
  assert.equal(first.avatars.length, 1);
  assert.equal(first.avatars[0].botHostId, HOST_B);
  assert.equal(first.avatars[0].fallbackName, 'Mini Impostor');

  // Second frame: remote.status arrives so HOST_A's Bot with the same ID joins the pill.
  store.remoteAccessStatusByHost = {
    [HOST_B]: {
      enabled: true,
      devices: [{ id: DEVICE_A, name: 'Studio', twoWayHostId: HOST_A }],
    },
  };
  const second = renderSnapshot(page);
  assert.equal(second.avatars.length, 2);
  assert.deepEqual(
    second.avatars.map((a) => `${a.botHostId}:${a.fallbackName}`),
    [`${HOST_B}:Mini Impostor`, `${HOST_A}:Studio Alpha`],
  );

  // Third frame: HOST_A's Bot renames and updates timestamp -> pill refreshes.
  store.bots = [
    makeBot(HOST_A, 'Studio Renamed', 9000),
    makeBot(HOST_B, 'Mini Impostor', 2000),
  ];
  const third = renderSnapshot(page);
  assert.deepEqual(
    third.avatars.map((a) => `${a.botHostId}:${a.fallbackName}`),
    [`${HOST_B}:Mini Impostor`, `${HOST_A}:Studio Renamed`],
  );
  } finally {
    page.aboutToDisappear?.();
  }
});

test('ProjectPage search also finds workflows in the record', () => {
  const store = makeStore({ withRemoteStatus: false });
  const chat = { id: `${HOST_B}/notes`, hostId: HOST_B, title: 'Notes', agentId: 'codex', projectPath: '/repo',
    projectName: 'repo', phase: 'idle', origin: 'user', updatedAt: 4000, createdAt: 1000, pendingRequestCount: 0 };
  const stopped = (id, title) => ({ id, hostId: HOST_B, title, status: 'cancelled', at: 1, agents: [], projectPath: '/repo',
    projectName: 'repo', steps: [{ id: 'one', name: 'Outline', rounds: 1, state: 'not_reached', startedAt: 1, endedAt: 2 }],
    from: { sessionId: 'notes' }, createdAt: 1000, updatedAt: 3000, endedAt: 3000 });
  store.sessions = [chat];
  store.botSessions = [];
  store.tasks = [stopped('export', 'Export'), stopped('rename', 'Rename')];
  const opened = [];
  const { ProjectPage } = load('pages/ProjectPage.ets',
    { ...projectParts, terminalPageText: () => ({}), ...load('components/WorkflowRecord.ets', projectParts) });
  const page = open(ProjectPage, { store, hostId: HOST_B, initialPath: '/repo', palette: {}, strings: { language: 'en' },
    onOpenTask: (...args) => opened.push(args) });
  try {
    const record = projectParts.returnCopy('en').record;
    assert.doesNotMatch(textOn(page), /Export|Rename/);
    all(page, 'TextInput')[0].onChange[0]('export');
    assert.ok(textOn(page).includes(record + ' 1'));
    assert.doesNotMatch(textOn(page), /Rename/);
    controls(page).find(c => c.label.includes('Export')).press();
    assert.deepEqual(opened, [[HOST_B, 'export']]);
    all(page, 'TextInput')[0].onChange[0]('notes');
    assert.ok(!textOn(page).includes(record));
  } finally {
    page.aboutToDisappear?.();
  }
});

const threadRefParts = {
  ...baseParts,
  themeCodeFontFamily: () => 'monospace',
  YUYU_ICON_PATHS: new Map(),
  SESSION_ICON_PATHS: new Map(),
  drawing: { Canvas: function() { return new Proxy({}, { get: () => () => {} }); }, Pen: function() { return new Proxy({}, { get: () => () => {} }); }, Brush: function() { return new Proxy({}, { get: () => () => {} }); }, Path: function() { return new Proxy({}, { get: () => () => {} }); }, CapStyle: { ROUND_CAP: 1 } },
  text: {},
  pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: () => ({}), getSystemPasteboard: () => ({ setData: async () => {} }) },
  image: { createPixelMapSync: () => ({}), PixelMapFormat: { RGBA_8888: 3 }, AlphaType: { PREMUL: 2 } },
  YuyuIcon: () => {},
  botStrings: () => ({ botWorkspace: 'Bot workspace' }),
};
Object.assign(threadRefParts, load('theme/ThreadRefStrings.ets', threadRefParts));
const { ThreadRefDetailsSheet } = load('components/ThreadRefViews.ets', threadRefParts);
const { ThreadRefDirectory } = load('state/ThreadRefDirectory.ets', {
  ...threadRefParts,
  ...botHelpers,
});

test('ThreadRefDetailsSheet resolves paired device homeHostId and never picks same-ID Bot on session host', () => {
  const store = makeStore({ withRemoteStatus: true });
  const crossSess = makeCrossWorkSession();
  const unknownSess = {
    ...makeCrossWorkSession(),
    id: `${HOST_B}/work-unknown`,
    title: 'Unknown sender work',
    bot: {
      botId: BOT_ID,
      role: 'work',
      botName: 'Snapshot Bot',
      homeHostId: 'dev-unpaired-host-c',
    },
  };
  store.botSessions = [crossSess, unknownSess];
  store.activeSessionId = `${HOST_B}/some-thread`;

  const dir = new ThreadRefDirectory();
  try {
    const crossSheet = open(ThreadRefDetailsSheet, {
      store,
      target: { kind: 'session', hostId: undefined, id: 'work-1', link: 'kettu://session/work-1' },
      palette: { ink: '#111111', ink2: '#444444', ink3: '#777777', attDot: '#ff0000', fox: '#ff8800', ok: '#00aa00', err: '#cc0000', subtle: '#eeeeee', lineSubtle: '#dddddd', card: '#ffffff', onFill: '#ffffff', inkFill: '#111111' },
      language: 'en',
      isDark: false,
      directory: dir,
      getUIContext: () => ({ vp2px: (v) => v, fp2px: (v) => v }),
    });
    const crossText = textOn(crossSheet);
    assert.ok(crossText.includes('Studio Alpha'), `expected Studio Alpha, got: ${crossText}`);
    assert.ok(!crossText.includes('Mini Impostor'), `must not show Mini Impostor, got: ${crossText}`);

    const unknownSheet = open(ThreadRefDetailsSheet, {
      store,
      target: { kind: 'session', hostId: undefined, id: 'work-unknown', link: 'kettu://session/work-unknown' },
      palette: { ink: '#111111', ink2: '#444444', ink3: '#777777', attDot: '#ff0000', fox: '#ff8800', ok: '#00aa00', err: '#cc0000', subtle: '#eeeeee', lineSubtle: '#dddddd', card: '#ffffff', onFill: '#ffffff', inkFill: '#111111' },
      language: 'en',
      isDark: false,
      directory: dir,
      getUIContext: () => ({ vp2px: (v) => v, fp2px: (v) => v }),
    });
    const unknownText = textOn(unknownSheet);
    assert.ok(unknownText.includes('Snapshot Bot'), `expected Snapshot Bot, got: ${unknownText}`);
    assert.ok(!unknownText.includes('Mini Impostor'), `must not show Mini Impostor, got: ${unknownText}`);
  } finally {
    dir.dispose();
  }
});

test('SessionDetailPage openThreadRef resolves paired device homeHostId and blocks unpaired Bot chat', () => {
  const dirMod = load('state/ThreadRefDirectory.ets', {
    ...threadRefParts,
    ...botHelpers,
  });
  assert.equal(typeof dirMod.resolveThreadRefBotChat, 'function', 'expected resolveThreadRefBotChat helper');
  const store = makeStore({ withRemoteStatus: true });
  const mainOnA = {
    id: `${HOST_B}/main-s`,
    hostId: HOST_B,
    title: 'Main chat',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    projectPath: '',
    projectName: '',
    phase: 'idle',
    origin: 'bot_main',
    updatedAt: 5000,
    pendingRequestCount: 0,
    bot: { botId: BOT_ID, role: 'main', botName: 'Snapshot Bot', homeHostId: DEVICE_A },
  };
  const resolved = dirMod.resolveThreadRefBotChat(store, mainOnA);
  assert.deepEqual(resolved, { hostId: HOST_A, botId: BOT_ID, chatId: 'main' });

  const unknownMain = {
    ...mainOnA,
    bot: { botId: BOT_ID, role: 'main', botName: 'Snapshot Bot', homeHostId: 'dev-unpaired-c' },
  };
  assert.equal(dirMod.resolveThreadRefBotChat(store, unknownMain), undefined);
});

test('ProjectPage counts owned paths once and checks actual session IDs before removal', async () => {
  const store = makeStore({ withRemoteStatus: true });
  const owner = { path: '/main', folders: ['/shared/'], repositories: [{ path: '/repo' }] };
  store.hostProjectsByHost = { [HOST_A]: [{ path: '/shared' }], [HOST_B]: [owner] };
  const session = (id, projectPath, extra = {}) => ({
    id: `${HOST_B}/${id}`, hostId: HOST_B, projectName: 'work', projectPath, phase: 'idle',
    updatedAt: 100, pendingRequestCount: 0, ...extra,
  });
  store.sessions = [
    session('folder', '/shared', { phase: 'running' }),
    session('repo', '/repo/', { pendingRequestCount: 1, phase: 'needs_you' }),
    session('scratch', '/repo', { scratch: true }),
    session('else', '/other', { pendingRequestCount: 1 }),
    session('other', '/shared', { id: `${HOST_A}/other`, hostId: HOST_A, phase: 'running' }),
  ];
  store.archivedSessions = [session('old', '/shared', { archivedAt: 200 })];
  store.isHostConnected = () => true;
  const checked = [];
  store.fetchRunningWork = async (host, ids) => {
    checked.push([host, [...ids].sort()]);
    const work = { turn: true, waiting: 0, commands: [], tasks: [], subagents: [] };
    return [{ ...work, sessionId: 'repo' }, { ...work, sessionId: 'repo' }];
  };
  const page = open(ProjectPage, { store, hostId: HOST_B, initialPath: '/main', strings: { language: 'en' } });
  try {
    assert.equal(page.countForPath('/main'), 2);
    assert.equal(page.countForPath(null), 1);
    assert.equal(page.countForPath('/other'), 1);
    assert.equal(page.archivedCountInProject(), 1);
    const owners = kit.activeProjectOwnerByPath([owner]);
    const facets = kit.archivedProjectFacets(store.archivedSessions, String, 'None', owners);
    assert.equal(facets[0].filter.path, '/main');
    assert.deepEqual(kit.filterArchivedSessions(store.archivedSessions, facets[0].filter,
      undefined, '', String, String, owners), store.archivedSessions);
    assert.equal(store.archivedSessions[0].projectPath, '/shared');
    assert.equal(page.waitingElsewhere(), 1);
    assert.deepEqual(page.activeBotWorkSessions().map((s) => s.id), [`${HOST_B}/work-1`]);
    await page.beginRemoveProject();
    assert.deepEqual(checked, [[HOST_B, [`${HOST_B}/folder`, `${HOST_B}/repo`]]]);
    assert.equal(page.removeRunningCount, 2);
    assert.equal(page.showRemoveConfirm, true);
    page.showRemoveConfirm = false;
    const late = page.beginRemoveProject();
    page.switchProjectInPlace('/other');
    await late;
    assert.equal(page.showRemoveConfirm, false);
  } finally {
    page.aboutToDisappear();
  }
});

const { ArchivedSessionsPage } = load('pages/ArchivedSessionsPage.ets', projectParts);

for (const [source, link] of [
  ['folder', { folders: ['/work/web/'] }],
  ['repository', { repositories: [{ path: '/work/web/' }] }],
]) {
  for (const first of ['parent', 'primary']) {
    test(`ProjectPage keeps the primary project over a linked ${source} (${first} first)`, async () => {
      const store = makeStore({ withRemoteStatus: false });
      const parent = { path: '/work', name: 'Work', ...link };
      const web = { path: '/work/web', name: 'Web' };
      const projects = first === 'parent' ? [parent, web] : [web, parent];
      store.hostProjectsByHost = { [HOST_B]: projects };
      const live = {
        id: `${HOST_B}/live`, hostId: HOST_B, projectName: web.name, projectPath: '/work/web/',
        phase: 'running', updatedAt: 100, pendingRequestCount: 0,
      };
      store.sessions = [live];
      store.archivedSessions = [{ ...live, id: `${HOST_B}/old`, phase: 'idle', archivedAt: 200 }];
      store.isHostConnected = () => true;
      const checked = [];
      store.fetchRunningWork = async (host, ids) => {
        checked.push([host, ids]);
        return [];
      };
      const page = open(ProjectPage, { store, hostId: HOST_B, initialPath: web.path });
      try {
        for (const project of [web, parent]) {
          const count = project === web ? 1 : 0;
          page.switchProjectInPlace(project.path);
          const archive = open(ArchivedSessionsPage, {
            store, initialHostId: HOST_B, initialProjectPath: project.path,
          });
          await page.beginRemoveProject();
          assert.equal(page.countForPath(project.path), count);
          assert.equal(page.archivedCountInProject(), count);
          assert.deepEqual(archive.filtered(), project === web ? store.archivedSessions : []);
          assert.equal(page.showRemoveConfirm, true);
          assert.equal(page.removeRunningCount, count);
          assert.deepEqual(checked, [[HOST_B, [live.id]]]);
        }
        const rows = kit.buildHomeProjectsForHost(store.hostById(HOST_B), projects, page.hostNodes());
        assert.deepEqual(rows.flatMap((r) => r.nodes.map(() => r.project.path)), [web.path]);
      } finally {
        page.aboutToDisappear();
      }
    });
  }
}

test('Export and delete requires a complete save on the original connection', async () => {
  for (const outcome of ['cancel', 'picker error', 'short write', 'write error', 'reconnect', 'saved']) {
    const opened = [];
    const deleted = [];
    let generation = 1;
    const picker = {
      DocumentSaveOptions: class {},
      DocumentViewPicker: class {
        async save() {
          if (outcome === 'picker error') throw new Error('picker');
          return outcome === 'cancel' ? [] : ['selected'];
        }
      },
    };
    const fileIo = {
      OpenMode: {},
      async open(uri) { opened.push(uri); return { fd: 1 }; },
      async write(_, bytes) {
        if (outcome === 'write error') throw new Error('write');
        if (outcome === 'reconnect') generation++;
        return outcome === 'short write' ? 1 : bytes.byteLength;
      },
      async close() {},
    };
    const { saveBotExportZip } = load('components/BotV2Parts.ets', { ...baseParts, picker, fileIo });
    const { BotDeleteSheet } = load('components/BotDeleteSheet.ets', {
      ...baseParts, saveBotExportZip, friendlyErrorWords: () => 'failed',
    });
    const bot = makeBot(HOST_A, 'Studio');
    const sheet = open(BotDeleteSheet, {
      hostId: HOST_A, bot, getUIContext: () => ({ getHostContext: () => ({ cacheDir: 'cache' }) }),
      store: {
        botById: () => bot, isHostConnected: () => true, hostConnectionGeneration: () => generation,
        exportBot: async () => ({ bytesBase64: 'AQID', fileName: 'bot.zip' }),
        deleteBot: async (...args) => deleted.push(args), showToast() {},
      },
    });
    await sheet.runDeleteFlow();
    assert.deepEqual(deleted, outcome === 'saved' ? [[HOST_A, bot.id, true]] : [], outcome);
    assert.deepEqual(opened, ['cancel', 'picker error'].includes(outcome) ? [] : ['selected'], outcome);
    assert.equal(sheet.working, false);
  }
});

test('SessionDetailPage and BotWorkReadOnlyBar treat a Bot as gone only after its home host Bot list was read', () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', kit);
  const store = makeStore({ withRemoteStatus: true });
  // Remove the Bot from home host HOST_A while leaving the colliding same-ID Bot on worker HOST_B.
  store.bots = store.bots.filter((b) => b.hostId !== HOST_A);
  let loaded = false;
  store.hasCurrentBotList = (hostId) => hostId === HOST_A && loaded;

  const summary = makeCrossWorkSession();
  store.activeSummary = summary;
  const openedChats = [];
  const detail = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store,
    sessionId: summary.id,
    onOpenBotChat: (...args) => openedChats.push(args),
  });

  const told = [];
  const bar = open(BotWorkReadOnlyBar, {
    store,
    sessionId: summary.id,
    summary,
    thread: makeCrossWorkThread(),
    online: true,
    palette: {},
    lang: 'en',
    isDark: false,
    onTellBot: (hostId, botId, chatId) => told.push([hostId, botId, chatId]),
  });

  // 1. Before HOST_A's Bot list is read -> Bot is NOT treated as gone yet (Rule 3).
  assert.equal(detail.canOpenActiveBot(), true);
  detail.openBotWorkFallbackChat();
  assert.deepEqual(openedChats.splice(0), [[HOST_A, BOT_ID, 'main']]);
  const before = renderSnapshot(bar);
  assert.ok(before.text.includes('Tell Snapshot Bot'));
  const staleTell = controls(bar).find((c) => c.label.includes('Tell Snapshot Bot'));
  assert.ok(staleTell);
  staleTell.press();
  assert.deepEqual(told.splice(0), [[HOST_A, BOT_ID, 'main']]);

  // 2. Once HOST_A's Bot list IS read and BOT_ID is absent -> button disabled/hidden and no Bot-not-found navigation.
  loaded = true;
  assert.equal(detail.canOpenActiveBot(), false);
  detail.openBotWorkFallbackChat();
  assert.deepEqual(openedChats, []);
  const afterGone = renderSnapshot(bar);
  assert.ok(!afterGone.text.includes('Tell '));
  staleTell.press();
  assert.deepEqual(told, []);

  // 3. When BOT_ID is present on HOST_A with the list read -> both work normally on HOST_A (never worker HOST_B).
  store.bots = [...store.bots, makeBot(HOST_A, 'Studio Alpha')];
  assert.equal(detail.canOpenActiveBot(), true);
  detail.openBotWorkFallbackChat();
  assert.deepEqual(openedChats.splice(0), [[HOST_A, BOT_ID, 'main']]);
  const afterBack = renderSnapshot(bar);
  assert.ok(afterBack.text.includes('Tell Studio Alpha'));
});
