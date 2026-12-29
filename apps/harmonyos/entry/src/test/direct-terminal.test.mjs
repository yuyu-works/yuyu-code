import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import { projectFilesText, terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import { fileDrafts } from '../main/ets/state/FileDrafts.ts';
import { hasNoDeviceAuth } from '../main/ets/state/SecurityLockModel.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/TerminalProtocol.ts';
import { parseMobileDeviceWireEvent } from '../main/ets/state/MobileDeviceProtocol.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const { deviceDisconnectLabel, SurfaceTabPill } = load('components/LiveSurfaceParts.ets', kit);
const info = (id, projectPath = '/p') => protocol.parseTerminalInfoFull({ id, projectPath, title: id });

function surfaceParts(options) {
  const created = [], guards = [], listed = [], deviceCalls = [], toasts = [], prompts = [];
  const folders = [];
  let connection, tell, closed = 0;
  const kept = options.kept ?? {};
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => kept[key] ?? fallback,
    putSync: (key, value) => {
      if (options.writeFails) throw new Error('unavailable');
      kept[key] = value;
    },
    flush: async () => {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const security = { locked: false, authenticating: false, loaded: true, ...options.security };
  const securityLock = {
    snapshot: () => security, lockIfDue() {},
    confirmIdentity: async () => { prompts.push(true); return options.auth?.() ?? 'success'; },
  };
  const { SurfacesPage } = load('pages/SurfacesPage.ets', {
    ...kit, ...protocol, ...prefs, hasNoDeviceAuth, terminalPageText, ...load('theme/TerminalDevicesStrings.ets'),
    securityLock, emptySecuritySnapshot: () => security, parseMobileDeviceWireEvent, deviceDisconnectLabel,
    SurfaceTabPill, ...options.parts, ListScroller: class { scrollToIndex(index) { options.scrolled?.push(index); } },
    formatLiveCopy: (t, k, v) => t.replace('{' + k + '}', v),
  });
  const store = {
    findSession: () => undefined,
    hostOnline: () => options.online !== false,
    hostById: () => ({ name: 'Laptop', terminalAllowed: options.allowed !== false }),
    onHostEvent(listener) { tell = listener; return () => {}; },
    onHostConnectionChange(listener) { connection = listener; return () => {}; },
    retainDeviceListWatch: () => deviceCalls.push('watch'), releaseDeviceListWatch() {},
    listMobileDevicesFull: async () => { deviceCalls.push('list'); return []; },
    fetchDevicesEnvironment: async () => { deviceCalls.push('environment'); return null; },
    showToast: msg => toasts.push(msg),
    refreshHostProjects: async () => {}, projectsLoadedHosts: { h: true },
    projectsForHost: () => options.projects ?? [{ path: '/p', lastOpenedAt: 5 }],
    terminalHomeFolder: async () => options.home,
    listTerminalsFull: async (_hostId, project) => {
      listed.push(protocol.buildTerminalsListParams(project));
      return options.list?.() ?? [];
    },
    terminalCreate: async (...args) => {
      created.push(args.slice(0, 5));
      guards.push(args[5]);
      folders.push(args[6]);
      return options.create?.() ?? info('new', args[1]);
    },
  };
  return { SurfacesPage, store, prefs, kept, created, guards, folders, listed, deviceCalls, toasts, prompts, security,
    close: () => { closed++; }, closed: () => closed,
    reconnect: () => connection('h'), event: (type, data) => tell('h', { type, raw: { type, ...data } }) };
}

function surfaces(options = {}) {
  const view = surfaceParts(options);
  const page = open(view.SurfacesPage, {
    store: view.store, hostId: 'h', projectPath: options.project ?? '', language: 'en', palette: {},
    terminalOnly: !options.session, sessionId: options.session ?? '', initialFocus: 'terminal', onClose: view.close,
  });
  return { ...view, page };
}

test('only new background output marks a terminal, once, until selected or removed', async t => {
  const view = surfaces({ list: () => [info('first'), info('second')] });
  const { page, event } = view;
  t.after(() => page.aboutToDisappear());
  await tick();
  event('terminal.data', { id: 'first', data: 'shown' });
  event('terminal.replay', { id: 'second', replay: 'history' });
  event('terminal.data', { id: 'second', data: '' });
  assert.doesNotMatch(textOn(page), /new output/i);
  event('terminal.data', { id: 'second', data: 'activity' });
  event('terminal.data', { id: 'second', data: 'more' });
  assert.match(textOn(page), /second New output/);
  page.language = 'zh-CN';
  const tab = controls(page).find(c => c.label.includes('second 有新输出'));
  tab.press();
  assert.equal(page.selectedId, 'second');
  assert.doesNotMatch(textOn(page), /有新输出/);
  event('terminal.data', { id: 'first', data: 'again' });
  assert.match(textOn(page), /first 有新输出/);
  event('terminal.removed', { id: 'first' });
  event('terminal.info', { info: info('first') });
  assert.doesNotMatch(textOn(page), /有新输出/);
  event('terminal.data', { id: 'first', data: 'again' });
  event('terminal', { allowed: false });
  await page.reloadAll(false);
  assert.doesNotMatch(textOn(page), /有新输出/);
});

test('the tab strip follows the selected terminal, a device and a newly created terminal', async t => {
  const scrolled = [];
  const view = surfaces({ session: 'h/s', project: '/p', scrolled,
    list: () => Array.from({ length: 12 }, (_, i) => info('tab' + i)) });
  const { page } = view;
  t.after(() => page.aboutToDisappear());
  await tick();
  const follow = async index => {
    textOn(page);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(scrolled.at(-1), index);
  };
  controls(page).find(c => c.label.endsWith('tab11')).press();
  await follow(11);
  page.devices = [{ sessionId: 's', id: 'tab11', name: 'Phone', state: 'online' }];
  page.store.listMobileDevicesFull = async () => page.devices;
  controls(page).find(c => c.label.endsWith('Phone')).press();
  await follow(12);
  view.event('terminal.data', { id: 'tab11', data: 'unseen' });
  assert.match(textOn(page), /tab11 New output/);
  controls(page).find(c => c.label.endsWith('tab0')).press();
  await follow(0);
  await page.createNewTerminal();
  assert.equal(page.selectedId, 'new');
  await follow(12);
});

test('canvas taps ask for the exact printed link before opening it, even in a session sheet', () => {
  const alerts = [], opened = [], toasts = [];
  const context = { showAlertDialog: options => alerts.push(options), getHostContext: () => ({}) };
  const { TerminalPage } = load('pages/TerminalPage.ets', {
    ...kit, ...protocol, ...load('theme/TerminalDevicesStrings.ets'), terminalPageText,
    formatLiveCopy: (t, k, v) => t.replace('{' + k + '}', v),
    openGuardedExternalLink: (_ctx, url, language, options) => opened.push({ url, language, options }),
  });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'host', terminalId: 'term', palette: {}, embedded: true, language: 'zh-CN',
    store: { showToast: msg => toasts.push(msg) }, getUIContext: () => context,
    locked: false, loading: false, canvasReady: true, replayed: true, fontSize: 18,
    info: { ...info('term'), control: { kind: 'agent' } },
  });
  const url = 'https://example.org/app?a=1&b=2';
  page.emulator.resize(20, 8);
  page.emulator.feed(' '.repeat(13) + url + '\r\n' + 'line\r\n'.repeat(6));
  page.scrollOffset = 2;
  const click = all(page, 'Canvas')[0].onClick[0];
  const point = { x: 8 + 3.5 * page.cellWidth(), y: 6 + 2.5 * page.cellHeight() };
  click(point);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].title, '打开这个链接？');
  assert.equal(alerts[0].message, url);
  assert.equal(page.tapGuardOpen, false);
  alerts[0].primaryButton.action();
  alerts[0].secondaryButton.action();
  assert.equal(opened.length, 0);
  click(point);
  page.emulator.reset();
  page.emulator.feed('https://different.example/');
  alerts[1].secondaryButton.action();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, url);
  assert.equal(opened[0].language, 'zh-CN');
  opened[0].options.onOpenFailed();
  assert.deepEqual(toasts, [terminalPageText('zh-CN').linkOpenFailed]);
  click({ x: 7, y: 7 });
  assert.equal(page.tapGuardOpen, true, 'a non-link tap still offers take over');
  page.tapGuardOpen = false;
  page.language = 'en';
  click({ x: 9, y: 7 });
  assert.equal(alerts[2].title, 'Open this link?');
  page.locked = true;
  page.onLockChanged();
  click({ x: 9, y: 7 });
  assert.equal(alerts.length, 3);
  alerts[2].secondaryButton.action();
  assert.equal(opened.length, 1);
  page.locked = false;
  click({ x: 9, y: 7 });
  page.aboutToDisappear();
  alerts[3].secondaryButton.action();
  assert.equal(opened.length, 1);
});

test('computer terminals skip devices, omit projectPath and create once despite a stale empty list', async () => {
  const late = Promise.withResolvers();
  let first = true;
  const view = surfaces({ list: () => { if (first) { first = false; return late.promise; } return []; } });
  await view.page.reloadAll(false);
  late.resolve([]);
  await tick();
  assert.deepEqual(view.deviceCalls, []);
  assert.deepEqual(view.listed, [{}, {}]);
  assert.deepEqual(view.created, [['h', '/p', 80, 24, undefined]]);
  assert.equal(view.page.selectedId, 'new');
  view.page.aboutToDisappear();
  assert.equal(view.closed(), 0);
});

test('returning from the project while the first terminal is starting waits for that shell', async () => {
  const pending = Promise.withResolvers();
  const running = [];
  const view = surfaces({ project: '/p', list: () => running.slice(), create: () => pending.promise });
  await tick();
  assert.equal(view.created.length, 1);
  view.page.aboutToDisappear();
  const next = open({ struct: view.page.constructor }, {
    store: view.page.store, hostId: 'h', terminalOnly: true, language: 'en', palette: {},
  });
  await tick();
  running.push(info('started'));
  pending.resolve(running[0]);
  await tick();
  assert.equal(view.created.length, 1, 'going back and reopening must not create another shell');
  assert.equal(next.selectedId, 'started');
});

test('project starts after reconnect without a session, respects live events and revocation', async () => {
  const options = { online: false, project: '/work' };
  const view = surfaces(options);
  await tick();
  assert.deepEqual(view.listed, []);
  options.online = true;
  view.reconnect();
  await tick();
  assert.deepEqual(view.listed, [{ projectPath: '/work' }]);
  assert.deepEqual(view.created, [['h', '/work', 80, 24, undefined]]);
  view.event('terminal.info', { info: info('other') });
  assert.deepEqual(view.page.terminals.map(t => t.id), ['new']);
  options.allowed = false;
  view.event('terminal', { allowed: false });
  assert.equal(view.closed(), 1);
  assert.equal(view.toasts.length, 1);
});

test('a live terminal takes priority over an older empty reply, and failures never imply empty', async () => {
  const late = Promise.withResolvers();
  const view = surfaces({ project: '/p', list: () => late.promise });
  view.event('terminal.info', { info: info('live') });
  late.resolve([]);
  await tick();
  assert.equal(view.page.selectedId, 'live');
  assert.deepEqual(view.created, []);
  const broken = surfaces({ list: async () => { throw new Error('offline'); } });
  await tick();
  assert.deepEqual(broken.created, []);
  assert.ok(textOn(broken.page).includes('offline'));
});

test('terminal access stays visible when disabled and no usable project cannot create', async () => {
  const disabled = surfaces({ allowed: false });
  const empty = surfaces({ projects: [] });
  await tick();
  assert.deepEqual(disabled.listed, []);
  assert.ok(textOn(disabled.page).includes('Remote access'));
  assert.deepEqual(empty.created, []);
  assert.ok(textOn(empty.page).includes('No projects are available on this computer.'));
});

test('the terminal waits for app unlock, stays locked on cancel, and persists the first departure', async () => {
  const kept = {};
  const away = surfaces({ kept, session: 'h/s', list: () => [info('running')] });
  await tick();
  textOn(away.page);
  away.page.foreground = false;
  textOn(away.page);
  const left = kept['terminal.leftAt'];
  assert.ok(left > 0);
  away.page.aboutToDisappear();
  kept['terminal.leftAt'] = left - 300000;
  let answer = 'canceled';
  const back = surfaces({ kept, list: () => [info('running')], security: { locked: true }, auth: () => answer });
  await tick();
  textOn(back.page);
  assert.equal(back.page.locked, true);
  assert.equal(back.prompts.length, 0);
  back.security.locked = false;
  textOn(back.page);
  await tick();
  assert.equal(back.prompts.length, 1);
  assert.equal(back.page.locked, true);
  assert.equal(kept['terminal.leftAt'], left - 300000);
  answer = 'failed';
  await back.page.unlockTerminal(false);
  assert.equal(back.page.locked, true);
  answer = 'success';
  await back.page.unlockTerminal(false);
  assert.equal(back.page.locked, false);
  assert.equal(kept['terminal.leftAt'], 0);
});

test('a short stay away clears the timer and a phone with no credentials may return', async () => {
  const kept = { 'terminal.leftAt': Date.now() - 1000 };
  const brief = surfaces({ kept, list: () => [info('running')] });
  await tick();
  assert.equal(kept['terminal.leftAt'], 0);
  assert.deepEqual(brief.prompts, []);
  brief.page.aboutToDisappear();
  assert.ok(kept['terminal.leftAt'] > 0);
  kept['terminal.leftAt'] -= 300000;
  const back = surfaces({ kept, auth: () => 'notEnrolled', security: {
    capability: { pin: 'notEnrolled', face: 'unsupported', fingerprint: 'notEnrolled' },
  } });
  await tick();
  assert.equal(back.page.locked, false);
  assert.equal(back.created.length, 1);
});

test('an unknown authentication method does not count as a phone without credentials', async () => {
  const view = surfaces({ kept: { 'terminal.leftAt': Date.now() - 300000 }, auth: () => 'notEnrolled',
    security: { capability: { pin: 'notEnrolled', face: 'unknown', fingerprint: 'unsupported' } } });
  await tick();
  assert.equal(view.page.locked, true, 'an unknown method must keep the terminal locked');
  assert.deepEqual(view.created, []);
});

test('a failed preference write cannot erase a background interval', async t => {
  const left = Date.now();
  const view = surfaces({ writeFails: true, auth: () => 'canceled', list: () => [info('one')] });
  await tick();
  textOn(view.page);
  view.page.foreground = false;
  textOn(view.page);
  t.mock.method(Date, 'now', () => left + 310000);
  view.page.foreground = true;
  textOn(view.page);
  await tick();
  assert.equal(view.page.locked, true, 'keep the departure even when the write failed');
  assert.equal(view.prompts.length, 1);
});

test('the terminal drops queued input, pasted text, key bar bytes and interrupts when locked', async () => {
  const sent = [];
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false, store: { terminalInput: (...args) => sent.push(args) },
  });
  page.sendInput('queued');
  page.locked = true;
  page.inputDraft = 'paste';
  page.submitDraft(true);
  page.sendInput('key');
  page.sendInterrupt();
  await page.inputChain;
  assert.deepEqual(sent, []);
});

test('changing terminal font resizes the live grid immediately', () => {
  const sizes = [];
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false, store: {
      hostPairingKey: () => 'pair', terminalResize: async (...args) => sizes.push(args.slice(0, 4)),
    },
    canvasWidthVp: 386, canvasHeightVp: 342, fontSize: 12,
  });
  page.scheduleResize(true);
  page.fontSize = 18;
  page.onFontChanged();
  assert.deepEqual(sizes, [['h', 't', 50, 20], ['h', 't', 33, 13]]);
});

function resizePage() {
  const requests = [];
  let pairing = 'one';
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false, canvasWidthVp: 312, canvasHeightVp: 342,
    store: {
      hostPairingKey: () => pairing,
      terminalResize: (_host, _id, cols, rows, current) => {
        const result = Promise.withResolvers();
        requests.push({ cols, rows, current, ...result });
        return result.promise;
      },
    },
  });
  return { page, requests, replace: () => { pairing = 'two'; } };
}

test('terminal resize keeps the latest acknowledgement and retries only the active pairing', async () => {
  const { page, requests, replace } = resizePage();
  page.scheduleResize(true);
  page.canvasWidthVp = 608;
  page.scheduleResize(true);
  assert.equal(requests.length, 2);
  assert.equal(page.sentCols, 0);
  requests[1].resolve();
  await tick();
  requests[0].resolve();
  await tick();
  assert.equal(page.sentCols, 80);
  page.canvasWidthVp = 386;
  page.scheduleResize(true);
  page.locked = true;
  page.onLockChanged();
  page.locked = false;
  page.onLockChanged();
  requests[2].reject(new Error('offline'));
  await tick();
  assert.deepEqual(requests.map(r => r.cols), [40, 80, 50, 50]);
  assert.equal(requests[3].current(), true);
  page.locked = true;
  page.onLockChanged();
  assert.equal(requests[3].current(), false);
  requests[3].reject(new Error('offline'));
  await tick();
  replace();
  page.locked = false;
  page.onLockChanged();
  assert.equal(requests.length, 4);
  page.aboutToDisappear();
});

test('terminal resize restores the original layout even with an earlier size in flight', async () => {
  const { page, requests } = resizePage();
  page.scheduleResize(true);
  requests[0].resolve();
  await tick();
  page.canvasWidthVp = 608;
  page.scheduleResize(true);
  page.canvasWidthVp = 386;
  page.scheduleResize(false);
  page.canvasWidthVp = 312;
  page.scheduleResize(true);
  assert.deepEqual(requests.map(r => r.cols), [40, 80, 40]);
  assert.equal(requests[1].current(), false);
  page.aboutToDisappear();
  assert.equal(requests[2].current(), false);
  requests[1].resolve();
  requests[2].resolve();
  await tick();
  assert.equal(page.sentCols, 0);
});

test('closing the view or disconnecting during a read cannot start a terminal', async () => {
  const wait = Promise.withResolvers();
  const view = surfaces({ list: () => wait.promise });
  assert.deepEqual(view.deviceCalls, []);
  view.page.aboutToDisappear();
  wait.resolve([]);
  await tick();
  assert.deepEqual(view.created, []);
  const later = Promise.withResolvers();
  const options = { list: () => later.promise };
  const other = surfaces(options);
  options.online = false;
  later.resolve([]);
  await tick();
  assert.deepEqual(other.created, []);
});

test('terminal size selected in the tab menu follows the phone across computers', async () => {
  const first = surfaces({ list: () => [info('one')] });
  await tick();
  const menu = first.page.terminalTabMenu(first.page.terminals[0]);
  const item = menu.find(entry => entry.value === 'Font size');
  assert.ok(item, 'the terminal menu offers font size');
  item.action();
  assert.equal(first.page.fontSheetOpen, true);
  first.page.selectFontSize(16);
  first.page.aboutToDisappear();
  const next = surfaces({ kept: first.kept, list: () => [info('another')] });
  await tick();
  assert.equal(next.page.fontSize, 16);
});

test('host and project navigation preserve their scope and push a terminal route', () => {
  const source = readFileSync(new URL('../main/ets/pages/Index.ets', import.meta.url), 'utf8');
  const routes = [];
  const method = (name) => {
    const start = source.indexOf('  private ' + name + '(');
    const end = source.indexOf('\n  }', start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end + 4);
  };
  const code = stripTypeScriptTypes('class Nav {\n' + method('openHostManage') + '\n' + method('openProjectPanel') + '\n}');
  const Nav = new Function(code + '\nreturn Nav;')();
  const nav = new Nav();
  Object.assign(nav, { nextRouteId: () => routes.length, pushRoute: r => routes.push(r), store: { projectFor() {} } });
  nav.openHostManage('a', 'terminal');
  nav.openProjectPanel('b', '/repo', 'terminal');
  assert.deepEqual(routes, [{ id: 0, kind: 'terminal', hostId: 'a' },
    { id: 1, kind: 'terminal', hostId: 'b', projectPath: '/repo' }]);
});

test('input waiting behind a host upload checks the same terminal again at send time', async () => {
  let canSend;
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false, store: {
      terminalInput: async (_host, _id, _raw, current) => { canSend = current; },
    },
  });
  page.sendInput('queued');
  await page.inputChain;
  assert.equal(typeof canSend, 'function');
  assert.equal(canSend(), true);
  page.locked = true;
  assert.equal(canSend(), false);
  page.onLockChanged();
  page.locked = false;
  assert.equal(canSend(), false);
});

test('removing the last terminal does not auto-create a replacement on reconnect', async () => {
  const opts = { list: () => [info('running')] };
  const view = surfaces(opts);
  await tick();
  assert.deepEqual(view.created, []);
  view.event('terminal.removed', { id: 'running' });
  opts.list = () => [];
  assert.deepEqual(view.deviceCalls, []);
  view.reconnect();
  await tick();
  assert.deepEqual(view.created, []);
  assert.deepEqual(view.deviceCalls, []);
});

test('moving to devices starts the timer and returning to the session terminal verifies again', async () => {
  const view = surfaces({ session: 'h/s', list: () => [info('one')], auth: () => 'canceled' });
  await tick();
  textOn(view.page);
  view.page.selectedKind = 'picker';
  textOn(view.page);
  assert.ok(view.kept['terminal.leftAt'] > 0, 'a device picker is time away from the terminal');
  view.kept['terminal.leftAt'] -= 300000;
  view.page.selectedKind = 'terminal';
  textOn(view.page);
  await tick();
  assert.equal(view.page.locked, true);
  assert.equal(view.prompts.length, 1);
  assert.match(view.page.unlockError, /canceled/);
});

test('revoking terminal permission does not dismiss a session device', async () => {
  const view = surfaces({ session: 'h/s' });
  await tick();
  view.page.selectedKind = 'device';
  view.event('terminal', { allowed: false });
  assert.equal(view.page.selectedKind, 'device');
});

test('terminal status follows the selected id when ArkUI updates props separately', () => {
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const ended = { ...info('ended'), exitCode: 0 };
  const running = { ...info('running'), busy: true };
  const page = Object.assign(new TerminalPage.struct(), {
    initialInfo: ended, terminalId: ended.id, info: ended, attachNow() {},
  });
  const set = (field, value) => {
    page[field] = value;
    for (const [key, watch] of TerminalPage.struct.watches) if (key === field) page[watch]();
  };
  set('terminalId', running.id);
  assert.notEqual(page.info?.id, ended.id);
  set('initialInfo', running);
  assert.equal(page.isEnded(), false);
  set('initialInfo', ended);
  assert.equal(page.info.id, running.id);
  set('terminalId', ended.id);
  assert.equal(page.isEnded(), true);
});

test('switching terminal tabs keeps the menu and input in sync and ignores late restarts', async t => {
  const { TerminalPage } = load('pages/TerminalPage.ets', {
    ...kit, ...protocol, ...load('theme/TerminalDevicesStrings.ets'), terminalPageText,
    themeCodeFontFamily: () => 'mono', $ctrlActive: false, $ctrlLocked: false, $altActive: false,
  });
  const ended = { ...info('ended'), exitCode: 0 };
  const running = { ...info('running'), busy: true };
  const { page, store, toasts } = surfaces({
    session: 'h/s', list: () => [ended, running], parts: { TerminalPage },
  });
  t.after(() => page.aboutToDisappear());
  const restart = Promise.withResolvers();
  const attached = [], restarted = [];
  Object.assign(store, {
    hostPairingKey: () => 'demo',
    terminalAttach: async (_host, id) => { attached.push(id); return id; },
    terminalResize: async () => {},
    terminalRestart: (_host, id) => { restarted.push(id); return restart.promise; },
  });
  await tick();
  const check = (id, exited) => {
    const child = mountedComponent(page, TerminalPage);
    assert.equal(child.info.id, id);
    assert.equal(all(child, 'TextInput').length, exited ? 0 : 1);
    assert.equal(controls(child).some(c => c.label === 'Restart'), exited);
    assert.equal(controls(page).filter(c => c.label === 'Restart').length, exited ? 2 : 0);
    return child;
  };
  const select = id => controls(page).find(c => c.label.endsWith(id)).press();
  const first = check('ended', true);
  const menuRestart = page.terminalTabMenu(ended).find(item => item.value === 'Restart');
  const oldRestart = controls(first).find(c => c.label === 'Restart');
  oldRestart.press();
  select('running');
  check('running', false);
  first.onInfoChange({ ...running, exitCode: 1 });
  check('running', false);
  select('ended');
  check('ended', true);
  first.onInfoChange({ ...ended, exitCode: undefined });
  menuRestart.action();
  oldRestart.press();
  restart.resolve({ ...ended, exitCode: undefined });
  await tick();
  check('ended', true);
  assert.deepEqual(restarted, ['ended']);
  assert.deepEqual(attached, ['ended', 'running', 'ended']);
  select('running');
  check('running', false);
  page.replaceTerminals([ended, { ...running, exitCode: 1 }]);
  check('running', true);
  assert.deepEqual(attached, ['ended', 'running', 'ended', 'running']);
  assert.deepEqual(toasts, []);
});

test('an old attach reply cannot replace the active terminal replay', async () => {
  const late = Promise.withResolvers();
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 'old', store: {
      hostPairingKey: () => 'pair',
      terminalAttach: (_host, id) => id === 'old' ? late.promise : Promise.resolve('active'),
      terminalResize: async () => {},
    },
  });
  const pending = page.attachNow();
  page.emulator.feed('previous');
  page.terminalId = 'new';
  page.onTerminalChanged();
  assert.equal(page.emulator.plainLines()[0], '');
  await tick();
  late.resolve('stale');
  await pending;
  assert.equal(page.emulator.plainLines()[0], 'active');
});

test('a queued create checks the page, computer, project and lock again before its first send', async () => {
  const wait = Promise.withResolvers();
  const view = surfaces({ project: '/p', create: () => wait.promise });
  await tick();
  const current = view.guards[0];
  assert.equal(typeof current, 'function');
  assert.equal(current(), true);
  view.page.hostId = 'other';
  assert.equal(current(), false);
  view.page.hostId = 'h';
  view.page.projectPath = '/other';
  assert.equal(current(), false);
  view.page.projectPath = '/p';
  view.security.locked = true;
  assert.equal(current(), false);
  view.security.locked = false;
  view.page.locked = true;
  assert.equal(current(), false);
  view.page.locked = false;
  view.page.aboutToDisappear();
  assert.equal(current(), false);
  wait.resolve(null);
});

test('an uncertain create refreshes the list before offering a manual retry, even after reconnect', async () => {
  for (const reason of ['host_restarted', 'Request cancelled']) {
    const again = Promise.withResolvers();
    let count = 0;
    const view = surfaces({ list: () => ++count === 1 ? [] : again.promise,
      create: async () => { throw new Error(reason); } });
    await tick();
    assert.equal(view.listed.length, 2);
    assert.equal(view.page.listReady, false);
    await view.page.createNewTerminal();
    assert.equal(view.created.length, 1);
    again.resolve([]);
    await tick();
    view.reconnect();
    await tick();
    assert.equal(view.created.length, 1);
    assert.equal(view.page.listReady, true);
    assert.match(view.toasts.join(' '), /may have run|could not confirm/i);
    assert.ok(!view.toasts.includes(reason));
    assert.ok(textOn(view.page).includes('New terminal'));
  }
});

test('queued input and interrupt stay on their original computer and report uncertain results', async () => {
  for (const interrupt of [false, true]) {
    const pending = Promise.withResolvers();
    let current;
    const view = surfaces({ list: () => [info('t')] });
    await tick();
    const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
    const page = Object.assign(new TerminalPage.struct(), {
      hostId: 'h', terminalId: 't', locked: false, store: {
        terminalInput: (_h, _id, _text, guard) => { current = guard; return pending.promise; },
      },
      onWriteUnconfirmed: () => view.page.writeUnconfirmed(),
    });
    if (interrupt) page.sendInterrupt();
    else page.sendInput('queued');
    await tick();
    assert.equal(current(), true);
    page.hostId = 'other';
    assert.equal(current(), false, 'input must not move to a different computer');
    page.hostId = 'h';
    page.terminalId = 'other';
    assert.equal(current(), false);
    page.terminalId = 't';
    pending.reject(new Error('host_restarted'));
    await tick();
    assert.equal(view.listed.length, 2);
    assert.match(view.toasts.join(' '), /may have run|could not confirm/i);
    assert.deepEqual(view.created, []);
  }
});

async function filePanel(route, options = {}) {
  const view = surfaceParts(options);
  Object.assign(view.store, {
    hostWriteGuard: () => () => !options.expired,
    listProjectFiles: async () => ({ paths: ['src/a.ts', 'top.txt'], truncated: false }),
    gitChangesDetailed: async () => [],
    canReadProjectFiles: () => true, hostConnectionGeneration: () => 1, watchProjectFiles: () => () => {},
  });
  const { FilesPage } = load('components/FilesPage.ets', {
    emptySecuritySnapshot: () => ({ locked: false }), ...kit, ...view.prefs, ...load('theme/GitFilesStrings.ets'), fileDrafts, projectFilesText, terminalPageText, hostFilesCopy,
    SurfacesPage: view.SurfacesPage, scaledFont: n => n,
  });
  const parts = { ...load('theme/WorkbenchSwarmStrings.ets'), FilesPage };
  const sheet = load('components/SessionWorkbenchSheet.ets', parts);
  const { SessionWorkbenchPane } = load('components/SessionWorkbenchPane.ets', { ...parts, ...sheet });
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', { FilesPage });
  const props = { store: view.store, strings: { language: options.language ?? 'en' }, palette: {},
    sessionId: options.session ?? 'h/s' };
  const parent = route === 'panel'
    ? open(SessionPanelSheet, { ...props, panel: 'files', embedded: true, hostIdOverride: 'h', projectPathOverride: '/work' })
    : open(route === 'pane' ? SessionWorkbenchPane : sheet.SessionWorkbenchSheet,
      { ...props, initialTarget: { kind: 'files' }, hostId: 'h', projectPath: '/work' });
  const files = mountedComponent(parent, FilesPage);
  await tick();
  files.toggleFolder('src');
  const item = path => files.rowMenu(files.visibleRows().find(row => row.path === path))
    .find(entry => entry.value === (options.language === 'zh-CN' ? '在终端里打开' : 'Open in terminal'));
  const terminal = () => mountedComponent(files, view.SurfacesPage);
  return { ...view, files, item, terminal };
}

for (const [route, path, folder] of [['sheet', 'src/a.ts', 'src'], ['pane', 'src', 'src'], ['panel', 'top.txt', undefined]]) {
  test(route + ' opens the selected project folder in a new terminal, even with an existing tab', async () => {
    const view = await filePanel(route, { list: () => [info('old', '/work')], language: route === 'pane' ? 'zh-CN' : 'en' });
    view.item(path).action();
    const terminal = view.terminal();
    await tick();
    assert.deepEqual(view.created, [['h', '/work', 80, 24, 's']]);
    assert.deepEqual(view.folders, [folder]);
    assert.equal(terminal.selectedId, 'new');
    view.reconnect();
    await tick();
    assert.equal(view.created.length, 1);
    terminal.onClose();
    assert.equal(view.terminal(), undefined);
    view.files.aboutToDisappear();
  });
}

test('project menus recheck terminal permission, connection and session before opening', async () => {
  const options = { allowed: false };
  const view = await filePanel('pane', options);
  const menu = () => controls(view.files).filter(c => c.label === 'Open in terminal');
  assert.equal(menu().length, 0);
  options.allowed = true;
  const button = menu()[0];
  options.online = false;
  assert.equal(menu().length, 0);
  button.press();
  assert.equal(view.terminal(), undefined);
  options.online = true;
  options.allowed = false;
  button.press();
  assert.equal(view.terminal(), undefined);
  options.allowed = true;
  view.files.sessionId = 'h/other';
  button.press();
  assert.equal(view.terminal(), undefined);
  assert.deepEqual(view.created, []);
  view.files.aboutToDisappear();
});

test('a file terminal waits for unlock and never replays a stale folder request', async () => {
  for (const expired of [true, false]) {
    const options = { session: '', kept: { 'terminal.leftAt': Date.now() - 300000 }, auth: () => 'canceled' };
    const view = await filePanel('sheet', options);
    view.item('src').action();
    const terminal = view.terminal();
    await tick();
    assert.equal(terminal.locked, true);
    assert.deepEqual(view.created, []);
    options.expired = expired;
    options.auth = () => 'success';
    await terminal.unlockTerminal(false);
    await tick();
    assert.deepEqual(view.created, expired ? [] : [['h', '/work', 80, 24, undefined]]);
    options.expired = false;
    view.reconnect();
    await tick();
    assert.equal(view.created.length, expired ? 0 : 1);
    view.files.aboutToDisappear();
  }
});

test('file menu creation checks its active session and waits for a fresh list on a lost reply', async () => {
  const sent = Promise.withResolvers(), list = Promise.withResolvers();
  const options = { language: 'zh-CN', create: () => sent.promise };
  const view = await filePanel('panel', options);
  view.item('src').action();
  const terminal = view.terminal();
  await tick();
  const guard = view.guards[0];
  assert.ok(guard());
  view.files.sessionId = 'h/other';
  assert.equal(guard(), false);
  view.files.sessionId = 'h/s';
  options.list = () => list.promise;
  sent.reject(new Error('host_restarted'));
  await tick();
  assert.deepEqual(view.listed, [{ projectPath: '/work' }, { projectPath: '/work' }]);
  assert.match(view.toasts[0], /不确定有没有执行/);
  await terminal.createNewTerminal();
  assert.equal(view.created.length, 1);
  list.resolve([info('t', '/work')]);
  await tick();
  assert.equal(terminal.selectedId, 't');
  assert.equal(view.created.length, 1);
  view.files.aboutToDisappear();
  assert.equal(guard(), false);
});

test('a session also waits for its refreshed list after an uncertain terminal write', async () => {
  const wait = Promise.withResolvers();
  const options = { project: '/p', session: 'h/s', list: () => [info('one')] };
  const view = surfaces(options);
  await tick();
  options.list = () => wait.promise;
  view.page.writeUnconfirmed();
  await view.page.createNewTerminal();
  assert.equal(view.created.length, 0);
  wait.resolve([info('one')]);
  await tick();
  await view.page.createNewTerminal();
  assert.equal(view.created.length, 1);
});

test('AppStore passes both terminal guards down to the client and rechecks app and host state', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp(new Map(), protocol);
  const guards = [];
  store.hosts[0].terminalAllowed = true;
  store.clients.get('h1').call = async (request, _upload, current) => {
    guards.push([request.method, current]);
    return { result: null };
  };
  let visible = true;
  await store.terminalCreate('h1', '/p', 80, 24, undefined, () => visible);
  await store.terminalInput('h1', 't', 'x', () => visible);
  assert.deepEqual(guards.map(([method]) => method), ['terminals.create', 'terminals.input']);
  for (const [, current] of guards) {
    assert.equal(typeof current, 'function');
    assert.equal(current(), true);
    visible = false;
    assert.equal(current(), false);
    visible = true;
    store.desktopLocked = true;
    assert.equal(current(), false);
    store.desktopLocked = false;
    store.hosts[0].terminalAllowed = false;
    assert.equal(current(), false);
    store.hosts[0].terminalAllowed = true;
  }
});

test('a failed refresh after an unconfirmed write offers list retry instead of a second write', async () => {
  for (const session of ['', 'h/s']) {
    const options = { session, project: '/p', list: () => [info('one')] };
    const view = surfaces(options);
    await tick();
    options.list = () => { throw new Error('host_restarted'); };
    view.page.writeUnconfirmed();
    await tick();
    assert.ok(textOn(view.page).includes('Retry'), 'the list can be retried');
    assert.ok(!textOn(view.page).includes('host_restarted'));
    await view.page.createNewTerminal();
    assert.equal(view.created.length, 0);
    options.list = () => [];
    await view.page.reloadAll(false);
    assert.equal(view.created.length, 0);
    await view.page.createNewTerminal();
    assert.equal(view.created.length, 1);
  }
});

test('reopening during a manual create waits before listing and never auto-creates a second shell', async () => {
  const pending = Promise.withResolvers();
  const running = [info('old')];
  const first = surfaces({ project: '/p', list: () => running.slice(), create: () => pending.promise });
  await tick();
  running.pop();
  first.event('terminal.removed', { id: 'old' });
  const creating = first.page.createNewTerminal();
  first.page.aboutToDisappear();
  const next = open({ struct: first.page.constructor }, {
    store: first.page.store, hostId: 'h', projectPath: '/p', terminalOnly: true, language: 'en', palette: {},
  });
  await tick();
  assert.equal(first.listed.length, 1, 'do not list while the manual create is pending');
  assert.equal(first.created.length, 1);
  running.push(info('manual'));
  pending.resolve(running[0]);
  await creating;
  await tick();
  assert.equal(first.listed.length, 2);
  assert.equal(first.created.length, 1);
  assert.equal(next.selectedId, 'manual');
});

test('a lost manual create reply leaves the returning page to decide after reading the list', async () => {
  const pending = Promise.withResolvers();
  const options = { list: () => [info('old')], create: () => pending.promise };
  const view = surfaces(options);
  await tick();
  const creating = view.page.createNewTerminal();
  view.page.aboutToDisappear();
  options.list = () => [];
  const next = open({ struct: view.page.constructor }, {
    store: view.page.store, hostId: 'h', terminalOnly: true, language: 'en', palette: {},
  });
  await tick();
  pending.reject(new Error('host_restarted'));
  await creating;
  await tick();
  assert.equal(view.created.length, 1);
  assert.equal(next.listReady, true);
  assert.match(view.toasts.join(' '), /could not confirm/i);
  assert.ok(textOn(next).includes('New terminal'));
});

test('returning to the same shell restores only the unsent ordinary draft, never sends it', async () => {
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const sent = [];
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false, info: info('t'), inputDraft: 'unfinished ',
    store: { terminalInput: async (...args) => sent.push(args) },
  });
  page.sendInput('already queued');
  page.locked = true;
  page.onLockChanged();
  assert.equal(page.inputDraft, '');
  page.submitDraft(true);
  page.locked = false;
  page.onLockChanged();
  await page.inputChain;
  assert.equal(page.inputDraft, 'unfinished ');
  assert.deepEqual(sent, []);
  page.submitDraft(true);
  await page.inputChain;
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2], 'unfinished \r');
});

test('password drafts and drafts from other terminals or computers are discarded', () => {
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  for (const change of ['password', 'prompt-ended', 'password-on-return', 'host', 'terminal', 'closed']) {
    const page = Object.assign(new TerminalPage.struct(), {
      hostId: 'h', terminalId: 't', locked: false, info: info('t'), inputDraft: 'sample',
    });
    if (change === 'password' || change === 'prompt-ended') page.info.waiting = 'password';
    if (change === 'prompt-ended') page.handleHostEvent({ type: 'terminal.info', raw: { info: info('t') } });
    page.locked = true;
    page.onLockChanged();
    assert.equal(page.inputDraft, '');
    page.info.waiting = change === 'password-on-return' ? 'password' : undefined;
    if (change === 'host') page.hostId = 'other';
    if (change === 'terminal') page.terminalId = 'other';
    if (change === 'closed') page.aboutToDisappear();
    page.locked = false;
    page.onLockChanged();
    assert.equal(page.inputDraft, '', change);
  }
});

test('leaving while the unconfirmed create is being checked cannot start another shell on return', async () => {
  const reading = Promise.withResolvers();
  let reads = 0;
  const first = surfaces({
    list: () => ++reads === 2 ? reading.promise : [],
    create: async () => { throw new Error('host_restarted'); },
  });
  await tick();
  assert.equal(reads, 2);
  first.page.aboutToDisappear();
  const next = open({ struct: first.page.constructor }, {
    store: first.page.store, hostId: 'h', terminalOnly: true, language: 'en', palette: {},
  });
  await tick();
  reading.resolve([]);
  await tick();
  assert.equal(first.created.length, 1, 'a lost reply still needs a decision after changing pages');
  assert.equal(next.listReady, true);
  assert.ok(textOn(next).includes('New terminal'));
});

test('a reused workbench reloads only the final host, session and project, discarding old results', async () => {
  const old = Promise.withResolvers();
  const view = surfaces({ project: '/p', session: 'h/s', list: () => old.promise });
  const page = view.page;
  const sent = [];
  page.store.listTerminalsFull = async (h, p) => {
    sent.push([h, page.sessionId, p]);
    return [info('new', p)];
  };
  textOn(page);
  for (const [key, value] of [['hostId', 'b'], ['sessionId', 'b/t'], ['projectPath', '/next']]) {
    page[key] = value;
    textOn(page);
  }
  await tick();
  old.resolve([info('old')]);
  await tick();
  assert.deepEqual(sent, [['b', 'b/t', '/next']]);
  assert.equal(page.selectedId, 'new');
  page.sessionId = 'b/third';
  textOn(page);
  await tick();
  assert.deepEqual(sent.at(1), ['b', 'b/third', '/next']);
});

test('fresh devices survive terminal revocation and a device push cannot discard a terminal list', async () => {
  const wait = Promise.withResolvers();
  const view = surfaces({ project: '/p', session: 'h/s', list: () => wait.promise });
  const device = { id: 'phone', kind: 'simulator', platform: 'ios', state: 'booted', sessionId: 's', name: 'Phone' };
  view.event('devices.changed', { devices: [device] });
  wait.resolve([info('live')]);
  await tick();
  assert.equal(view.page.devices[0]?.id, 'phone');
  assert.equal(view.page.selectedId, 'live');
  const next = Promise.withResolvers();
  view.page.store.listMobileDevicesFull = () => next.promise;
  const updating = view.page.reloadAll(false);
  view.event('terminal', { allowed: false });
  next.resolve([{ ...device, id: 'new-device' }]);
  await updating;
  assert.equal(view.page.devices[0]?.id, 'new-device');
  assert.deepEqual(view.page.terminals, []);
});

test('a late rename cannot overwrite the same terminal id after switching projects', async () => {
  const view = surfaces({ session: 'h/s', project: '/p', list: () => [info('shared')] });
  await tick();
  const page = view.page;
  const reply = Promise.withResolvers();
  page.store.terminalRename = () => reply.promise;
  page.renamingTerminalId = 'shared';
  page.renameDraft = 'old name';
  const pending = page.submitRenameTerminal();
  page.store.listTerminalsFull = async () => [info('shared', '/next')];
  page.projectPath = '/next';
  page.onHostChanged();
  await tick();
  reply.resolve(info('shared', '/p'));
  await pending;
  assert.equal(page.selectedTerminal()?.projectPath, '/next');
});

test('lost or unreadable terminal replies are uncertain, explicit refusals and unsent requests are not', async () => {
  const { HostCallError } = await import('../main/ets/state/HostSessions.ts');
  for (const code of ['transport', 'invalid_message']) {
    const failure = Object.assign(new Error(code), { code });
    assert.equal(protocol.terminalWriteUnconfirmed(failure), true, code);
    assert.equal(protocol.terminalWriteUnconfirmed(new HostCallError(code, 'rejected')), false);
  }
  assert.equal(protocol.terminalWriteUnconfirmed(new Error('offline')), false);
});

test('a cancellation behind an upload is unsent until the terminal first-send guard passes', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp(new Map(), protocol);
  store.hosts[0].terminalAllowed = true;
  for (const status of ['queued', 'blocked', 'sent']) {
    store.clients.get('h1').call = async (_request, _upload, canSend) => {
      if (status !== 'queued') assert.equal(canSend(), status === 'sent');
      throw new Error('Request cancelled');
    };
    const active = () => status === 'sent';
    for (const write of [
      () => store.terminalInput('h1', 't', 'x', active),
      () => store.terminalCreate('h1', '/p', 80, 24, undefined, active),
    ]) {
      await assert.rejects(write(), error => {
        assert.equal(protocol.terminalWriteUnconfirmed(error), status === 'sent', status);
        assert.equal(error.message, status === 'sent' ? 'Request cancelled' : 'offline');
        return true;
      });
    }
  }
});

test('a terminal write rejected before sending is described as unsent without a recovery read', async () => {
  const view = surfaces({ create: async () => { throw new Error('offline'); } });
  await tick();
  assert.match(view.toasts[0], /not sent/i);
  assert.equal(view.listed.length, 1);
  assert.equal(view.created.length, 1);
});

test('terminal mode changes and interrupts invalidate pending bytes at both write boundaries', async () => {
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  for (const change of ['enter', 'leave', 'interrupt', 'round-trip']) {
    const sent = [];
    const first = Promise.withResolvers();
    const page = Object.assign(new TerminalPage.struct(), {
      hostId: 'h', terminalId: 't', locked: false, info: info('t'),
      store: { terminalInput: async (_h, _t, data, current) => {
        if (data === 'key') await first.promise;
        if (current()) sent.push(data);
      } },
    });
    const mode = password => page.handleHostEvent({ type: 'terminal.info',
      raw: { info: { ...info('t'), waiting: password ? 'password' : undefined } } });
    if (change === 'leave') mode(true);
    page.sendInput('key');
    await tick();
    page.inputDraft = 'sample';
    page.submitDraft(true);
    if (change === 'interrupt') page.sendInterrupt();
    else mode(change !== 'leave');
    if (change === 'round-trip') mode(false);
    first.resolve();
    await page.inputChain;
    assert.deepEqual(sent, change === 'interrupt' ? ['\x03'] : [], change);
    assert.equal(page.inputDraft, '');
    assert.equal(page.pausedDraft, undefined);
  }
});

test('project terminals identify their directory only while unlocked', async () => {
  const file = '/Projects/One';
  const { page } = surfaces({ project: file, list: async () => [info('t', file)] });
  await tick();
  assert.ok(textOn(page).includes(file));
  page.locked = true;
  assert.ok(!textOn(page).includes(file));
  page.aboutToDisappear();
});

test('terminal input and menu actions do not follow a switch to another server', async () => {
  const sent = [];
  const { TerminalPage } = load('pages/TerminalPage.ets', { ...kit, ...protocol });
  const page = Object.assign(new TerminalPage.struct(), {
    hostId: 'h', terminalId: 't', locked: false,
    openedScope: 'original server',
    store: { hostViewScope: 'original server', terminalInput: () => sent.push('input'), terminalKill: async () => sent.push('kill') },
  });
  page.sendInput('queued');
  page.store.hostViewScope = 'another server';
  await page.handleKill();
  await page.inputChain;
  assert.deepEqual(sent, []);
  assert.deepEqual(page.terminalMenu(), []);
});
