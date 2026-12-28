import { emptySecuritySnapshot } from '../main/ets/state/SecurityLockModel.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as protocol from '../main/ets/state/TerminalProtocol.ts';
import { parseMobileDeviceWireEvent } from '../main/ets/state/MobileDeviceProtocol.ts';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

/** What a page does, without what it draws: its fields and its methods above the first builder. */
function pageClass(path, name, names) {
  const source = read(path);
  const from = source.indexOf(`export struct ${name} {`);
  const to = source.indexOf('  @Builder', from);
  assert.ok(from > 0 && to > from, `${name} is where the test looks for it`);
  const code = (source.slice(from, to) + '}').replace('export struct', 'class')
    .replace(/@Watch\('\w+'\) /g, '').replace(/^ {2}@(State|Prop|ObjectLink|StorageProp\(\w+\)) /gm, '  ');
  return new Function(...Object.keys(names), `${stripTypeScriptTypes(code)}\nreturn ${name};`)(...Object.values(names));
}

const CHAT = 'chat-1';
const FOLDER = '/work/bot';
const terminal = (id, more = {}) => ({ id, projectPath: FOLDER, shell: 'zsh', title: id, sessionId: CHAT, ...more });
const device = (id, more = {}) => ({ id, name: id, platform: 'ios', kind: 'simulator', state: 'booted', ...more });

/** The terminals page over a computer that has `terminals` and `devices`. */
async function open({ terminals = [], devices = [], ...props }) {
  const listeners = [];
  const asked = [];
  const created = [];
  const store = {
    hostById: () => ({ id: 'mac', terminalAllowed: true }),
    hostOnline: () => true, findSession: () => undefined,
    onHostEvent: (told) => { listeners.push(told); return () => {}; },
    retainDeviceListWatch() {}, releaseDeviceListWatch() {}, showToast() {},
    listTerminalsFull: async (_host, folder) => {
      asked.push(folder);
      return protocol.parseTerminalInfoList(terminals.filter((t) => folder === undefined || t.projectPath === folder));
    },
    listMobileDevicesFull: async () => devices,
    fetchDevicesEnvironment: async () => null,
    terminalCreate: async (_host, folder, _cols, _rows, sessionId) => {
      created.push({ folder, sessionId });
      return protocol.parseTerminalInfoFull(terminal('new', { projectPath: folder, sessionId }));
    },
  };
  const Page = pageClass('pages/SurfacesPage.ets', 'SurfacesPage', {
    ...kit, ...protocol, parseMobileDeviceWireEvent, emptySecuritySnapshot,
    ListScroller: class { scrollToIndex() {} }, ScrollAlign: { AUTO: 'auto' },
    securityLock: { snapshot: () => ({ loaded: true, locked: false }), lockIfDue() {} },
    openingTerminals: new Map(), unconfirmedCreates: new Set(), terminalLeftAt: 0,
    loadStoredNumberPref: (_key, fallback) => fallback, writeAppearancePref() {},
    APPEARANCE_KEY_TERMINAL_SIZE: 'size', APPEARANCE_KEY_TERMINAL_LEFT: 'left',
    surfacesDeviceWatchSeq: 0, rawIdFromFullSession: (id) => id.slice(id.indexOf('/') + 1),
  });
  const page = Object.assign(new Page(), {
    store, hostId: 'mac', sessionId: `mac/${CHAT}`, projectPath: FOLDER, initialFocus: 'terminal', ...props,
  });
  page.aboutToAppear();
  await new Promise((done) => setTimeout(done, 0));
  const tell = (type, more) => listeners.forEach((told) => told('mac', { type, raw: { type, ...more } }));
  return { page, asked, created, tell, ids: () => page.terminals.map((t) => t.id) };
}

test('a terminal serves its own session, else the one whose agent started it', () => {
  const of = (raw) => protocol.terminalSessionOf(protocol.parseTerminalInfoFull(terminal('t', raw)));
  assert.equal(of({ sessionId: 'a', owner: { agentId: 'x', sessionId: 'b' } }), 'a');
  assert.equal(of({ sessionId: null, owner: { agentId: 'x', sessionId: 'b' } }), 'b');
  assert.equal(of({ sessionId: null }), '');
  const none = protocol.parseTerminalInfoList([terminal('t', { sessionId: null })]);
  assert.deepEqual(protocol.terminalsOfSession(none, ''), [], 'one without a session belongs to no chat');
});

test('from a Bot chat the page holds the terminals of that chat alone, in whatever folder', async () => {
  const at = await open({
    botChat: true,
    terminals: [
      terminal('other', { sessionId: 'chat-2' }), terminal('nobody', { sessionId: null }),
      terminal('mine'), terminal('agent', { sessionId: null, owner: { agentId: 'x', sessionId: CHAT } }),
      terminal('elsewhere', { projectPath: '/work/app' }),
    ],
  });
  assert.deepEqual(at.ids(), ['mine', 'agent', 'elsewhere']);
  assert.equal(at.page.selectedId, 'mine');
});

test('what opens elsewhere on the computer is not added, and what opens in the chat is shown', async () => {
  const at = await open({ botChat: true });
  assert.equal(at.page.selectedKind, 'none', 'the words that there is none');
  at.tell('terminal.info', { info: terminal('other', { sessionId: 'chat-2' }) });
  assert.deepEqual(at.ids(), []);
  assert.equal(at.page.selectedKind, 'none');
  at.tell('terminal.info', { info: terminal('mine') });
  assert.deepEqual(at.ids(), ['mine']);
  assert.deepEqual([at.page.selectedKind, at.page.selectedId], ['terminal', 'mine']);
  at.tell('terminal.info', { info: terminal('second') });
  assert.equal(at.page.selectedId, 'mine', 'the one being read stays');
  at.tell('terminal.info', { info: terminal('mine', { title: 'npm test' }) });
  assert.deepEqual(at.page.terminals.map((t) => t.title), ['npm test', 'second']);
  at.tell('terminal.removed', { id: 'mine' });
  assert.equal(at.page.selectedId, 'second');
  at.tell('terminal.removed', { id: 'second' });
  assert.equal(at.page.selectedKind, 'none');
});

test('an empty page opens no terminal by itself, and no device in its place', async () => {
  const at = await open({
    botChat: true,
    devices: [
      device('used elsewhere', { sessionId: 'chat-2', operator: { user: false } }),
      device('of this chat', { sessionId: CHAT }),
    ],
  });
  assert.equal(at.page.selectedKind, 'none');
  assert.deepEqual(at.page.openDevices().map((d) => d.id), ['of this chat']);
  assert.deepEqual(at.created, []);
  await at.page.createNewTerminal();
  assert.deepEqual(at.created, [{ folder: FOLDER, sessionId: CHAT }]);
  assert.deepEqual([at.page.selectedKind, at.page.selectedId], ['terminal', 'new']);
});

test('a session keeps the terminals of its folder', async () => {
  const at = await open({
    terminals: [terminal('other', { sessionId: 'chat-2' }), terminal('elsewhere', { projectPath: '/work/app' })],
    devices: [device('used elsewhere', { sessionId: 'chat-2', operator: { user: false } }),
      device('mine', { sessionId: CHAT })],
  });
  assert.deepEqual(at.asked, [FOLDER]);
  assert.deepEqual(at.ids(), ['other']);
  // Terminals follow the project folder. Open devices are limited to the current session.
  assert.deepEqual(at.page.openDevices().map((d) => d.id), ['mine']);
  at.tell('terminal.info', { info: terminal('new one', { sessionId: 'chat-3' }) });
  assert.deepEqual(at.ids(), ['other', 'new one']);
});

/** The Bot chat page over a store with one computer. */
function chat(host, more = {}) {
  const drafts = new Map();
  const store = {
    isHostConnected: () => true, hostById: (id) => (id === 'mac' ? host : undefined),
    draftText: (id) => drafts.get(id) ?? '', setDraft: (id, text) => drafts.set(id, text),
    findSession: () => undefined, activeSessionId: null, botById: () => undefined, ...more,
  };
  const Page = pageClass('pages/BotChatPage.ets', 'BotChatPage', {
    ...kit, TextAreaController: class {}, PendingActionTracker,
  });
  const page = Object.assign(new Page(), { store, hostId: 'mac', botId: 'bot', activeSessionId: CHAT });
  return { page, drafts };
}

test('the overview offers the terminals only of a started chat, on a computer that allows them', () => {
  assert.equal(chat({ terminalAllowed: true }).page.canOpenTerminal(), true);
  assert.equal(chat({ terminalAllowed: false }).page.canOpenTerminal(), false);
  assert.equal(chat({}).page.canOpenTerminal(), false, 'a computer too old to say');
  assert.equal(chat(undefined).page.canOpenTerminal(), false);
  const { page } = chat({ terminalAllowed: true });
  page.activeSessionId = '';
  assert.equal(page.canOpenTerminal(), false, 'a chat that has not started');
});

test('a new terminal opens in the folder of the chat, also while the chat itself still loads', () => {
  const summary = { projectPath: FOLDER };
  const loaded = chat({}, { activeSessionId: `mac/${CHAT}`, activeThread: { projectPath: FOLDER } });
  loaded.page.terminalOf = `mac/${CHAT}`;
  assert.equal(loaded.page.terminalFolder(), FOLDER);
  const loading = chat({}, {
    activeSessionId: 'mac/another', activeSummary: { projectPath: '/work/app' }, activeThread: {},
    findSession: (id) => (id === `mac/${CHAT}` ? summary : undefined),
  });
  loading.page.terminalOf = `mac/${CHAT}`;
  assert.equal(loading.page.terminalFolder(), FOLDER);
});

test('a reference to a terminal is added to the message being written, not put in its place', () => {
  const { page, drafts } = chat({});
  const id = `mac/${CHAT}`;
  page.terminalOf = id;
  page.referInMessage('@terminal:zsh ');
  assert.equal(drafts.get(id), '@terminal:zsh ');
  assert.equal(page.terminalOf, '', 'back in the chat');
  drafts.set(id, 'Look at');
  page.terminalOf = id;
  page.referInMessage('@terminal:zsh ');
  assert.equal(drafts.get(id), 'Look at\n@terminal:zsh ');
});

test('disconnect, revoked access or switching sessions closes a Bot terminal and drops stale references', () => {
  for (const change of ['disconnect', 'revoke', 'switch']) {
    const host = { terminalAllowed: true };
    const { page, drafts } = chat(host);
    page.syncDockPlace = () => {};
    page.syncFirstSend = () => {};
    page.firstDraftStored = false;
    page.terminalOf = `mac/${CHAT}`;
    if (change === 'disconnect') page.store.isHostConnected = () => false;
    if (change === 'revoke') host.terminalAllowed = false;
    if (change === 'switch') page.activeSessionId = 'next';
    page.onStoreChanged();
    assert.equal(page.terminalOf, '', change);
    page.referInMessage('@terminal:old');
    assert.equal(drafts.size, 0, change);
  }
});

test('the entry, the page and the words are drawn', () => {
  const overview = read('components/BotAVComponents.ets');
  assert.match(overview, /if \(this\.showTerminal\) \{[\s\S]{0,700}onClick\(\(\): void => this\.onOpenTerminal\(\)\)/);
  assert.match(overview, /showTerminal: this\.showTerminal,[\s\S]{0,200}this\.onDismiss\(\);\s+this\.onOpenTerminal\(\);/);
  const page = read('pages/BotChatPage.ets');
  assert.match(page, /showTerminal: this\.canOpenTerminal\(\),/);
  assert.match(page, /onOpenTerminal: \(\): void => \{ if \(this\.hostConnected\(\) && this\.canOpenTerminal\(\)\) this\.terminalOf = this\.resolvedFullSessionId\(\); \}/);
  assert.match(page, /if \(this\.terminalOf\.length > 0\) \{[\s\S]{0,500}botChat: true,/);
  assert.match(page, /private resetForChatSwitch\(\): void \{[^}]*this\.terminalOf = '';/);
  assert.match(read('pages/SurfacesPage.ets'), /else if \(this\.botChat\) \{\s+Text\(this\.copy\(\)\.noTerminalInChatHint\)/);
  assert.match(read('pages/SurfacesPage.ets'), /this\.botChat \? this\.copy\(\)\.noTerminalInChat :/);
});
