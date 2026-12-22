// Holds the requests this client sends to the host's own method tables: each method must exist, and each
// request must carry the params the host requires and none it does not know.
//
// Read from source text, so these are not covered: the types of the values, fields nested inside a param,
// methods whose name is built at runtime (`sessions.${method}`), params the reader cannot follow to an
// object literal, and the params of the methods the remote host answers itself (files, frames, media).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as kit from '../main/ets/index.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { mediaBytesToDataUrl } from '../../../entry/src/main/ets/state/MediaProtocol.ts';
import * as liveRequests from '../../../entry/src/main/ets/state/MobileDeviceProtocol.ts';
import * as syncRequests from '../../../entry/src/main/ets/state/RemoteFilesSyncProtocol.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { controls, load, open } from './ets-page.mjs';
import { mismatch, readClientRequests, readHostContract } from './host-contract.mjs';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));

function sources(folder, extension) {
  return readdirSync(root + folder, { recursive: true })
    .filter((file) => extension.test(file) && !file.endsWith('.test.ts'))
    .map((file) => ({ file, source: readFileSync(`${root}${folder}/${file}`, 'utf8') }));
}

// The order the remote host looks a method up in, so an earlier table wins.
const TABLES = ['HostAdminContract', 'TerminalContract', 'DeviceContract', 'RemoteDesktopRemoteContract', 'HostContract'];
const shared = sources('src/shared', /\.ts$/).map(({ source }) => source);
const contract = readHostContract(shared, TABLES);

// What the remote host answers without a table.
const remoteHost = readFileSync(`${root}src/remote-host/server.ts`, 'utf8');
const answeredThere = new Set([
  ...[...remoteHost.matchAll(/if \(method === '(\w+\.\w+)'\) return/g)].map((found) => found[1]),
  'notifications.get',
  'notifications.set',
]);

const requests = ['apps/harmonyos/entry/src/main/ets', 'apps/harmonyos/yuyu_kit/src/main/ets']
  .flatMap((folder) => readClientRequests(sources(folder, /\.e?ts$/)));

// Requests that differ from the table on purpose.
const ALLOWED = new Map([
  // The remote host reads `patchResync` before it passes the request on.
  ['sessions.show', 'sends unknown patchResync'],
  // The host fills in its default for clients older than the setting.
  ['routines.create', 'never sends required keptRunSessions'],
  // All three callers pass `leaseId` or `all`; the builder's optional arguments cannot show it.
  ['ssh.revokeLease', 'may omit required leaseId'],
]);

// Known to fail, by the issue that tracks them. Remove a method here once its requests are right.
const KNOWN_GAPS = new Map(Object.entries({
  670: [
    'settings.setAgentEnabled', 'settings.setAgentMode', 'settings.setAgentModel', 'settings.setAgentBinary',
    'settings.addAgent', 'settings.removeAgent', 'agents.claudeSettings', 'agents.setClaudeSetting',
    'agents.autoCompact', 'agents.setAutoCompact',
  ],
  671: [
    'remote.renameHost', 'remote.checkOwnRelay', 'remote.useOwnRelay', 'remote.closePairing',
    'remote.answerPairing', 'remote.activity',
  ],
  673: ['providers.applyModelSync', 'providers.import'],
  675: ['computer.stop', 'computer.handBack'],
}).flatMap(([issue, methods]) => methods.map((method) => [method, `#${issue}`])));

// Requests the host does not take yet. The pages offer them only to a host that announces their feature.
const BEHIND_FEATURE = {
  [kit.BROWSER_CONTROL_FEATURE]: [
    'browser.takeOver', 'browser.navigate', 'browser.newTab', 'browser.closeTab', 'browser.reload',
    'browser.goBack', 'browser.goForward', 'browser.resize', 'browser.screenshot', 'browser.revokeAccess',
    'browser.handedBack',
  ],
  [kit.SYNC_APPROVALS_FEATURE]: ['sync.resolveGateItems', 'sync.approveKeyHandoff', 'sync.rejectKeyHandoff'],
};
// In the host's table for the computer that shows the browser. The host refuses it from a phone.
const NOT_FROM_PHONES = 'browser.handedBack';
const features = Object.keys(BEHIND_FEATURE);
const announced = features.filter((feature) => [remoteHost, ...shared].some((source) => source.includes(`'${feature}'`)));
const waiting = new Set(features.filter((feature) => !announced.includes(feature)).flatMap((feature) => BEHIND_FEATURE[feature]));

const problems = requests.flatMap(({ file, line, method, shapes }) => {
  const at = `${file}:${line} ${method}`;
  if (answeredThere.has(method)) return [];
  if (!contract.has(method)) return [{ method, text: `${at}: the host has no such method` }];
  const accepted = contract.get(method);
  return (accepted && shapes ? shapes : [])
    .map((shape) => mismatch(shape, accepted))
    .filter((reason) => reason !== undefined && reason !== ALLOWED.get(method))
    .map((reason) => ({ method, text: `${at}: ${reason}` }));
});

test('every request names a host method and the params it takes', () => {
  assert.deepEqual(problems.filter(({ method }) => !KNOWN_GAPS.has(method) && !waiting.has(method))
    .map(({ text }) => text), []);
});

test('the known gaps are still gaps', () => {
  const failing = new Set(problems.map(({ method }) => method));
  assert.deepEqual([...KNOWN_GAPS.keys()].filter((method) => !failing.has(method)), []);
});

test('the host announces a feature once it takes all of its requests', () => {
  for (const feature of features) {
    const missing = BEHIND_FEATURE[feature].filter((method) => !contract.has(method));
    assert.equal(announced.includes(feature), missing.length === 0, `${feature} is missing ${missing.join(', ')}`);
  }
});

/** Presses everything on a page, two controls in a row, each time from its opening. Tells what the host is asked. */
async function pressAll(page, theirs, answers) {
  const asked = new Set();
  const refused = {};
  const paths = [[]];
  for (const path of paths) {
    const pressed = [];
    const requestHost = async (_, method) => {
      asked.add(method);
      if ((contract.has(method) && method !== NOT_FROM_PHONES)
        || theirs.some((feature) => BEHIND_FEATURE[feature].includes(method))) return answers[method] ?? null;
      refused[method] ??= pressed.join(', then ') || 'opened';
      throw new HostCallError('unknown_method', `Unknown method: ${method}`);
    };
    const store = {
      hosts: [], hostById: () => undefined, isHostConnected: () => true, hostWelcomeFeatures: () => theirs,
      findSession: () => undefined, browserTabsForSession: () => [], onHostEvent: () => () => {},
      requestHost, sessionAction: async () => {}, setDraft() {}, showToast() {},
    };
    const shown = open(page, { store, hostId: 'mac', sessionId: 'mac/s', palette: {} });
    await new Promise(setImmediate);
    for (const index of path) {
      const { label, press } = controls(shown)[index];
      pressed.push(label);
      press();
      await new Promise(setImmediate);
    }
    if (path.length < 2) controls(shown).forEach((_, index) => paths.push([...path, index]));
    shown.aboutToDisappear?.();
  }
  return { asked, refused };
}

test('a page offers a control only to a host that takes its request', async () => {
  const pasteboard = { createData() {}, getSystemPasteboard: () => ({ setData: async () => {} }) };
  const parts = {
    ...kit, ...liveRequests, ...syncRequests, HostCallError, mediaBytesToDataUrl, yuyuUiCopy, pasteboard,
    ...load('theme/ProvidersThemesStrings.ets'), ...load('theme/TerminalDevicesStrings.ets'),
    askLinkConfirmation() {}, scaledFont: (size) => size,
  };
  const { BrowserLivePage } = load('pages/BrowserLivePage.ets', { ...parts, ...load('components/LiveSurfaceParts.ets', parts) });
  const { CloudSyncPage } = load('pages/CloudSyncPage.ets', parts);

  const tab = { id: 't', url: 'https://example.com', title: 'Example', active: true, by: 'agent', allowed: true };
  const driven = { ...tab, canGoBack: true, canGoForward: true };
  const asks = { title: 'Sign in', entryId: 'e' };
  const synced = { enabled: true, keyInitialized: true, keyFingerprint: 'ab12' };
  const handoff = { requestId: 'r', peerDeviceName: 'Studio', sasCode: '482 917', status: 'pending' };
  const states = [
    ...[
      [], [tab], [driven], [{ ...driven, control: 'agent' }], [{ ...driven, control: 'asks', asks }],
      [{ ...driven, control: 'you' }], [{ ...tab, released: true }],
    ].map((tabs) => [BrowserLivePage, { 'browser.tabs': { tabs } }]),
    ...[
      { ...synced, handoff }, { ...synced, pendingApprovals: [{ id: 'a', itemId: 'x', summary: 'x' }] },
      { enabled: false, keyInitialized: false },
    ].map((status) => [CloudSyncPage, { 'sync.status': status, 'sync.now': status }]),
  ];

  const today = await Promise.all(states.map(([page, answers]) => pressAll(page, announced, answers)));
  assert.deepEqual(Object.assign({}, ...today.map(({ refused }) => refused)), {});
  assert.ok(today.some(({ asked }) => asked.has('control.answerAsk')));

  const later = await Promise.all(states.map(([page, answers]) => pressAll(page, features, answers)));
  const asked = new Set(later.flatMap((state) => [...state.asked]));
  assert.deepEqual(Object.values(BEHIND_FEATURE).flat().filter((method) => !asked.has(method)), []);
});

test('the reader still sees the tables and nearly every request', () => {
  for (const method of ['routines.runs', 'settings.get', 'terminals.list', 'devices.open', 'remoteDesktop.status']) {
    assert.ok(contract.get(method), method);
  }
  assert.ok(answeredThere.has('media.read'));
  const readable = requests.filter(({ shapes }) => shapes !== null).length;
  assert.ok(requests.length > 600, `${requests.length} requests found`);
  assert.ok(readable / requests.length > 0.95, `${readable} of ${requests.length} requests readable`);
});

test('the reader follows builders, variables and choices, and names what is wrong', () => {
  const host = readHostContract([`
export interface Page { routineId: string; before?: number }
export type Target = { id: string } | { path: string; line?: number }
export interface Table {
  // a comment with a brace {
  'routines.runs': { params: Page; result: void }
  'files.open': { params: Target & { quiet?: boolean }; result: void }
  'files.list': { params: void; result: void }
}`], ['Table']);
  const check = (code) => readClientRequests([{ file: 'a.ts', source: code }]).map(({ method, shapes }) =>
    shapes && shapes.map((shape) => mismatch(shape, host.get(method))));

  const builder = (key) => `
export function build(id: string, before?: number): Object {
  const out: WireObj = { ${key}: id };
  if (before !== undefined) {
    out.before = before;
  }
  return out;
}
  const raw = await this.requestHost(hostId, 'routines.runs', build(id));`;
  assert.deepEqual(check(builder('routineId')), [[undefined]]);
  assert.deepEqual(check(builder('id')), [['sends unknown id, never sends required routineId']]);
  assert.deepEqual(check(`
  open(path: string): Request {
    const params: WireObject = { path };
    if (quiet) {
      params.quiet = true;
    }
    return this.request('files.open', params as Object);
  }`), [[undefined]]);
  assert.deepEqual(check(`rpc('files.open', byId ? { id } : { line: 1 })`),
    [[undefined, 'never sends required path']]);
  assert.deepEqual(check(`rpc('files.open', { ...(id ? { id } : {}) })`), [['may omit required id']]);
  assert.deepEqual(check(`rpc('files.list', null); rpc('files.list', handedIn(1));`), [[undefined], null]);
});

test("an agent provider's key goes to that provider, not to the agent", () => {
  const request = new LiveSessions().setAgentProviderKey('opencode', 'openrouter', 'k');
  assert.equal(request.method, 'agents.providerAction');
  assert.deepEqual(request.params, { agentId: 'opencode', providerId: 'openrouter', action: 'set-key', key: 'k' });
});
