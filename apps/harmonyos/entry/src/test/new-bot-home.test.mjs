import test from 'node:test';
import { openApp } from './app-store.mjs';
import * as feedback from '../main/ets/state/BotActionFeedback.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostCallError, HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { parseBotHostTargets } from '../main/ets/state/BotProtocol.ts';
import { setImmediate } from 'node:timers/promises';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { botCreationRefused } from '../main/ets/yuyu/YuyuBotRefusalText.ts';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';
const palette = {
  ink: '#111111',
  ink2: '#333333',
  ink3: '#666666',
  faint: '#999999',
  card: '#ffffff',
  desk: '#f5f5f5',
  subtle: '#f0f0f0',
  line: '#dddddd',
  lineSubtle: '#eeeeee',
  control: '#0066ff',
  controlTint: '#e6f0ff',
  primaryInk: '#0055dd',
  primaryBg: '#e6f0ff',
  danger: '#cc2222',
  dangerStrong: '#aa1111',
  dangerTint: '#ffeeee',
  att: '#d97706',
  attTint: '#fff7ed',
  attRing: '#fed7aa',
};

function makeStore(hosts, agentsByHost) {
  const connected = new Set(hosts.filter((h) => h.online).map((h) => h.id));
  return {
    hosts: hosts.map((h) => ({ id: h.id, name: h.name, platform: h.platform ?? 'darwin' })),
    hostAgentsByHost: { ...agentsByHost },
    agentOptionsByHost: {},
    botTargetsByHost: {},
    sshServersByHost: {},
    textSizeIndex: 1,
    reduceMotion: true,
    rev: 0,
    isHostConnected(id) {
      return connected.has(id);
    },
    hostById(id) {
      return this.hosts.find((h) => h.id === id);
    },
    defaultStartAgentForHost(hostId) {
      return (this.hostAgentsByHost[hostId] ?? [])[0];
    },
    agentNameForHost(hostId, agentId) {
      const list = this.hostAgentsByHost[hostId] ?? [];
      return list.find((a) => a.id === agentId)?.name ?? agentId;
    },
    hostSupportsPersonalAgent() {
      return false;
    },
    async refreshAgentOptions() {},
    async refreshBotTargets() {},
    hostConnectionGeneration() { return 1; },
    onPhoneClock(_host, at) { return at; },
    hostPairingKey(id) { return id; },
    botWriteGuard(id) {
      const key = this.hostPairingKey(id);
      const generation = this.hostConnectionGeneration(id);
      return () => this.isHostConnected(id) && this.hostPairingKey(id) === key &&
        this.hostConnectionGeneration(id) === generation;
    },
    async mayApproveBotChange() { return true; },
    getThread() { return { entries: [] }; },
    requireHostClient() {
      return {
        wire: { getSessionEntry: (_session, id) => id },
        async call(id) {
          const botChange = { id, action: 'create', expiresAt: 0, bot: {} };
          return { hydratedEntry: { kind: 'bot_change', id, botChange } };
        },
      };
    },
    selectableModelChoices() {
      return [];
    },
    selectableEffortOption() {
      return undefined;
    },
    formatModelChoiceLabel(_hostId, _agentId, model) {
      return model;
    },
    formatEffortChoiceLabel(_hostId, _agentId, _model, effort) {
      return effort;
    },
    sshServersForHost(hostId) {
      return this.sshServersByHost[hostId] ?? [];
    },
    setOnline(id, isOnline) {
      if (isOnline) connected.add(id);
      else connected.delete(id);
      this.rev += 1;
    },
    setHosts(nextHosts) {
      this.hosts = nextHosts.map((h) => ({ id: h.id, name: h.name, platform: h.platform ?? 'darwin' }));
      connected.clear();
      for (const h of nextHosts) {
        if (h.online) connected.add(h.id);
      }
      this.rev += 1;
    },
    setAgents(hostId, agents) {
      this.hostAgentsByHost = { ...this.hostAgentsByHost, [hostId]: agents };
      this.rev += 1;
    },
    showToast() {},
  };
}

const botText = load('theme/BotV2Strings.ets', kit);
const examples = { ...botText, ...load('yuyu/YuyuBotExamples.ets', botText) };

function loadNewBotPage(extraParts = {}) {
  const botV2 = {
    agentDefault: 'Agent default',
    templatesBackLabel: 'Templates',
    livesOn: 'Home computer',
    startBlankAction: 'Start blank',
    homeComputerLabel: 'Home computer',
    agentLabel: 'Agent',
    modelLabel: 'Model',
    effortLabel: 'Effort',
    resources: 'Resources',
    addAction: 'Add',
    newBotResourcesOptional: 'Optional',
    alwaysAllowedBadge: 'Always allow',
    roleMarkdownPlaceholder: 'Role...',
    wholeComputer: 'Whole computer',
    fullAccessConfirmTitle: 'Grant full access?',
    fullAccessConfirmBody: 'Full access body',
    cancel: 'Cancel',
    grantFullAccessAction: 'Grant full access',
    hostOfflineTitle: '{host} is offline',
  };
  const botS = {
    newBot: 'New Bot',
    createAction: 'Create',
    startFromTemplate: 'Start from template',
    namePlaceholder: 'Name',
    oneLineRolePlaceholder: 'Summary',
  };
  return load('pages/NewBotPage.ets', {
    ...kit,
    ...accessText,
    botCreationRefused, friendlyErrorWords,
    ...load('yuyu/YuyuNewBotProposal.ets', { ...kit, HostCallError }),
    finishInBackground: (work) => work(),
    securityLock: { async confirmRoutineFullAccess() { return true; } },
    botStrings: () => botS,
    ...examples,
    botV2Strings: () => botV2,
    deriveBotHandle: (s) => s.toLowerCase(),
    grantLevelShort: (lvl) => lvl,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (size) => size,
    withAlpha: (color) => color,
    botActionErrorWords: () => 'failed',
    personalAgentCopy: () => ({ personalSetupSetPersonalFailed: 'failed', jobActionFailed: 'failed' }),
    BOTTOM_INSET_KEY: 'bottomInset',
    ...extraParts,
  });
}

test('HarmonyOS NewBotPage keeps chosen computer when another joins/leaves, reselects with notice when chosen computer disappears, and stabilizes agentId', () => {
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
    ],
    {
      'host-a': [
        { id: 'claude-code', name: 'Claude Code' },
        { id: 'codex', name: 'Codex' },
      ],
      'host-b': [
        { id: 'claude-code', name: 'Claude Code' },
        { id: 'codex', name: 'Codex' },
      ],
    },
  );

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  // Go to form, pick Linux Box via HostMenu, pick Codex via AgentMenu.
  page.step = 'form';
  page.hostMenuItems().find((c) => c.label.includes('Linux Box')).action();
  page.agentMenuItems().find((c) => c.label.includes('Codex')).action();
  assert.equal(page.hostId, 'host-b');
  assert.equal(page.agentId, 'codex');

  // Computer C comes online and another agent appears on B: chosen host B and agent codex stay put!
  store.setHosts([
    { id: 'host-a', name: 'Office Mac', online: true },
    { id: 'host-b', name: 'Linux Box', online: true },
    { id: 'host-c', name: 'Mac mini', online: true },
  ]);
  store.setAgents('host-b', [
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
    { id: 'gemini', name: 'Gemini' },
  ]);
  textOn(page);
  assert.equal(page.hostId, 'host-b');
  assert.equal(page.agentId, 'codex');

  // Add a local full-access grant on B.
  const localFull = { kind: 'computer', hostId: null, hostName: 'Linux Box', level: 'full' };
  page.grants = [localFull];

  // B goes offline while A and C are online: MUST stay on B, NO switch notice, grants untouched, shows offline wording.
  store.setOnline('host-b', false);
  const offlineShown = textOn(page);
  assert.equal(page.hostId, 'host-b', 'offline computer still in list must stay selected');
  assert.equal(page.homeSwitchedNotice, '', 'disconnecting must not show a home-switched notice');
  assert.equal(page.grants.length, 1, 'disconnecting must leave grants untouched');
  assert.match(offlineShown, /Linux Box is offline/, 'page must say the chosen computer is offline');

  // Empty/loading agent list never clobbers chosen agent.
  store.setAgents('host-b', []);
  textOn(page);
  assert.equal(page.agentId, 'codex', 'empty/loading agent list must not reset chosen agent');

  // Now B is actually removed from store.hosts while A and C are online: reselect A, show notice, re-confirm local full access.
  const removeDialogs = [];
  page.getUIContext = () => ({ showAlertDialog(opts) { removeDialogs.push(opts); } });
  store.setHosts([
    { id: 'host-a', name: 'Office Mac', online: true },
    { id: 'host-c', name: 'Mac mini', online: true },
  ]);
  const removedShown = textOn(page);
  assert.equal(page.hostId, 'host-a', 'removing chosen computer from list must reselect an online host');
  assert.match(removedShown, /Linux Box/, 'notice should name the computer that was removed');
  assert.match(removedShown, /Office Mac/, 'notice should name the newly chosen computer');
  assert.equal(removeDialogs.length, 1, 'removing chosen computer must re-confirm local full access for new host');
  assert.match(removeDialogs[0].message, /Office Mac/);
  assert.equal(page.grants.length, 0, 'unconfirmed local full grant must be pulled out on fallback switch');

  // If chosen agent disappears from a non-empty available list, reselect to an available agent.
  store.setAgents(page.hostId, [{ id: 'claude-code', name: 'Claude Code' }]);
  textOn(page);
  assert.equal(page.agentId, 'claude-code');
});

test('HarmonyOS NewBotPage re-confirms local full-access grants naming new computer on home switch, clears verification, and keeps other levels', async () => {
  const dialogs = [];
  const authCalls = [];
  const { NewBotPage } = loadNewBotPage({
    securityLock: {
      async confirmRoutineFullAccess(prompt) {
        authCalls.push(prompt);
        return true;
      },
    },
  });
  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
      { id: 'host-c', name: 'Build Server', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-c': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  const localFullComputer = { kind: 'computer', hostId: null, hostName: 'Spoofed Name', level: 'full' };
  const localCommandsProject = {
    kind: 'project',
    hostId: null,
    hostName: 'Spoofed Name',
    path: '/work/app',
    name: 'Spoofed App',
    level: 'commands',
  };
  const remoteFullComputer = { kind: 'computer', hostId: 'host-c', hostName: 'Spoofed C', level: 'full' };

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: {
      name: 'Ops',
      handle: 'ops',
      description: '',
      avatar: kit.defaultBotAvatar(),
      agentId: 'claude-code',
      grants: [localFullComputer, localCommandsProject, remoteFullComputer],
      roleMarkdown: '',
      limits: kit.standardBotLimits(),
    },
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({
      showAlertDialog(opts) {
        dialogs.push(opts);
      },
    }),
  });

  // Switch home computer from A (Office Mac) to B (Linux Box).
  page.hostMenuItems().find((c) => c.label.includes('Linux Box')).action();

  assert.equal(page.hostId, 'host-b');
  assert.equal(dialogs.length, 1, 'switching home computer must re-confirm local full-access grant');
  assert.match(dialogs[0].message, /Linux Box/, 're-confirm dialog must name the new computer');
  assert.doesNotMatch(dialogs[0].message, /Office Mac|Spoofed Name/);

  // Before confirmation, local full grant MUST NOT be active in page.grants;
  // local commands grant and remote grant stay, with real new-computer name on screen.
  assert.equal(
    page.grants.some((g) => g.kind === 'computer' && g.hostId === null && g.level === 'full'),
    false,
    'unconfirmed local full grant must not stay active on new computer',
  );
  assert.equal(
    page.grants.some((g) => g.kind === 'project' && g.hostId === null && g.level === 'commands'),
    true,
    'non-full local grant should stay when switching home computer',
  );
  assert.equal(
    page.grants.some((g) => g.kind === 'computer' && g.hostId === 'host-c' && g.level === 'full'),
    true,
    'explicit remote grant should stay when switching home computer',
  );
  const shown = textOn(page);
  assert.match(shown, /Linux Box · \/work\/app/);

  // Dismissing the dialog via Back/outside tap keeps the local full grant out and unlocks queue.
  assert.equal(typeof dialogs[0].cancel, 'function');
  dialogs[0].cancel();
  assert.equal(
    page.grants.some((g) => g.kind === 'computer' && g.hostId === null && g.level === 'full'),
    false,
  );

  // Add local full grant back on B, then switch B -> A and confirm this time:
  page.grants = kit.mergeBotGrants(page.grants, [localFullComputer]);
  dialogs.length = 0;
  page.hostMenuItems().find((c) => c.label.includes('Office Mac')).action();
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /Office Mac/);
  dialogs[0].secondaryButton.action();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    page.grants.some((g) => g.kind === 'computer' && g.hostId === null && g.level === 'full'),
    true,
    'confirming re-confirmation restores local full grant for new computer',
  );
  assert.ok(authCalls.length >= 1, 'confirming local full access must verify through securityLock');
});

test('HarmonyOS NewBotPage sends bot_change confirmation back to origin computer after switching home computer', async () => {
  const createdCalls = [];
  const answeredCalls = [];
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  store.createBot = async (hostId, draft) => {
    createdCalls.push({ hostId, draft });
    return { id: 'bot-created-on-b', name: draft.name };
  };
  store.answerBotChange = async (fullSessionId, entryId, decision, keepSessions, createdBotId) => {
    answeredCalls.push({ fullSessionId, entryId, decision, keepSessions, createdBotId });
  };

  // Case A: bare session id from host-a card; user switches home to host-b before creating.
  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: {
      name: 'Release Helper',
      handle: 'release',
      description: '',
      avatar: kit.defaultBotAvatar(),
      agentId: 'claude-code',
      grants: [],
      roleMarkdown: '',
      limits: kit.standardBotLimits(),
      sourceSessionId: 'sess-card-a',
      sourceProposal: '{}', sourceEntryId: 'entry-card-a',
    },
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  page.hostMenuItems().find((c) => c.label.includes('Linux Box')).action();
  assert.equal(page.hostId, 'host-b');

  await page.submitCreate();

  assert.equal(createdCalls.length, 1);
  assert.equal(createdCalls[0].hostId, 'host-b', 'Bot must be created on newly chosen computer B');
  await setImmediate();
  assert.equal(answeredCalls.length, 1);
  assert.equal(
    answeredCalls[0].fullSessionId,
    'host-a/sess-card-a',
    'bot_change confirmation must route back to origin computer A, never B',
  );
  assert.equal(answeredCalls[0].entryId, 'entry-card-a');
  assert.equal(answeredCalls[0].decision, 'decline', 'cross-host creation must decline the origin card');
  assert.equal(answeredCalls[0].createdBotId, undefined, 'cross-host decline must not pass another host bot id');

  // Case B: staying on origin computer A confirms the card with the created bot id.
  createdCalls.length = 0;
  answeredCalls.length = 0;
  const sameHostPage = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: {
      name: 'Local Helper',
      handle: 'local-helper',
      description: '',
      avatar: kit.defaultBotAvatar(),
      agentId: 'claude-code',
      grants: [],
      roleMarkdown: '',
      limits: kit.standardBotLimits(),
      sourceSessionId: 'host-a/sess-card-a2',
      sourceProposal: '{}', sourceEntryId: 'entry-card-a2',
    },
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });
  await sameHostPage.submitCreate();
  assert.equal(createdCalls.length, 1);
  assert.equal(createdCalls[0].hostId, 'host-a');
  await setImmediate();
  assert.equal(answeredCalls.length, 1);
  assert.equal(answeredCalls[0].fullSessionId, 'host-a/sess-card-a2');
  assert.equal(answeredCalls[0].entryId, 'entry-card-a2');
  assert.equal(answeredCalls[0].decision, 'confirm');
  assert.equal(answeredCalls[0].createdBotId, 'bot-created-on-b');
});

test('HarmonyOS NewBotPage locks home computer and snapshots draft while creating', async () => {
  const createdCalls = [];
  const personalCalls = [];
  const answeredCalls = [];
  const onCreatedCalls = [];
  let resolveCreate;
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  store.hostSupportsPersonalAgent = () => true;
  store.createBot = (hostId, draft) => {
    createdCalls.push({ hostId, draft });
    return new Promise((resolve) => {
      resolveCreate = () => resolve({ id: 'bot-b-1', name: draft.name });
    });
  };
  store.setPersonalBot = async (hostId, botId) => {
    personalCalls.push({ hostId, botId });
  };
  store.answerBotChange = async (fullSessionId, entryId, decision, keepSessions, createdBotId) => {
    answeredCalls.push({ fullSessionId, entryId, decision, keepSessions, createdBotId });
  };

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: {
      name: 'Build Bot',
      handle: 'build-bot',
      description: 'Runs builds',
      avatar: kit.defaultBotAvatar(),
      agentId: 'claude-code',
      grants: [],
      roleMarkdown: 'Build things',
      limits: kit.standardBotLimits(),
      sourceSessionId: 'sess-origin-a',
      sourceProposal: '{}', sourceEntryId: 'entry-origin-a',
    },
    setAsPersonal: true,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: (hostId, botId) => {
      onCreatedCalls.push({ hostId, botId });
    },
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  // Switch to host-b before tapping Create.
  page.hostMenuItems().find((c) => c.label.includes('Linux Box')).action();
  assert.equal(page.hostId, 'host-b');

  // Start creating on host-b; request stays in flight.
  const pending = page.submitCreate();
  assert.equal(page.creating, true);

  // Attempting to switch home computer manually while creating MUST be ignored.
  const officeBtn = page.hostMenuItems().find((c) => c.label.includes('Office Mac'));
  if (officeBtn) officeBtn.action();
  assert.equal(page.hostId, 'host-b', 'must not allow switching home computer while creating');

  await setImmediate();
  // Even if host-b disappears from store.hosts mid-flight, completion still uses captured host-b.
  store.setHosts([{ id: 'host-a', name: 'Office Mac', online: true }]);
  textOn(page);

  resolveCreate();
  await pending;

  assert.equal(createdCalls.length, 1);
  assert.equal(createdCalls[0].hostId, 'host-b');
  assert.equal(personalCalls.length, 0, 'removing the home cancels follow-up writes');
  await setImmediate();
  assert.equal(answeredCalls.length, 0);
  assert.deepEqual(onCreatedCalls, [{ hostId: 'host-b', botId: 'bot-b-1' }], 'onCreated must open Bot on captured host-b');
});

test('HarmonyOS BotAddResourceSheet does not pre-verify added full-access grants; submitCreate verifies them', async () => {
  let sheetProps = null;
  let allowAuth = false;
  const authCalls = [];
  const createdCalls = [];
  const { NewBotPage } = loadNewBotPage({
    BotAddResourceSheet: (props) => {
      sheetProps = props;
    },
    securityLock: {
      async confirmRoutineFullAccess(prompt) {
        authCalls.push(prompt);
        return allowAuth;
      },
    },
  });
  const store = makeStore(
    [{ id: 'host-a', name: 'Office Mac', online: true }],
    { 'host-a': [{ id: 'claude-code', name: 'Claude Code' }] },
  );
  store.createBot = async (hostId, draft) => {
    createdCalls.push({ hostId, draft });
    return { id: 'bot-a-1', name: draft.name };
  };

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  page.step = 'form';
  page.name = 'Ops Bot';
  page.addResourceOpen = true;
  textOn(page);
  assert.ok(sheetProps && typeof sheetProps.onAddGrants === 'function', 'BotAddResourceSheet should render with onAddGrants');

  const localFull = { kind: 'computer', hostId: null, hostName: 'Office Mac', level: 'full' };
  sheetProps.onAddGrants([localFull]);
  assert.equal(page.grants.length, 1);

  // Security lock denies -> MUST prompt securityLock and MUST NOT create Bot.
  allowAuth = false;
  await page.submitCreate();
  assert.equal(authCalls.length, 1, 'submitCreate must verify full-access grant added via BotAddResourceSheet');
  assert.equal(createdCalls.length, 0, 'denied verification must abort createBot');

  // Security lock approves -> createBot proceeds.
  allowAuth = true;
  await page.submitCreate();
  assert.equal(authCalls.length, 2);
  assert.equal(createdCalls.length, 1);
});

test('HarmonyOS NewBot text and Home computer row sanitize embedded newlines and BiDi controls', () => {
  const dirtyHostFrom = 'Office\nFake\u202EMac';
  const dirtyHostTo = 'Linux\r\n\u202EBox';
  const dirtyBot = 'Helper\nBot\u202E';
  const dirtyTarget = 'Linux\nBox · /work\u202E';

  for (const lang of ['zh-CN', 'en']) {
    const sw = accessText.homeComputerSwitchedText(lang, dirtyHostFrom, dirtyHostTo);
    assert.ok(!sw.includes('\n') && !sw.includes('\r') && !sw.includes('\u202E'), `accessText.homeComputerSwitchedText(${lang}) leaked newline/BiDi: ${JSON.stringify(sw)}`);

    const grantMsg = accessText.reconfirmFullAccessGrantMessage(lang, dirtyBot, dirtyTarget);
    assert.ok(!grantMsg.includes('\n') && !grantMsg.includes('\r') && !grantMsg.includes('\u202E'), `accessText.reconfirmFullAccessGrantMessage(${lang}) leaked newline/BiDi: ${JSON.stringify(grantMsg)}`);

    const chatMsg = accessText.reconfirmFullChatLevelMessage(lang, dirtyBot, dirtyHostTo);
    assert.ok(!chatMsg.includes('\n') && !chatMsg.includes('\r') && !chatMsg.includes('\u202E'), `accessText.reconfirmFullChatLevelMessage(${lang}) leaked newline/BiDi: ${JSON.stringify(chatMsg)}`);
  }

  // Rendered Home computer row on NewBotPage (pick step, form step, offline banner, and HostMenu)
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: dirtyHostFrom, online: false },
      { id: 'host-b', name: dirtyHostTo, online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  const pickText = textOn(page);
  assert.ok(!pickText.includes('\u202E'), 'pick step home row leaked BiDi character');
  assert.ok(!pickText.includes('Office\nFake'), 'pick step home row leaked raw newline');

  page.step = 'form';
  const formText = textOn(page);
  assert.ok(!formText.includes('\u202E'), 'form step home row leaked BiDi character');
  assert.ok(!formText.includes('Office\nFake'), 'form step home row leaked raw newline');
  const hostLabels = page.hostMenuItems().map((c) => c.label).join(' ');
  assert.ok(!hostLabels.includes('\u202E') && !hostLabels.includes('Linux\r\n'), 'HostMenu leaked newline/BiDi');
});

test('HarmonyOS NewBotPage guards all 5 full-access paths: auto-switch re-confirm, clear verified marks, host check on confirm, queued dialog advance on cancel, and submitCreate verification', async () => {
  const dialogs = [];
  const authResolvers = [];
  let autoAuthResult = true;
  let holdAuth = false;
  let sheetProps = null;
  const createdCalls = [];

  const { NewBotPage } = loadNewBotPage({
    BotAddResourceSheet: (props) => {
      sheetProps = props;
    },
    securityLock: {
      confirmRoutineFullAccess() {
        if (holdAuth) {
          return new Promise((resolve) => {
            authResolvers.push(resolve);
          });
        }
        return Promise.resolve(autoAuthResult);
      },
    },
  });

  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
      { id: 'host-c', name: 'Build Server', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-c': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  store.createBot = async (hostId, draft) => {
    createdCalls.push({ hostId, draft });
    return { id: `bot-on-${hostId}`, name: draft.name };
  };

  const localFullComputer = { kind: 'computer', hostId: null, hostName: 'Office Mac', level: 'full' };
  const localFullProject = {
    kind: 'project',
    hostId: null,
    hostName: 'Office Mac',
    path: '/work/app',
    name: 'App',
    level: 'full',
  };

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: {
      name: 'Ops',
      handle: 'ops',
      description: '',
      avatar: kit.defaultBotAvatar(),
      agentId: 'claude-code',
      grants: [localFullComputer, localFullProject],
      roleMarkdown: '',
      limits: kit.standardBotLimits(),
    },
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({
      showAlertDialog(opts) {
        dialogs.push(opts);
      },
    }),
  });

  // Guard 5: submitCreate() verifies prefilled unverified full access and aborts if denied.
  autoAuthResult = false;
  await page.submitCreate();
  assert.equal(createdCalls.length, 0, 'submitCreate must abort when securityLock rejects unverified full access');

  // Guard 4: Cancelling the 1st of 2 queued local full-access dialogs automatically opens the 2nd.
  dialogs.length = 0;
  autoAuthResult = true;
  page.hostMenuItems().find((c) => c.label.includes('Linux Box')).action();
  assert.equal(page.hostId, 'host-b');
  assert.equal(dialogs.length, 1, 'first queued local full grant dialog should open');
  assert.match(dialogs[0].message, /Linux Box/);

  // Cancel 1st dialog via primary Cancel button -> 2nd dialog opens immediately for host-b!
  dialogs[0].primaryButton.action();
  assert.equal(dialogs.length, 2, 'cancelling first queued dialog must open the second dialog');
  assert.match(dialogs[1].message, /Linux Box/);
  assert.match(dialogs[1].message, /\/work\/app/);

  // Confirm 2nd dialog on host-b so localFullProject becomes verified on host-b.
  dialogs[1].secondaryButton.action();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(page.grants.length, 1);
  assert.equal(kit.botGrantId(page.grants[0]), kit.botGrantId(localFullProject));

  // Guard 1: Automatic switch when host-b is removed from store.hosts re-confirms local full access for new host.
  dialogs.length = 0;
  store.setHosts([
    { id: 'host-a', name: 'Office Mac', online: true },
    { id: 'host-c', name: 'Build Server', online: true },
  ]);
  page.onStoreChanged();
  textOn(page);
  assert.equal(page.hostId, 'host-a');
  assert.equal(dialogs.length, 1, 'automatic switch on host removal must open re-confirmation dialog');
  assert.match(dialogs[0].message, /Office Mac/);
  assert.equal(page.grants.length, 0, 'automatic switch must remove unconfirmed local full grant');

  // Guard 2: Switching home computer MUST have cleared verifiedFullGrantIds for localFullProject.
  // Dismiss the auto-switch dialog via Back/cancel, re-add localFullProject through BotAddResourceSheet
  // (unverified), and verify submitCreate() STILL requires securityLock!
  dialogs[0].cancel();
  page.addResourceOpen = true;
  textOn(page);
  sheetProps.onAddGrants([localFullProject]);
  assert.equal(page.grants.length, 1);
  autoAuthResult = false;
  await page.submitCreate();
  assert.equal(
    createdCalls.length,
    0,
    'clearing verifiedFullGrantIds on home switch must force securityLock verification before creating on new host',
  );

  // Guard 3: Confirming a re-confirm dialog after switching to another host during biometric wait is IGNORED.
  dialogs.length = 0;
  holdAuth = true;
  page.hostMenuItems().find((c) => c.label.includes('Build Server')).action();
  assert.equal(page.hostId, 'host-c');
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /Build Server/);

  // User taps confirm on Build Server dialog -> awaits securityLock.
  dialogs[0].secondaryButton.action();
  assert.equal(authResolvers.length, 1);

  // While biometrics is awaiting, switch back to Office Mac (host-a).
  page.hostMenuItems().find((c) => c.label.includes('Office Mac')).action();
  assert.equal(page.hostId, 'host-a');

  // Now the stale Build Server biometric promise resolves true -> MUST NOT add grant to host-a!
  authResolvers.shift()(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    page.grants.length,
    0,
    'stale confirmation for host-c must not grant full access after switching to host-a',
  );
});

function newBotForm(parts = {}, props = {}) {
  const { NewBotPage } = loadNewBotPage(parts);
  const agents = [{ id: 'codex', name: 'Codex' }];
  const store = makeStore([
    { id: 'a', name: 'First', online: true },
    { id: 'b', name: 'Second', online: true },
  ], { a: agents, b: agents });
  const page = open(NewBotPage, {
    store, palette, initialHostId: 'a', strings: { language: 'en' },
    getUIContext: () => ({ showAlertDialog() {} }), ...props,
  });
  page.step = 'form';
  page.name = 'Assistant';
  return page;
}

test('reviewer drafts inherit permissions by default and tell reviewers to leave files untouched', async () => {
  const parts = { ...kit, ...examples };
  Object.assign(parts, load('components/BotBadges.ets', parts));
  const { BotsTabView } = load('pages/BotsTabView.ets', {
    ...parts, loadStoredStringListPref: () => [], loadStoredStringPref: () => 'status',
  });
  const { BotEditorSheet } = load('components/BotEditorSheet.ets', parts);
  const spec = kit.BOT_EXAMPLE_SPECS.find((item) => item.id === 'pr-reviewer');
  for (const language of ['en', 'zh-CN']) {
    const strings = { language };
    const page = newBotForm({}, { strings });
    const { store } = page;
    let draft;
    store.createBot = async (_, value) => { draft = value; return { id: 'reviewer' }; };
    page.applyExample(spec);
    await page.submitCreate();

    let prefill;
    store.bots = [];
    store.waitingBotWorkItems = () => [];
    store.hostSupportsOrigamiAvatars = () => true;
    const tab = open(BotsTabView, { store, strings, onNewBot: (_, value) => { prefill = value; } });
    try { tab.openNewBot(spec.id); } finally { tab.aboutToDisappear(); }
    const sheet = open(BotEditorSheet, { store, lang: language, initialHostId: 'a', initialTemplateId: spec.id });

    const zh = language === 'zh-CN';
    assert.match(draft.description, zh ? /不修改文件/ : /without editing files/i);
    assert.match(draft.roleMarkdown, zh ? /不要修改文件/ : /do not edit files/i);
    assert.match(draft.roleMarkdown, zh ? /省略 mode.*继承/ : /omit mode.*inherit/i);
    assert.match(draft.roleMarkdown, zh ? /用户明确指定模式/ : /if the user specifies a mode/i);
    assert.doesNotMatch(draft.roleMarkdown + draft.description, /只读|read-only/i);
    assert.equal(prefill.description, draft.description);
    assert.equal(prefill.roleMarkdown, draft.roleMarkdown);
    assert.equal(sheet.descriptionText, draft.description);
    assert.equal(sheet.roleMarkdown, draft.roleMarkdown);
    assert.equal(draft.chatLevel, spec.defaultChatLevel);
    assert.equal(prefill.chatLevel, spec.defaultChatLevel);
    assert.equal(sheet.permissionLevel, spec.defaultChatLevel);
  }
});

test('a late resource grant from the previous computer cannot enter the new draft', () => {
  let sheet;
  const page = newBotForm({ BotAddResourceSheet: (props) => { sheet = props; } });
  const add = () => {
    controls(page).find((c) => c.label.includes('Add')).press();
    textOn(page);
    return sheet;
  };
  const first = add();
  assert.equal(first.hostId, 'a');
  page.selectHomeHost(page.store.hostById('b'));
  const second = add();
  assert.equal(second.hostId, 'b');
  first.onAddGrants([{ kind: 'computer', hostId: null, level: 'full' }]);
  first.onDismiss();
  assert.deepEqual(page.grants, []);
  assert.equal(page.addResourceOpen, true);
  second.onAddGrants([{ kind: 'computer', hostId: null, level: 'read' }]);
  assert.equal(page.grants[0].level, 'read');
});

test('an unanswered origin card cannot delay opening the Bot or cause a second creation', async () => {
  const opened = [];
  const replies = [];
  const reply = Promise.withResolvers();
  let creates = 0;
  let background;
  const page = newBotForm({
    finishInBackground: (work) => { background = work(); return background; },
  }, {
    onCreated: (host, bot) => opened.push([host, bot]),
  });
  page.prefill = { sourceSessionId: 'source', sourceEntryId: 'card', sourceProposal: '{}' };
  page.store.createBot = async () => ({ id: 'bot-' + ++creates });
  page.store.answerBotChange = async (...args) => {
    replies.push(args.slice(0, 5));
    await reply.promise;
  };
  const creating = page.submitCreate();
  await setImmediate();
  assert.deepEqual(opened, [['a', 'bot-1']]);
  assert.ok(background instanceof Promise);
  assert.deepEqual(replies, [['a/source', 'card', 'confirm', undefined, 'bot-1']]);
  await page.submitCreate();
  assert.equal(creates, 1);
  await creating;
  page.aboutToDisappear?.();
  reply.resolve();
  await background;
  assert.equal(page.createError, '');
});

test('an offline home computer cannot create a Bot', async () => {
  const page = newBotForm();
  const calls = [];
  page.store.createBot = async (host) => { calls.push(host); return { id: 'bot' }; };
  page.store.setOnline('a', false);
  await page.submitCreate();
  assert.deepEqual(calls, []);
});

test('an undelivered decline after creating elsewhere does not fail creation', async () => {
  const opened = [];
  const replies = [];
  const page = newBotForm({}, { onCreated: (host, bot) => opened.push([host, bot]) });
  page.prefill = { sourceSessionId: 'source', sourceEntryId: 'card', sourceProposal: '{}' };
  page.selectHomeHost(page.store.hostById('b'));
  page.store.createBot = async () => ({ id: 'bot' });
  page.store.answerBotChange = async (...args) => {
    replies.push(args.slice(0, 5));
    throw new Error('Offline');
  };
  await page.submitCreate();
  await setImmediate();
  assert.deepEqual(replies, [['a/source', 'card', 'decline', undefined, undefined]]);
  assert.deepEqual(opened, [['b', 'bot']]);
  assert.equal(page.createError, '');
});

test('switching computers closes the open resource sheet', () => {
  const page = newBotForm();
  controls(page).find((c) => c.label.includes('Add')).press();
  assert.equal(page.addResourceOpen, true);
  page.selectHomeHost(page.store.hostById('b'));
  assert.equal(page.addResourceOpen, false);
});

test('a delayed Full chat confirmation only applies to the computer it named', async () => {
  const auth = Promise.withResolvers();
  const page = newBotForm({ securityLock: { confirmRoutineFullAccess: () => auth.promise } });
  page.chatLevel = 'full';
  page.selectHomeHost(page.store.hostById('b'));
  const checking = page.confirmPendingFullChatLevel('b');
  page.selectHomeHost(page.store.hostById('a'));
  auth.resolve(true);
  await checking;
  assert.notEqual(page.chatLevel, 'full');
  assert.equal(page.verifiedFullChatLevel, false);
});

test('creating with unverified Full chat access requires verification even without grants', async () => {
  let prompts = 0;
  let creates = 0;
  const page = newBotForm({
    securityLock: { confirmRoutineFullAccess: async () => { prompts++; return false; } },
  }, { getUIContext: () => ({ showAlertDialog: (dialog) => dialog.secondaryButton.action() }) });
  page.chatLevel = 'full';
  page.store.createBot = async () => { creates++; return { id: 'bot' }; };
  await page.submitCreate();
  assert.equal(prompts, 1);
  assert.equal(creates, 0);
});

test('switching computers discards verified Full chat access', async () => {
  const page = newBotForm();
  page.chatLevel = 'full';
  page.selectHomeHost(page.store.hostById('b'));
  await page.confirmPendingFullChatLevel('b');
  assert.equal(page.verifiedFullChatLevel, true);
  page.selectHomeHost(page.store.hostById('a'));
  assert.equal(page.verifiedFullChatLevel, false);
  assert.notEqual(page.chatLevel, 'full');
});

test('Renew the home computer confirmation and continue with the next grant', async () => {
  const dialogs = [];
  const securityLock = {
    lockCount: 0, locked: false, snapshot() { return { locked: this.locked }; },
    async confirmRoutineFullAccess() { return true; },
  };
  const page = newBotForm({ securityLock }, {
    getUIContext: () => ({ showAlertDialog: (options) => dialogs.push(options) }),
  });
  page.chatLevel = 'full';
  page.grants = [{ kind: 'computer', hostId: null, hostName: 'First', level: 'full' }];
  page.selectHomeHost(page.store.hosts[1]);
  assert.equal(dialogs.length, 1);
  securityLock.lockCount++;
  page.name = 'Updated';
  dialogs[0].secondaryButton.action();
  await Promise.resolve();
  assert.notEqual(page.chatLevel, 'full');
  assert.match(dialogs[1].message, /Updated/);
  dialogs[1].primaryButton.action();
  assert.equal(dialogs.length, 3);
  securityLock.lockCount++;
  securityLock.locked = true;
  dialogs[2].secondaryButton.action();
  assert.equal(page.fullConfirmDialogOpen, false);
  assert.equal(page.grants.length, 0);
});

function proposalForm(changes = {}, options = {}, parts = {}) {
  const page = newBotForm(parts, options);
  const original = { id: 'card', action: 'create', expiresAt: 0, bot: { name: 'Assistant', grants: [] } };
  page.prefill = {
    sourceSessionId: 'a/from-chat', sourceEntryId: 'card',
    sourceProposal: JSON.stringify(original.bot),
  };
  const calls = [];
  const current = { ...original, ...changes };
  page.store.readProposal = async () => current;
  page.store.requireHostClient = (host) => ({
    wire: {
      getSessionEntry: (session, id, peek) => ({ session, id, peek }),
      request: (method, params) => ({ method, params }),
    },
    async call(req) {
      if (req.method === 'bots.listTargets') {
        calls.push(['projects', host, req.params.force]);
        return { botTargets: page.store.targets };
      }
      calls.push(['read', host, req.session, req.id, req.peek]);
      const botChange = await page.store.readProposal();
      return { hydratedEntry: { kind: 'bot_change', id: botChange?.id, botChange } };
    },
  });
  page.store.createBot = async (host) => {
    calls.push(['create', host]);
    return { id: 'created' };
  };
  page.store.answerBotChange = async (...args) => { calls.push(['answer', ...args]); };
  return { page, calls, current };
}

test('handled, missing and replaced proposals cannot create or answer from a stale draft', async () => {
  for (const changes of [
    { outcome: { kind: 'done' }, expiresAt: 1 }, { outcome: { kind: 'declined' } },
    { id: 'other' }, { action: 'update' }, { hasUnlistedChanges: true },
    { bot: { name: 'Assistant', grants: [{ kind: 'computer', hostId: null, level: 'full' }] } },
  ]) {
    const { page, calls } = proposalForm(changes);
    await page.submitCreate();
    assert.deepEqual(calls, [['read', 'a', 'from-chat', 'card', true]]);
    assert.ok(page.createError);
  }
  for (const failure of [new HostCallError('not_found', 'removed'), new kit.HostResponseError('invalid_message')]) {
    const { page, calls } = proposalForm();
    page.store.readProposal = async () => { throw failure; };
    await page.submitCreate();
    assert.ok(page.createError);
    assert.equal(page.canCreate(), true);
    assert.equal(calls.length, 1);
  }
});

test('an unreachable origin allows creation on the chosen home without ever answering the card', async () => {
  for (const loss of ['asleep', 'timeout', 'host_offline', 'during-read', 'after-create', 'handled']) {
    const messages = [], opened = [];
    const language = loss === 'asleep' ? 'zh-CN' : 'en';
    const { page, calls, current } = proposalForm({}, {
      strings: { language }, onCreated: (host, id) => opened.push([host, id]),
    });
    page.selectHomeHost(page.store.hostById('b'));
    page.name = 'Edited';
    page.store.showToast = text => messages.push(text);
    if (loss === 'asleep') page.store.setOnline('a', false);
    page.store.readProposal = async () => {
      if (loss === 'after-create') return current;
      if (loss === 'host_offline') throw new HostCallError('host_offline', 'Computer asleep');
      if (loss === 'during-read') page.store.setOnline('a', false);
      if (loss === 'handled') page.store.getThread = () => ({ entries: [
        { kind: 'bot_change', id: 'card', botChange: { ...current, outcome: { kind: 'done' } } },
      ] });
      throw new Error('timeout');
    };
    page.store.createBot = async (host, draft, canSend) => {
      assert.equal(canSend(), true);
      assert.deepEqual(messages, []);
      calls.push(['create', host, draft.name]);
      page.store.setOnline('a', loss !== 'after-create');
      return { id: 'created' };
    };
    await page.submitCreate();
    await setImmediate();
    if (loss === 'handled') {
      assert.equal(page.created, false);
      assert.ok(page.createError);
      assert.deepEqual(messages, []);
      continue;
    }
    assert.deepEqual(opened, [['b', 'created']], loss);
    assert.deepEqual(calls.filter(([kind]) => kind !== 'read'), [['create', 'b', 'Edited']], loss);
    assert.equal(calls.filter(([kind]) => kind === 'read').length, loss === 'asleep' ? 0 : 1, loss);
    assert.equal(page.createError, '');
    assert.equal(messages.length, 1);
    assert.match(messages[0], language === 'en' ? /original.*not marked.*handled/i : /原.*未标.*处理/);
  }
});

test('expired proposals keep the edited draft but never send a card decision', async () => {
  for (const change of [{ outcome: { kind: 'expired' } }, { expiresAt: 1 }]) {
    const { page, calls } = proposalForm(change);
    page.name = 'Edited';
    await page.submitCreate();
    await setImmediate();
    assert.deepEqual(calls, [['read', 'a', 'from-chat', 'card', true], ['create', 'a']]);
  }
});

test('a proposal expires on the originating computer clock, including cached and queued checks', async () => {
  for (const [skew, home] of [[-120000, 'a'], [-120000, 'b'], [120000, 'b']]) {
    let originNow = Date.now() + skew;
    const expiresAt = originNow - skew / 2;
    const { page, calls, current } = proposalForm({ expiresAt });
    page.prefill.sourceExpiresAt = expiresAt;
    page.selectHomeHost(page.store.hostById(home));
    page.handle = 'custom';
    page.store.onPhoneClock = (host, at) => host === 'a' ? at - originNow + Date.now() : at;
    page.store.getThread = () => ({ entries: [{ id: 'card', kind: 'bot_change', botChange: current }] });
    await page.submitCreate();
    await setImmediate();
    assert.equal(page.created, true);
    if (skew < 0) {
      assert.deepEqual(calls.map(c => c[0]), ['read', 'create', 'read', 'answer']);
      const decision = calls.at(-1);
      assert.equal(decision[1], 'a/from-chat');
      assert.equal(decision[3], home === 'a' ? 'confirm' : 'decline');
      assert.equal(decision[5], home === 'a' ? 'created' : undefined);
      assert.equal(decision.at(-1)(), true);
      originNow = expiresAt;
      assert.equal(decision.at(-1)(), false);
    } else assert.deepEqual(calls.map(c => c[0]), ['read', 'create']);
  }
});

test('proposal checks stay on the origin and repeat before answering after a successful create', async () => {
  const { page, calls, current } = proposalForm();
  page.selectHomeHost(page.store.hosts[1]);
  page.store.createBot = async (host) => {
    calls.push(['create', host]);
    current.outcome = { kind: 'done' };
    return { id: 'made' };
  };
  await page.submitCreate();
  await setImmediate();
  const read = ['read', 'a', 'from-chat', 'card', true];
  assert.deepEqual(calls, [read, ['create', 'b'], read]);
  assert.equal(page.created, true);
});

test('changing hosts, grants, or closing the form while checking a proposal cancels creation', async () => {
  for (const change of [
    (p) => p.aboutToDisappear(),
    (p) => p.store.setOnline('a', false),
    (p) => { p.chatLevel = 'full'; },
    (p) => { p.grants = [{ kind: 'computer', hostId: null, level: 'full' }]; },
  ]) {
    const { page, calls, current } = proposalForm();
    page.store.readProposal = async () => { change(page); return current; };
    await page.submitCreate();
    assert.deepEqual(calls.map((c) => c[0]), ['read']);
  }
});

test('a current project must match the selected computer as well as the exact path', async () => {
  for (const path of ['/other', '/repo']) {
    const { page, calls } = proposalForm();
    page.grants = [{ kind: 'project', hostId: 'b', path: '/repo', level: 'read' }];
    page.store.targets = [
      { isSelf: true, hostId: null, online: true, projects: [{ path: '/repo' }] },
      { isSelf: false, hostId: 'b', online: true, projects: [{ path }] },
    ];
    await page.submitCreate();
    await setImmediate();
    assert.deepEqual(calls[0], ['projects', 'a', true]);
    assert.equal(page.created, path === '/repo');
    if (path !== '/repo') assert.match(page.createError, /repo/);
  }
});

test('only a readable list on the online project computer can rule out a grant', async () => {
  for (const state of ['asleep', 'missing', 'unreadable', 'incomplete', 'unsupported', 'timeout', 'empty']) {
    const { page, calls } = proposalForm();
    const grant = { kind: 'project', hostId: 'b', path: '/repo', level: 'read' };
    page.grants = [grant];
    const target = { hostId: 'b', online: state !== 'asleep', projects: [] };
    if (state === 'unreadable') delete target.projects;
    if (state === 'incomplete') target.projects.push({ name: 'Repo' });
    page.store.targets = parseBotHostTargets(state === 'missing' ? [] : [target]);
    if (state === 'unsupported' || state === 'timeout') {
      page.prefill = null;
      page.store.requireHostClient = () => ({
        wire: { request: method => method },
        async call() {
          if (state === 'unsupported') throw new HostCallError('unknown_method', 'old');
          throw new Error('timeout');
        },
      });
    }
    await page.submitCreate();
    await setImmediate();
    assert.equal(page.created, state !== 'empty', state);
    assert.equal(calls.filter(([kind]) => kind === 'create').length, state === 'empty' ? 0 : 1, state);
    assert.deepEqual(page.grants, [grant]);
    if (state === 'empty') assert.match(page.createError, /repo/);
    else assert.equal(page.createError, '', state);
  }
});

const sshExec = { kind: 'ssh', serverId: 'ops', name: 'untrusted', level: 'exec' };
const server = { id: 'ops', name: 'Build Mac', alias: 'build', host: 'build.test', port: 2222, username: 'ops' };

test('a conflicting SSH edit sends the original grants and asks for a refresh without retrying', async () => {
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit, ...feedback, ...accessText, HostCallError, securityLock: {},
  });
  const { store } = openApp(new Map(), feedback);
  store.bots = [{ hostId: 'h1', id: 'bot', name: 'Helper', grants: [sshExec] }];
  store.botWriteGuard = () => () => true;
  store.hostSupportsOrigamiAvatars = () => false;
  const requests = [];
  const notices = [];
  store.showToast = message => notices.push(message);
  store.clients.get('h1').call = async req => {
    requests.push(req.params);
    throw new HostCallError('conflict', 'The grants changed. Refresh and try again.');
  };
  const page = Object.assign(new BotSettingsPage.struct(), {
    store, hostId: 'h1', botId: 'bot', strings: { language: 'zh-CN' },
  });
  page.removeGrantById(kit.botGrantId(sshExec));
  await setImmediate();
  assert.equal(notices.length, 1);
  assert.match(notices[0], /刷新/);
  assert.deepEqual(requests, [{ botId: 'bot', changes: { grants: [] }, baseGrants: [sshExec] }]);
});

function accessForm(language = 'en', parts = {}) {
  const dialogs = [];
  const creates = [];
  let sheet;
  const page = newBotForm({ ...parts, BotAddResourceSheet: (props) => { sheet = props; } }, {
    strings: { language }, getUIContext: () => ({ showAlertDialog: (dialog) => dialogs.push(dialog) }),
  });
  page.store.sshServersByHost = { a: [{ ...server }], b: [{ ...server, name: '', host: 'other.test' }] };
  page.store.getSshVault = async (host) => ({ enabled: true, servers: page.store.sshServersByHost[host] });
  page.store.createBot = async (host, draft) => { creates.push({ host, draft }); return { id: 'made' }; };
  function add(grants) {
    page.addResourceOpen = true;
    textOn(page);
    sheet.onAddGrants(grants);
    sheet.onDismiss();
  }
  return { page, dialogs, creates, add };
}

test('adding SSH execution names the Bot, home and real server, and cancel leaves read access alone', async () => {
  for (const lang of ['en', 'zh-CN']) {
    const { page, dialogs, add } = accessForm(lang);
    const read = { ...sshExec, level: 'read' };
    add([read]);
    assert.equal(dialogs.length, 0);
    add([sshExec]);
    assert.equal(dialogs.length, 1);
    for (const label of ['Assistant', 'First', 'Build Mac', 'ops@build.test:2222']) {
      assert.ok(dialogs[0].message.includes(label));
    }
    assert.doesNotMatch(dialogs[0].message, /untrusted/);
    assert.match(dialogs[0].message, lang === 'en' ? /run commands/i : /执行命令/);
    await page.submitCreate();
    assert.equal(page.created, false);
    dialogs[0].cancel();
    assert.deepEqual(page.grants, [read]);
  }
});

test('SSH execution approval follows neither a changed address nor a new home with the same server ID', async () => {
  const { page, dialogs, add } = accessForm();
  add([sshExec]);
  assert.equal(dialogs.length, 1);
  page.store.sshServersByHost.a[0].host = 'moved.test';
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  assert.deepEqual(page.grants, []);
  add([sshExec]);
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  assert.equal(page.grants[0].level, 'exec');
  page.selectHomeHost(page.store.hosts[1]);
  assert.deepEqual(page.grants, []);
  assert.match(dialogs[0].message, /Second/);
  assert.match(dialogs[0].message, /build.*ops@other.test:2222/);
  dialogs[0].primaryButton.action();
  assert.deepEqual(page.grants, []);
});

test('a prefilled execution grant needs confirmation, and the server is checked again at creation', async () => {
  const { page, dialogs, creates } = accessForm();
  page.grants = [sshExec];
  await page.submitCreate();
  assert.equal(creates.length, 0);
  assert.equal(dialogs.length, 1);
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  page.store.getSshVault = async () => ({ enabled: true, servers: [{ ...server, port: 22 }] });
  await page.submitCreate();
  assert.equal(creates.length, 0);
  assert.match(page.createError, /SSH/);
});

test('full chat access is an explicit choice for this home, cancel keeps the selected level', async () => {
  const { page, dialogs, creates } = accessForm();
  page.chatLevel = 'read';
  const choose = () => controls(page).find((item) => item.label === 'full').press();
  choose();
  assert.match(dialogs[0].message, /First.*Assistant/);
  dialogs.shift().primaryButton.action();
  assert.equal(page.chatLevel, 'read');
  choose();
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  assert.equal(page.chatLevel, 'full');
  await page.submitCreate();
  assert.equal(creates[0].draft.chatLevel, 'full');
});

test('a lost creation receipt blocks a second create and directs the user to the correct computer', async () => {
  for (const error of [
    new Error('network disconnected'), new HostCallError('internal', 'failed'),
    new HostCallError('timeout', 'timed out'), new HostCallError('host_restarted', 'restarted'),
    new HostCallError('host_offline', 'offline'), new Error('Missing bot in host response'),
  ]) {
    const { page, calls } = proposalForm();
    page.store.createBot = async () => { calls.push(['sent']); throw error; };
    await page.submitCreate();
    assert.match(page.createError, /First/);
    assert.match(page.createError, /Bot list/i);
    assert.equal(page.canCreate(), false);
    page.store.setOnline('a', false);
    page.store.setOnline('a', true);
    await page.submitCreate();
    assert.deepEqual(calls.map((call) => call[0]), ['read', 'sent']);
  }
});

test('a local pre-send failure or explicit refusal leaves the draft available to retry', async () => {
  for (const error of [new Error('offline'), new HostRequestNotStarted('stopped'),
    new HostCallError('invalid_params', 'name unavailable'), new HostCallError('forbidden', 'denied')]) {
    const page = newBotForm();
    page.store.createBot = async () => { throw error; };
    await page.submitCreate();
    assert.ok(page.createError);
    assert.doesNotMatch(page.createError, /Bot list/i);
    assert.equal(page.canCreate(), true);
    page.store.createBot = async () => ({ id: 'ok' });
    await page.submitCreate();
    assert.equal(page.created, true);
  }
});

test('a queued creation rechecks the displayed grant and origin decision before sending', async () => {
  const { page, current } = proposalForm();
  let eligible;
  page.grants = [{ kind: 'computer', hostId: null, level: 'read' }];
  page.store.createBot = async (_host, _draft, canSend) => {
    eligible = canSend;
    assert.equal(canSend(), true);
    page.grants[0].level = 'full';
    assert.equal(canSend(), false);
    page.grants[0].level = 'read';
    page.store.getThread = () => ({ entries: [
      { id: 'card', kind: 'bot_change', botChange: { ...current, outcome: { kind: 'declined' } } },
    ] });
    assert.equal(canSend(), false);
    throw new HostRequestNotStarted('stale');
  };
  await page.submitCreate();
  assert.equal(typeof eligible, 'function');
  assert.equal(page.canCreate(), true);
  assert.equal(page.created, false);
});

test('prefilled Full chat access is unchanged on open and must be confirmed before creating', async () => {
  const dialogs = [];
  const page = newBotForm({}, {
    prefill: {
      name: 'Assistant', handle: 'assistant', description: '', avatar: kit.defaultBotAvatar(),
      agentId: 'codex', grants: [], roleMarkdown: '', limits: kit.standardBotLimits(), chatLevel: 'full',
    },
    getUIContext: () => ({ showAlertDialog: (dialog) => dialogs.push(dialog) }),
  });
  page.store.createBot = async () => ({ id: 'bot' });
  assert.equal(page.chatLevel, 'full');
  assert.equal(dialogs.length, 0);
  await page.submitCreate();
  assert.equal(page.created, false);
  assert.equal(dialogs.length, 1);
  dialogs[0].cancel();
  assert.equal(page.chatLevel, kit.BOT_DEFAULT_CHAT_LEVEL);
});

test('creating from a proposal explains missing device credentials without treating cancellation as an error', async () => {
  for (const [language, result, message] of [
    ['zh-CN', 'notEnrolled', '先给手机设个锁屏密码，或者关掉「允许权限请求前需要验证」。'],
    ['en', 'unsupported', 'Set a screen lock first, or turn off “Require verification to allow a request”.'],
    ['en', 'canceled', ''],
  ]) {
    const { store } = openApp(new Map(), {
      notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
      securityLock: { verifySensitiveAction: async () => result },
    });
    store.effectiveAppLanguage = () => language;
    const notices = [];
    store.showToast = text => notices.push(text);
    const { page, calls } = proposalForm();
    page.store.mayApproveBotChange = (...args) => store.mayApproveBotChange(...args);
    await page.submitCreate();
    assert.deepEqual(calls, []);
    assert.deepEqual(notices, message ? [message] : []);
  }
});

test('edited proposals verify Allow before creation, once even when Full access also requires it', async () => {
  for (const full of [false, true]) {
    for (const accepted of [false, true]) {
      let prompts = 0;
      const { store } = openApp(new Map(), {
        notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
        securityLock: {
          verifySensitiveAction: async () => { prompts++; return accepted ? 'success' : 'canceled'; },
          confirmRoutineFullAccess: async () => { prompts++; return true; },
        },
      });
      const { page, calls } = proposalForm();
      page.grants = [{ kind: 'computer', hostId: null, level: full ? 'full' : 'write' }];
      page.store.mayApproveBotChange = (...args) => store.mayApproveBotChange(...args);
      await page.submitCreate();
      await setImmediate();
      assert.equal(prompts, 1);
      assert.deepEqual(calls.map(([kind]) => kind), accepted ? ['read', 'create', 'read', 'answer'] : []);
    }
  }
});

test('the original lock, pairing and connection also own personal setup and card replies', async () => {
  for (const change of ['none', 'locked', 'unlocked', 'repaired', 'during-read', 'queued']) {
    const lock = { lockCount: 0, isLocked: false };
    const { page, current, calls } = proposalForm({}, { setAsPersonal: true }, { securityLock: lock });
    const pending = Promise.withResolvers();
    let reads = 0;
    const followups = [];
    page.store.hostSupportsPersonalAgent = () => true;
    page.store.readProposal = async () => {
      if (++reads === 2 && change === 'during-read') lock.lockCount++;
      return current;
    };
    page.store.createBot = async () => { calls.push(['create']); return pending.promise; };
    page.store.setPersonalBot = async (_host, _id, _mode, guard) => followups.push(['personal', guard]);
    page.store.answerBotChange = async (...args) => followups.push(['answer', args.at(-1)]);
    const creating = page.submitCreate();
    await setImmediate();
    if (change === 'locked' || change === 'unlocked') lock.lockCount++;
    if (change === 'locked') lock.isLocked = true;
    if (change === 'repaired') page.store.hostPairingKey = () => 'new';
    pending.resolve({ id: 'made' });
    await creating;
    await setImmediate();
    assert.equal(page.created, true);
    assert.equal(calls.filter(([kind]) => kind === 'create').length, 1);
    if (change === 'queued') lock.lockCount++;
    assert.deepEqual(followups.map(([kind]) => kind), ['queued', 'none'].includes(change)
      ? ['personal', 'answer'] : change === 'during-read' ? ['personal'] : [], change);
    for (const [, guard] of followups) assert.equal(guard(), change === 'none', change);
  }
});

test('SSH and Full chat approvals belong to one Bot identity and home connection', async () => {
  for (const change of ['name', 'handle', 'pairing', 'connection', 'role', 'relocked']) {
    const lock = { lockCount: 0, isLocked: false, async confirmRoutineFullAccess() { return true; } };
    const { page, dialogs, creates, add } = accessForm('en', { securityLock: lock });
    add([sshExec]);
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    page.chooseChatLevel('full');
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    if (change === 'name') page.name = 'Different';
    if (change === 'handle') page.handle = 'another';
    if (change === 'pairing') page.store.hostPairingKey = () => 'new-key';
    if (change === 'connection') page.store.hostConnectionGeneration = () => 2;
    if (change === 'role') page.roleMarkdown = 'A different job';
    if (change === 'relocked') lock.lockCount++;
    await page.submitCreate();
    assert.equal(creates.length, 0, change);
    assert.ok(dialogs[0].message.includes(page.name));
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    assert.match(dialogs[0].message, /ops@build.test/);
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    await page.submitCreate();
    assert.equal(creates.length, 1);
    assert.equal(creates[0].draft.chatLevel, 'full');
    assert.deepEqual(creates[0].draft.grants, [sshExec]);
  }
});

test('even an identical fresh draft must ask again before granting SSH execution', async () => {
  for (const template of [undefined, kit.BOT_EXAMPLE_SPECS[0]]) {
    const { page, dialogs, creates, add } = accessForm();
    const start = () => {
      if (template) page.applyExample(template);
      else { page.startBlank(); page.name = 'Assistant'; }
    };
    start();
    add([sshExec]);
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    start();
    await page.submitCreate();
    assert.equal(creates.length, 0);
    assert.match(dialogs[0].message, /ops@build.test/);
  }
});

test('the approved Bot handle must still match when creation reaches the front of the queue', async () => {
  const { page, dialogs, add } = accessForm();
  add([sshExec]);
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  let canSend;
  page.store.createBot = async (_, __, current) => {
    assert.equal(current(), true);
    page.handle = 'someone-else';
    canSend = current();
    return { id: 'made' };
  };
  await page.submitCreate();
  assert.equal(canSend, false);
});

test('an SSH execution grant stays in a proposal until its server can be confirmed', async () => {
  const dialogs = [];
  const { page, current, calls } = proposalForm({}, {
    getUIContext: () => ({ showAlertDialog: dialog => dialogs.push(dialog) }),
  });
  current.bot.grants = [sshExec];
  page.prefill.sourceProposal = JSON.stringify(current.bot);
  page.grants = [sshExec];
  const reads = [];
  page.store.refreshSshServers = async host => {
    reads.push(host);
    if (reads.length > 1) page.store.sshServersByHost[host] = [server];
    return page.store.sshServersForHost(host);
  };
  page.store.getSshVault = async () => ({ enabled: true, servers: [server] });
  const created = [];
  page.store.createBot = async (_host, draft) => { created.push(draft.grants); return { id: 'made' }; };
  await page.submitCreate();
  assert.deepEqual(page.grants, [sshExec]);
  assert.match(page.createError, /SSH/);
  assert.equal(dialogs.length, 0);
  await page.submitCreate();
  assert.deepEqual(reads, ['a', 'a']);
  assert.deepEqual(created, []);
  assert.deepEqual(calls, []);
  assert.match(dialogs[0].message, /ops@build.test:2222/);
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  await page.submitCreate();
  await setImmediate();
  assert.deepEqual(created, [[sshExec]]);
  assert.equal(calls.filter(call => call[0] === 'answer').length, 1);
});

test('a late SSH list cannot confirm a grant after the draft changes', async () => {
  const { page, dialogs, creates } = accessForm();
  page.grants = [sshExec];
  page.store.sshServersByHost.a = [];
  const read = Promise.withResolvers();
  page.store.refreshSshServers = async host => {
    page.store.sshServersByHost[host] = await read.promise;
    return page.store.sshServersForHost(host);
  };
  const pending = page.submitCreate();
  page.name = 'Another Bot';
  read.resolve([server]);
  await pending;
  assert.equal(dialogs.length, 0);
  assert.deepEqual(creates, []);
  assert.deepEqual(page.grants, [sshExec]);
  assert.equal(page.canCreate(), true);
});


test('#2433: Chinese-only Bot name derives valid bot handle, deduplicates -2/-3 on same host, and preserves manual handle', async () => {
  const { NewBotPage } = loadNewBotPage();
  const BOT_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const created = [];
  const store = makeStore(
    [
      { id: 'host-a', name: 'Mac A', online: true },
      { id: 'host-b', name: 'Mac B', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  store.bots = [];
  store.createBot = async (hostId, draft) => {
    assert.match(draft.handle, BOT_HANDLE_RE, `handle "${draft.handle}" must match host BOT_HANDLE_RE`);
    created.push({ hostId, draft });
    store.bots = store.bots.concat([{ id: `b-${created.length}`, hostId, name: draft.name, handle: draft.handle }]);
    return { id: `b-${created.length}` };
  };

  // 1. First Chinese-only Bot "小助手" -> handle "bot" and creates successfully.
  const first = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    palette,
    strings: { language: 'zh-CN' },
  });
  first.startBlank();
  const [nameInput1] = all(first, 'TextInput');
  nameInput1.onChange[0]('小助手');
  assert.equal(first.handle, 'bot');
  assert.equal(first.canCreate(), true);
  await first.submitCreate();
  assert.equal(created.length, 1);
  assert.equal(created[0].draft.name, '小助手');
  assert.equal(created[0].draft.handle, 'bot');

  // 2. Second Bot with same Chinese name "小助手" on host-a -> auto-deduplicates to "bot-2".
  const second = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    palette,
    strings: { language: 'zh-CN' },
  });
  second.startBlank();
  all(second, 'TextInput')[0].onChange[0]('小助手');
  assert.equal(second.handle, 'bot-2');
  assert.equal(second.canCreate(), true);
  await second.submitCreate();
  assert.equal(created.length, 2);
  assert.equal(created[1].draft.handle, 'bot-2');

  // 3. Third Bot with same Chinese name "小助手" on host-a -> "bot-3", while host-b still gets "bot".
  const third = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    palette,
    strings: { language: 'zh-CN' },
  });
  third.startBlank();
  all(third, 'TextInput')[0].onChange[0]('小助手');
  assert.equal(third.handle, 'bot-3');
  third.selectHomeHost({ id: 'host-b', name: 'Mac B' });
  assert.equal(third.handle, 'bot');

  // 4. Manual handle is preserved as typed, and invalid leading dash/underscore handle blocks create.
  const [, handleInput] = all(third, 'TextInput');
  handleInput.onChange[0]('-bad-handle');
  assert.equal(third.canCreate(), false);
  handleInput.onChange[0]('my_helper');
  assert.equal(third.handle, 'my_helper');
  assert.equal(third.canCreate(), true);
  await third.submitCreate();
  assert.equal(created.length, 3);
  assert.equal(created[2].hostId, 'host-b');
  assert.equal(created[2].draft.handle, 'my_helper');
});

test('#2433: programmatic TextInput handle onChange echo does not lock handle as manually edited', () => {
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: 'Mac A', online: true },
      { id: 'host-b', name: 'Mac B', online: true },
    ],
    {
      'host-a': [{ id: 'claude-code', name: 'Claude Code' }],
      'host-b': [{ id: 'claude-code', name: 'Claude Code' }],
    },
  );
  store.bots = [{ id: 'existing-1', hostId: 'host-b', name: 'Reviewer', handle: 'reviewer' }];

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    palette,
    strings: { language: 'zh-CN' },
  });
  page.startBlank();

  // Type "reviewer" letter by letter; after every programmatic handle update,
  // emulate HarmonyOS TextInput firing onChange with the updated handle text.
  const target = 'reviewer';
  for (let i = 1; i <= target.length; i++) {
    const [nameInput] = all(page, 'TextInput');
    const prevHandle = page.handle;
    nameInput.onChange[0](target.slice(0, i));
    assert.equal(page.handle, target.slice(0, i));
    if (page.handle !== prevHandle) {
      const [, handleInput] = all(page, 'TextInput');
      handleInput.onChange[0](page.handle);
    }
  }
  assert.equal(page.handle, 'reviewer');
  assert.equal(page.handleEditedManually, false);

  // Switching host and store refresh still auto-deduplicate after programmatic echoes.
  page.selectHomeHost({ id: 'host-b', name: 'Mac B' });
  assert.equal(page.handle, 'reviewer-2');
  all(page, 'TextInput')[1].onChange[0](page.handle);
  assert.equal(page.handleEditedManually, false);

  store.bots = store.bots.concat([{ id: 'existing-2', hostId: 'host-b', name: 'Reviewer 2', handle: 'reviewer-2' }]);
  page.onStoreChanged();
  assert.equal(page.handle, 'reviewer-3');
  all(page, 'TextInput')[1].onChange[0](page.handle);
  assert.equal(page.handleEditedManually, false);

  // Once the user actually edits the handle, later name changes leave it untouched.
  all(page, 'TextInput')[1].onChange[0]('custom_reviewer');
  all(page, 'TextInput')[1].onChange[0](page.handle);
  assert.equal(page.handle, 'custom_reviewer');
  assert.equal(page.handleEditedManually, true);

  all(page, 'TextInput')[0].onChange[0]('Totally Different Name');
  assert.equal(page.handle, 'custom_reviewer');
  all(page, 'TextInput')[0].onChange[0]('小助手');
  assert.equal(page.handle, 'custom_reviewer');
});
