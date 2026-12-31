import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/TerminalProtocol.ts';
import { parseMobileDeviceWireEvent } from '../main/ets/state/MobileDeviceProtocol.ts';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

function pageClass(path, name, names) {
  const source = read(path);
  const from = source.indexOf(`export struct ${name} {`);
  const to = source.indexOf('  @Builder', from);
  assert.ok(from > 0 && to > from, `${name} is where the test looks for it`);
  const code = (source.slice(from, to) + '}').replace('export struct', 'class')
    .replace(/@Watch\('\w+'\) /g, '').replace(/^ {2}@(State|Prop|ObjectLink|StorageProp\(\w+\)) /gm, '  ');
  return new Function(...Object.keys(names), `${stripTypeScriptTypes(code)}\nreturn ${name};`)(...Object.values(names));
}

const FOLDER = '/work/app';
const terminal = (id, more = {}) => ({ id, projectPath: FOLDER, shell: 'zsh', title: id, sessionId: 's1', ...more });

async function openSurfaces(terminals) {
  const listeners = [];
  const killed = [];
  const store = {
    hostById: () => ({ id: 'mac', terminalAllowed: true }),
    hostOnline: () => true,
    onHostEvent: (told) => { listeners.push(told); return () => {}; },
    retainDeviceListWatch() {}, releaseDeviceListWatch() {}, showToast() {}, findSession() {},
    listTerminalsFull: async () => protocol.parseTerminalInfoList(terminals),
    listMobileDevicesFull: async () => [],
    fetchDevicesEnvironment: async () => null,
    terminalKill: async (_host, id) => { killed.push(id); },
    terminalRestart: async () => null,
    terminalRename: async () => null,
  };
  const { deviceDisconnectLabel } = load('components/LiveSurfaceParts.ets', kit);
  const Page = pageClass('pages/SurfacesPage.ets', 'SurfacesPage', {
    ...kit, ...protocol, parseMobileDeviceWireEvent, deviceDisconnectLabel,
    ListScroller: class { scrollToIndex() {} }, ScrollAlign: { AUTO: 'auto' },
    emptySecuritySnapshot: () => ({}), writeAppearancePref() {}, loadStoredNumberPref: (_key, fallback) => fallback,
    APPEARANCE_KEY_TERMINAL_SIZE: 'font', APPEARANCE_KEY_TERMINAL_LEFT: 'left',
    securityLock: { lockIfDue() {}, snapshot: () => ({ loaded: true }) },
    terminalPageText: () => ({ fontSize: 'Font size' }),
    terminalDevicesCopy: () => ({
      rename: 'Rename',
      referenceInConversation: 'Reference in conversation',
      stopAgentUsingIt: 'Stop {agent} using it',
      restart: 'Restart',
      killTerminal: 'Close terminal',
    }),
    formatLiveCopy: (t, k, v) => t.replace(`{${k}}`, v),
    surfacesDeviceWatchSeq: 0, terminalLeftAt: 0, openingTerminals: new Map(),
    unconfirmedCreates: new Set(), rawIdFromFullSession: (id) => id.slice(id.indexOf('/') + 1),
  });
  const page = Object.assign(new Page(), {
    store, hostId: 'mac', sessionId: 'mac/s1', projectPath: FOLDER, initialFocus: 'terminal', language: 'en',
  });
  page.aboutToAppear();
  await new Promise((done) => setTimeout(done, 0));
  const tell = (type, more) => listeners.forEach((told) => told('mac', { type, raw: { type, ...more } }));
  return { page, killed, tell };
}

test('terminalNeedsCloseConfirm asks when running or unknown, closes at once when idle or ended', () => {
  assert.equal(typeof kit.terminalNeedsCloseConfirm, 'function');
  const check = kit.terminalNeedsCloseConfirm;
  const parse = (more) => protocol.parseTerminalInfoFull(terminal('t1', more));

  assert.equal(check(null), true, 'missing info asks before closing');
  assert.equal(check(undefined), true, 'undefined info asks before closing');
  assert.equal(check(parse({})), true, 'missing busy flag on wire asks before closing');
  assert.equal(check(parse({ busy: true })), true, 'running program asks before closing');
  assert.equal(check(parse({ busy: false })), false, 'idle prompt closes immediately');
  assert.equal(check(parse({ busy: true, exitCode: 0 })), false, 'exited terminal closes immediately');
  assert.equal(check({ ...parse({ busy: true }), stale: true }), false, 'stale terminal closes immediately');
  assert.equal(check(parse({ exitCode: 1 })), false, 'exited terminal with unknown busy closes immediately');
});

test('SurfacesPage asks before closing a running or unknown-state terminal and closes idle ones at once', async () => {
  const { page, killed, tell } = await openSurfaces([
    terminal('run', { busy: true }),
    terminal('idle', { busy: false }),
    terminal('unknown'),
  ]);
  const closeActionOf = (id) => {
    const info = page.terminals.find((t) => t.id === id);
    const items = page.terminalTabMenu(info);
    return items[items.length - 1];
  };

  // Running terminal asks first and only kills after confirmation.
  closeActionOf('run').action();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(killed, []);
  assert.equal(page.killConfirmOpen, true);
  assert.equal(page.killConfirmTerminalId, 'run');

  page.selectedId = 'idle';
  await page.confirmKillTerminal();
  assert.deepEqual(killed, ['run']);
  assert.equal(page.killConfirmOpen, false);

  // Unknown busy flag asks as if running.
  closeActionOf('unknown').action();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(killed, ['run']);
  assert.equal(page.killConfirmOpen, true);
  page.killConfirmOpen = false;
  page.killConfirmTerminalId = '';

  // Idle terminal closes at once.
  const idleItem = closeActionOf('idle');
  idleItem.action();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(killed, ['run', 'idle']);
  assert.equal(page.killConfirmOpen, false);

  // If a menu was built while idle and the terminal starts running before tap, it asks using live state.
  tell('terminal.info', { info: terminal('idle', { busy: true }) });
  idleItem.action();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(killed, ['run', 'idle']);
  assert.equal(page.killConfirmOpen, true);

  tell('terminal.removed', { id: 'idle' });
  assert.equal(page.killConfirmOpen, false);
  await page.confirmKillTerminal();
  assert.deepEqual(killed, ['run', 'idle']);
});

test('TerminalPage discards a pending resize when the original size is restored', () => {
  const pending = new Map();
  const Page = pageClass('pages/TerminalPage.ets', 'TerminalPage', {
    ...kit, RenderingContextSettings: class {}, CanvasRenderingContext2D: class {}, LengthMetricsUnit: {},
    CELL_W_VP: 8, CELL_H_VP: 16, PAD_X_VP: 8, PAD_Y_VP: 6,
    setTimeout(fn) { pending.set(1, fn); return 1; },
    clearTimeout(id) { pending.delete(id); },
  });
  const page = Object.assign(new Page(), {
    store: { hostPairingKey: () => 'pair' }, sentCols: 40, sentRows: 20, canvasWidthVp: 336, canvasHeightVp: 172,
  });
  page.scheduleResize(false);
  assert.equal(pending.size, 1);
  page.canvasHeightVp = 332;
  page.scheduleResize(false);
  assert.equal(pending.size, 0);
});

test('SurfacesPage and TerminalPage share the close confirmation rule and sheet, and draw three dots as one icon', () => {
  const surfaces = read('pages/SurfacesPage.ets');
  const termPage = read('pages/TerminalPage.ets');

  assert.match(surfaces, /terminalNeedsCloseConfirm\(/);
  assert.match(termPage, /terminalNeedsCloseConfirm\(/);
  assert.match(surfaces, /TerminalKillConfirmSheet\(/);
  assert.match(termPage, /TerminalKillConfirmSheet\(/);
  assert.doesNotMatch(surfaces, /killConfirmTitle/);
  assert.doesNotMatch(termPage, /killConfirmTitle/);

  assert.doesNotMatch(surfaces, /Text\('•••'\)/);
  assert.doesNotMatch(termPage, /Text\('•••'\)/);
});

test('only exited tabs restart and only granted user terminals offer revocation', async () => {
  const { page } = await openSurfaces([
    terminal('mine', { agentAllowed: true }), terminal('other', { owner: { agentId: 'agent' }, agentAllowed: true }),
    terminal('ended', { exitCode: 0 }), terminal('active', { control: { kind: 'agent' } }),
  ]);
  const find = id => page.terminals.find(t => t.id === id);
  const menu = id => page.terminalTabMenu(find(id));
  assert.ok(menu('mine').some(item => item.value.startsWith('Stop ')));
  for (const id of ['other', 'active', 'ended']) assert.ok(!menu(id).some(item => item.value.startsWith('Stop ')));
  assert.ok(!menu('mine').some(item => item.value === 'Restart'));
  assert.ok(menu('ended').some(item => item.value === 'Restart'));
  const stopped = menu('mine').find(item => item.value.startsWith('Stop '));
  const restart = menu('ended').find(item => item.value === 'Restart');
  const calls = [];
  page.store.requestHost = async () => calls.push('stop');
  page.store.terminalRestart = async () => calls.push('restart');
  find('mine').agentAllowed = false;
  find('ended').exitCode = undefined;
  stopped.action();
  restart.action();
  assert.deepEqual(calls, []);
  page.aboutToDisappear();
});
