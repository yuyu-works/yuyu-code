// Verifies HarmonyOS Bot home-host views re-render after the first frame when cross-host
// ownership arrives late (remote.status / Bots list) or when the owning host is removed.

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import * as requestStore from '../main/ets/state/RequestStore.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { openApp } from './app-store.mjs';

const HOST_A = 'host-mac-studio';
const HOST_B = 'host-mac-mini';
const DEVICE_A = 'dev-client-studio';
const BOT_ID = 'bot-shared-dev';

let drawnAvatars = [];

const baseParts = {
  ...kit,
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
  ...baseParts,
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
