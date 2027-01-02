import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as sessions from '../main/ets/state/HostSessions.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { formatRpcFailure } from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { openApp } from './app-store.mjs';

const strings = load('theme/MarketplaceStrings.ets');
const { HostCallError, HostSessions, isUnsentHostRequest } = sessions;

const old = {
  id: 'example.org/test', name: 'kept', title: 'Original', version: '1', source: 'registry',
  spec: { type: 'http', url: 'https://example.org/old' }, on: false, agents: ['agent'],
  toolsOff: ['edit'], terminal: true, importedWith: { path: 'custom' },
};

function install(previous = [old]) {
  const deps = { ...kit, ...mcp, ...market, ...copy, ...sessions };
  const { store, disk } = openApp(new Map(), {
    ...deps, writeAppearancePref() {}, writeStoredStringListPref() {}, LiveHost: { async forgetHost() {} },
    relayRegions: { officialPinOf: () => null, setHostRoutePreference() {}, accountChanged() {} },
  });
  const state = { A: [], B: structuredClone(previous), writes: [], cancelled: [], done: [] };
  state.revision = '1'.repeat(64);
  state.disk = disk;
  state.messages = [];
  store.showToast = text => state.messages.push(text);
  store.hosts = ['A', 'B'].map(id => ({ id, name: 'Computer ' + id, connection: 'direct' }));
  for (const host of store.hosts) store.clients.set(host.id, { cancelCalls() {}, close() {} });
  store.onHostEvent = fn => { state.event = fn; return () => {}; };
  store.cancelConnectMcp = async (...args) => state.cancelled.push(args);
  store.requestHost = async (host, method, params) => {
    if (state.offline) throw new Error('offline');
    if (method === 'market.connect') return { loginId: 'login', kind: 'device' };
    if (method === 'settings.update') {
      const patch = structuredClone(params.patch.marketplace);
      if (state.legacy && patch.mcpEdit) throw new HostCallError('invalid_params', 'marketplace.mcpEdit');
      if (patch.mcpExpectedRevision !== undefined &&
        (patch.mcpExpectedRevision !== state.revision || !state[host].some(row => row.id === patch.mcpEdit.put[0].id))) {
        throw new HostCallError('invalid_params', 'Server changed or removed');
      }
      state.writes.push(host);
      state.revision = String(state.writes.length + 1).repeat(64);
      if (patch.mcp) state[host] = patch.mcp;
      for (const server of patch.mcpEdit?.put ?? []) {
        state[host] = state[host].filter(s => s.id !== server.id).concat(server);
      }
      for (const id of patch.mcpEdit?.remove ?? []) state[host] = state[host].filter(s => s.id !== id);
    }
    const result = { marketplace: { mcp: structuredClone(state[host]) } };
    if (!state.legacy && !state.noRevision) result.mcpServerRevisions = { [old.id]: state.revision };
    return result;
  };
  const { MarketplaceInstallSheet } = load('components/MarketplaceInstallSheet.ets', {
    ...deps, ...strings, scaledFont: n => n, DARK_PALETTE: { app: 'dark' },
    marketplaceStrings: language => ({
      ...strings.marketplaceStrings(language), actionCancel: 'Cancel', installSheetReopenedToast: 'Reopened',
    }),
    setInterval: () => 1, clearInterval() {},
  });
  const page = Object.assign(new MarketplaceInstallSheet.struct(), {
    store, initialHostId: 'A', item: { id: old.id, source: 'registry', version: '2', name: 'New',
      description: '', specRaw: { type: 'http', url: 'https://example.org/new' }, oauthFlow: 'device' },
    getUIContext: () => ({ showAlertDialog: options => { state.dialog = options; } }),
    onInstalled: id => state.done.push(id),
    onClose: () => { state.closed = true; page.aboutToDisappear(); },
    bindDismiss: handler => { state.dismiss = handler; },
  });
  page.aboutToAppear();
  page.switchTargetHost('B');
  state.page = page;
  return state;
}

test('changing computers requires consent for the exact existing server before writing', async () => {
  const s = install();
  const pending = s.page.submitInstall();
  await settle();
  assert.deepEqual(s.writes, []);
  assert.match(s.dialog.message, /Computer B/);
  assert.match(s.dialog.message, /Original/);
  s.B[0].on = true;
  s.dialog.secondaryButton.action();
  await pending;
  await settle();
  assert.deepEqual(s.writes, []);
  assert.equal(s.B[0].on, true);
});

test('the installed sheet checks required keys on its own computer before offering a trial', async () => {
  const s = install([]);
  s.page.item.oauthFlow = null;
  s.page.item.specRaw.headers = [{ name: 'KEY', input: true, required: true, secret: true }];
  s.page.inputValues = { KEY: 'sample' };
  let names = { [old.id]: ['KEY'] };
  s.page.store.fetchMcpKeys = async id => {
    assert.equal(id, 'B');
    if (!names) throw new Error('offline');
    return names;
  };
  await s.page.submitInstall();
  await settle();
  assert.equal(s.page.stage, 'ready', s.page.errorText);
  assert.equal(s.page.readyKeyNote, '');
  names = {};
  s.event('A', { type: 'market.keysChanged', raw: {} });
  await settle();
  assert.equal(s.page.readyKeyNote, '');
  s.event('B', { type: 'market.keysChanged', raw: {} });
  await settle();
  assert.equal(s.page.readyKeyNote, s.page.ms().installedStatusNeedsSetup);
  names = null;
  s.event('B', { type: 'market.keysChanged', raw: {} });
  await settle();
  assert.equal(s.page.readyKeyNote, 'Not checked yet');
});

test('new servers save inputs before sign-in and replacements wait for success', async () => {
  for (const replacing of [false, true]) {
    const s = install(replacing ? [old] : []);
    s.page.item.oauthFlow = 'browser';
    s.page.inputValues = { workspace: 'sample' };
    const calls = [];
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (host, method, params) => {
      if (method !== 'settings.get') calls.push(method);
      if (method === 'market.connect') return { loginId: 'login', kind: 'browser' };
      return request(host, method, params);
    };
    const pending = s.page.submitInstall();
    await settle();
    if (replacing) s.dialog.secondaryButton.action();
    await pending;
    assert.equal(s.page.stage, 'waiting', s.page.errorText);
    const beforeLogin = replacing ? ['settings.update', 'market.connect']
      : ['settings.update', 'marketplace.setKeys', 'market.connect'];
    assert.deepEqual(calls, beforeLogin);
    s.event('B', { type: 'market.connectionChanged', raw: {
      serverId: old.id, loginId: 'login', connection: { state: 'connected' },
    } });
    await settle();
    assert.deepEqual(calls, replacing ? [...beforeLogin, 'marketplace.setKeys'] : beforeLogin);
    assert.deepEqual(s.done, ['B']);
  }
});

test('new MCP inputs use the rechecked target version only when the host supplies it', async () => {
  for (const version of ['a'.repeat(64), undefined]) {
    const { page } = install([]);
    page.item.oauthFlow = null;
    page.inputValues = { workspace: 'sample' };
    const saved = [];
    const request = page.store.requestHost;
    page.store.requestHost = async (host, method, params) => {
      const reply = await request(host, method, params);
      if (method === 'settings.get' && version) reply.mcpKeyTargetVersions = { [old.id]: version };
      if (method === 'marketplace.setKeys') saved.push(params);
      return reply;
    };
    await page.submitInstall();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].patch.serverId, old.id);
    assert.equal('expectedTargetVersion' in saved[0], version !== undefined);
    assert.equal(saved[0].expectedTargetVersion, version);
  }
});

test('cancel, closing the sheet and failed sign-in restore the original raw entry on its computer', async () => {
  for (const exit of ['cancel', 'close', 'error', 'connect']) {
    const s = install();
    if (exit === 'connect') s.page.store.marketConnect = async () => { throw new Error('offline'); };
    const pending = s.page.submitInstall();
    await settle();
    s.dialog?.secondaryButton.action();
    await pending;
    await settle();
    if (exit !== 'connect') assert.equal(s.page.stage, 'device', s.page.errorText);
    if (exit === 'close') s.page.aboutToDisappear();
    else if (exit === 'error') {
      s.event('B', { type: 'market.connectionChanged', raw: {
        serverId: old.id, loginId: 'login', connection: { state: 'error' }, error: 'failed',
      } });
    } else if (exit !== 'connect') await s.page.cancelAndRollback();
    await settle();
    assert.deepEqual(s.B, [old], exit);
    assert.deepEqual(s.writes, ['B', 'B']);
    assert.deepEqual(s.done, []);
  }
});

async function replaceForSignIn({ legacy = false, different = false } = {}) {
  const spec = {
    type: 'http', transport: 'streamable-http', url: old.spec.url,
    headers: [{ name: 'Workspace', input: true, required: false, secret: false }],
    oauth: { flow: 'device' },
  };
  const original = {
    id: old.id, name: old.name, title: 'New', version: '2', source: 'registry',
    spec, on: false, agents: ['codex'],
  };
  const s = install([original]);
  s.noRevision = legacy;
  // The host compares the entire spec, independent of object key order.
  s.page.item.specRaw = { oauth: spec.oauth, ...spec, transport: different ? 'sse' : spec.transport };
  const request = s.page.store.requestHost;
  const writes = [];
  let held = false;
  let reads = 0;
  s.page.store.requestHost = async (...args) => {
    if (args[1] === 'settings.get') reads++;
    if (args[1] === 'settings.update') {
      const patch = args[2].patch.marketplace;
      const next = patch.mcpEdit?.put?.[0];
      if (!s.writes.length) {
        held = next?.spec.type === 'http' && !!next.spec.oauth &&
          !isDeepStrictEqual(s.B[0].spec, next.spec);
      } else {
        writes.push({ patch, replay: args[5], reads });
        if (patch.mcpExpectedRevision !== undefined && !held) {
          throw new HostCallError('invalid_params', 'No pending replacement');
        }
      }
    }
    return request(...args);
  };
  await replace(s);
  assert.equal(s.page.stage, 'device', s.page.errorText);
  assert.deepEqual(s.B, [{ ...original, spec: s.page.item.specRaw, on: true, agents: 'all' }]);
  assert.equal(held, different);
  reads = 0;
  return { s, original, writes };
}

test('cancel restores disabled state and agent scope without a held replacement', async () => {
  for (const legacy of [false, true]) {
    const { s, original, writes } = await replaceForSignIn({ legacy });
    await s.page.cancelAndRollback();
    assert.deepEqual(s.B, [original]);
    assert.deepEqual(writes, [{ patch: { mcpEdit: { put: [original] } }, replay: 'noReplay', reads: 1 }]);
    assert.deepEqual(s.messages, []);
  }
});

test('cancel leaves an edited or removed server alone even with the same sign-in spec', async () => {
  for (const edit of ['scope', 'delete', 'revision']) {
    const { s, writes } = await replaceForSignIn();
    if (edit === 'scope') s.B[0].agents = ['claude'];
    if (edit === 'delete') s.B = [];
    if (edit === 'revision') s.revision = '3'.repeat(64);
    const current = structuredClone(s.B);
    await s.page.cancelAndRollback();
    assert.deepEqual(writes, [], edit);
    assert.deepEqual(s.B, current);
    assert.match(s.messages.at(-1), /computer/i);
  }
});

test('a transport change at the same URL still requires the installation revision', async () => {
  const { s, original, writes } = await replaceForSignIn({ different: true });
  const revision = s.revision;
  await s.page.cancelAndRollback();
  assert.deepEqual(s.B, [original]);
  assert.deepEqual(writes, [{
    patch: { mcpEdit: { put: [original] }, mcpExpectedRevision: revision }, replay: 'noReplay', reads: 1,
  }]);
});

test('cancel checks the installation revision even if the computer changes after the last read', async () => {
  for (const edit of ['disable', 'delete', 'unsupported']) {
    const s = install();
    await replace(s);
    const rev = s.revision;
    const calls = [];
    const { store } = s.page;
    const request = store.requestHost;
    store.requestHost = async (...args) => {
      if (args[1] === 'settings.update') {
        calls.push([args[2].patch.marketplace, args[5]]);
        if (edit === 'unsupported') throw new HostCallError('invalid_params', 'marketplace.mcpEdit');
        if (edit === 'delete') s.B = [];
        else s.B[0].on = false;
        s.revision = '3'.repeat(64);
      }
      return request(...args);
    };
    await s.page.cancelAndRollback();
    await reconnect(s);
    assert.deepEqual(calls, [[{ mcpEdit: { put: [old] }, mcpExpectedRevision: rev }, 'noReplay']], edit);
    assert.deepEqual(s.writes, ['B']);
    if (edit === 'delete') assert.deepEqual(s.B, []);
    else {
      assert.equal(s.B[0].title, 'New');
      assert.equal(s.B[0].on, edit === 'unsupported');
    }
    assert.equal(s.page.restorePending, false);
    assert.match(s.messages.at(-1), /computer/i);
  }
});

test('a matching key destination and identical contents cannot replace a missing or changed install revision', async () => {
  for (const change of ['changed', 'missing at install', 'missing at cancel', 'malformed']) {
    const s = install();
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (...args) => {
      const reply = await request(...args);
      reply.mcpKeyTargetVersions = { [old.id]: 'a'.repeat(64) };
      if (args[1] === 'settings.update' && change === 'missing at install') delete reply.mcpServerRevisions;
      if (change === 'malformed') reply.mcpServerRevisions = { [old.id]: 'invalid' };
      return reply;
    };
    await replace(s);
    assert.equal(s.page.stage, 'device', change);
    if (change === 'changed') s.revision = '3'.repeat(64);
    if (change === 'missing at cancel') s.noRevision = true;
    await s.page.cancelAndRollback();
    assert.deepEqual(s.writes, ['B'], change);
    assert.equal(s.B[0].title, 'New');
    assert.match(s.messages.at(-1), /computer/i);
  }
});

test('conditional cancellation restores the original input names once even if the reply is lost', async () => {
  for (const lost of [false, true]) {
    const entry = { ...old, spec: { ...old.spec, headers: [{ name: 'Workspace', input: true }] } };
    const s = install([entry]);
    s.page.item.specRaw.oauth = { flow: 'device' };
    const { store } = s.page;
    const request = store.requestHost;
    let names = ['Workspace'];
    let held;
    store.requestHost = async (...args) => {
      if (args[1] === 'market.keys') return { [old.id]: names };
      const reply = await request(...args);
      if (args[1] !== 'settings.update') return reply;
      if (s.writes.length === 1) {
        held = { revision: s.revision, names };
        names = [];
        return reply;
      }
      const patch = args[2].patch.marketplace;
      if (patch.mcpExpectedRevision === held.revision) names = held.names;
      if (lost) throw new Error('reply lost');
      return null;
    };
    await replace(s);
    assert.deepEqual((await store.fetchMcpKeys('B'))[old.id], []);
    await s.page.cancelAndRollback();
    if (lost) await reconnect(s);
    assert.deepEqual(s.B, [entry]);
    assert.deepEqual((await store.fetchMcpKeys('B'))[old.id], ['Workspace']);
    assert.deepEqual(s.writes, ['B', 'B']);
    assert.equal(s.page.change, null);
  }
});

test('an older computer can replace servers unless the new spec drops a saved input', async () => {
  for (const kind of ['saved', 'held', 'retained', 'empty', 'no held method']) {
    const entry = { ...old, spec: { ...old.spec, headers: [{ name: 'Workspace', input: true }] } };
    const s = install([entry]);
    s.noRevision = true;
    if (kind === 'retained') s.page.item.specRaw.headers = [{ name: 'Workspace', input: true, required: false }];
    s.page.store.fetchMcpKeys = async () => ({ [old.id]: ['saved', 'retained'].includes(kind) ? ['Workspace'] : [] });
    s.page.store.fetchMcpHeldKeys = async () => {
      if (kind === 'no held method') throw new HostCallError('unknown_method', 'market.heldKeys');
      return { [old.id]: kind === 'held' ? ['Workspace'] : [] };
    };
    await replace(s);
    if (kind !== 'saved' && kind !== 'held') {
      assert.equal(s.page.stage, 'device', s.page.errorText);
      assert.deepEqual(s.writes, ['B']);
    } else {
      assert.deepEqual(s.writes, [], kind);
      assert.deepEqual(s.B, [entry]);
      assert.match(s.page.errorText, /computer/i);
    }
  }
});

test('legacy list writes can still install a replacement but cannot authorize a restore', async () => {
  const s = install();
  s.legacy = true;
  await replace(s);
  assert.equal(s.page.stage, 'device', s.page.errorText);
  const installed = structuredClone(s.B);
  await s.page.cancelAndRollback();
  assert.deepEqual(s.B, installed);
  assert.deepEqual(s.writes, ['B']);
  assert.match(s.messages.at(-1), /computer/i);
});

test('a fresh server survives cancellation, failure and reconnection', async () => {
  for (const exit of ['cancel', 'error', 'offline']) {
    const s = install([]);
    await s.page.submitInstall();
    assert.equal(s.page.stage, 'device', s.page.errorText);
    const saved = structuredClone(s.B);
    s.offline = exit === 'offline';
    if (exit === 'error') {
      s.event('B', { type: 'market.connectionChanged', raw: {
        serverId: old.id, loginId: 'login', connection: { state: 'error' }, error: 'failed',
      } });
    } else await s.page.cancelAndRollback();
    await settle();
    assert.deepEqual(s.B, saved, exit);
    assert.deepEqual(s.cancelled, [['B', 'login']]);
    assert.equal(s.page.restorePending, false);
    assert.match(s.messages.at(-1), /Added New. Not signed in yet/);
    s.offline = false;
    await reconnect(s);
    assert.deepEqual(s.writes, ['B']);
  }
});

test('only the active login can finish, even when its result arrives before the device code', async () => {
  const s = install([]);
  s.page.store.marketConnect = async () => {
    for (const loginId of ['login', 'other']) {
      s.event('B', { type: 'market.connectionChanged', raw: {
        serverId: old.id, loginId, connection: { state: loginId === 'login' ? 'connected' : 'error' },
      } });
    }
    return { loginId: 'login', kind: 'device' };
  };
  await s.page.submitInstall();
  await settle();
  assert.deepEqual(s.done, ['B']);
  assert.equal(s.page.stage, 'ready');
});

test('retry after a failed restore only retries the restore and keeps changes on other servers', async () => {
  const s = install();
  const pending = s.page.submitInstall();
  await settle();
  s.dialog.secondaryButton.action();
  await pending;
  const request = s.page.store.requestHost;
  s.page.store.showToast = () => {};
  s.page.store.requestHost = async () => { throw new Error('offline'); };
  await s.page.cancelAndRollback();
  assert.equal(s.page.restorePending, true);
  s.page.store.requestHost = request;
  const other = { ...old, id: 'other', name: 'other' };
  s.B.push(other);
  await s.page.submitInstall();
  assert.deepEqual(s.B, [other, old]);
  assert.deepEqual(s.done, []);
});

test('an unreadable server list never authorizes a new installation', async () => {
  const s = install([{}]);
  await s.page.submitInstall();
  assert.deepEqual(s.writes, []);
  assert.ok(s.page.errorText);
});

test('a settings event before the update reply requires a matching readback before connecting', async () => {
  for (const changed of [true, false]) {
    const s = install();
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (host, method, params) => {
      const result = await request(host, method, params);
      if (method !== 'settings.update') return result;
      if (changed) s.B[0].title = 'Edited elsewhere';
      return null;
    };
    const pending = s.page.submitInstall();
    await settle();
    s.dialog.secondaryButton.action();
    await pending;
    if (changed) {
      assert.equal(s.page.stage, 'form');
      assert.equal(s.B[0].title, 'Edited elsewhere');
    } else {
      assert.equal(s.page.stage, 'device', s.page.errorText);
      await s.page.cancelAndRollback();
      assert.deepEqual(s.B, [old]);
    }
  }
});

async function replace(s) {
  const pending = s.page.submitInstall();
  await settle();
  s.dialog.secondaryButton.action();
  s.dialog = undefined;
  await pending;
}

async function reconnect(s, id = 'B', version) {
  s.offline = false;
  const { store } = s.page;
  for (const method of ['refreshHostAgents', 'refreshHostModelProviders', 'refreshHostProjects', 'syncRelayPrefer',
    'refreshDevices', 'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows', 'refreshSshServers',
    'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState',
    'reconcileHostUpdateOnConnect', 'refreshHostRemoteStatus', 'refreshBots', 'refreshCommands', 'refreshAgentOptions']) {
    store[method] = async () => {};
  }
  store.clients.set(id, { wire: { identify() {} }, setConnected() {}, cancelCalls() {} });
  store.connected({ id, name: id, version, route: 'direct', platform: 'darwin', addresses: [] }, false, 'phone');
  await settle();
}

test('offline cancellation keeps a replacement in memory after confirmed dismissal until its computer reconnects', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  assert.equal(s.page.restorePending, true);
  assert.equal(s.disk.size, 0);
  assert.equal(typeof s.dismiss, 'function');
  s.dismiss();
  assert.match(s.dialog.message, /reconnect/i);
  s.dialog.primaryButton.action();
  assert.ok(!s.closed);
  s.dismiss();
  s.dialog.secondaryButton.action();
  assert.equal(s.closed, true);
  await reconnect(s, 'A');
  assert.deepEqual(s.writes, ['B']);
  await reconnect(s);
  assert.deepEqual(s.B, [old]);
  assert.deepEqual(s.writes, ['B', 'B']);
  await reconnect(s);
  assert.deepEqual(s.writes, ['B', 'B']);
});

test('a later edit survives reconnection and the user hears why it was kept', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  s.page.aboutToDisappear();
  await settle();
  s.B[0].title = 'Edited elsewhere';
  s.messages.length = 0;
  await reconnect(s);
  assert.equal(s.B[0].title, 'Edited elsewhere');
  assert.deepEqual(s.writes, ['B']);
  assert.match(s.messages.join(' '), /changed/i);
  await reconnect(s);
  assert.equal(s.messages.length, 1);
});

test('a lost installation receipt cannot borrow the revision returned on reconnection', async () => {
  const s = install();
  const request = s.page.store.requestHost;
  s.page.store.requestHost = async (...args) => {
    const result = await request(...args);
    if (args[1] === 'settings.update' && s.writes.length === 1) {
      s.offline = true;
      throw new Error('reply lost');
    }
    return result;
  };
  await replace(s);
  s.page.aboutToDisappear();
  await settle();
  assert.deepEqual(s.writes, ['B']);
  await reconnect(s);
  assert.equal(s.B[0].title, 'New');
  assert.deepEqual(s.writes, ['B']);
  assert.match(s.messages.at(-1), /computer/i);
  assert.deepEqual(s.done, []);
});

test('reconnection does not undo an active login or a completed replacement', async () => {
  const s = install();
  await replace(s);
  await reconnect(s);
  assert.deepEqual(s.writes, ['B']);
  s.event('B', { type: 'market.connectionChanged', raw: {
    serverId: old.id, loginId: 'login', connection: { state: 'connected' },
  } });
  await settle();
  await reconnect(s);
  assert.deepEqual(s.done, ['B']);
  assert.deepEqual(s.writes, ['B']);
  const again = s.page.submitInstall();
  await settle();
  assert.match(s.dialog?.message ?? '', /Replace.*New/);
  s.dialog.primaryButton.action();
  await again;
  assert.deepEqual(s.writes, ['B']);
});

async function forgetOwner(store, action) {
  store.connections.clear();
  store.refreshDevices = async () => {};
  if (action === 'account') {
    store.signedInAccount = 'previous';
    store.botShareQueue = () => ({ accountChanged() {} });
    store.accountChanged();
  } else {
    await store.removeHost('B');
  }
}

test('a pending restore cannot cross accounts or a forgotten computer', async () => {
  for (const action of ['account', 'forget']) {
    const s = install();
    const { store } = s.page;
    await replace(s);
    s.offline = true;
    await s.page.cancelAndRollback();
    s.page.aboutToDisappear();
    await forgetOwner(store, action);
    await reconnect(s);
    assert.deepEqual(s.writes, ['B'], action);
  }
});

test('a reconnect resolves the retry state even when the sheet stays open', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  await reconnect(s);
  assert.deepEqual(s.B, [old]);
  assert.equal(s.page.restorePending, false);
  assert.equal(s.page.change, null);
  assert.equal(s.page.errorText, '');
});

test('an unsent or refused write never rolls back the same install made by another phone', async () => {
  for (const outcome of ['offline', 'denied', 'forbidden', 'invalid_params', 'unknown_method', 'method_not_found',
    'legacy conflict', 'legacy offline']) {
    const s = install([]);
    const { store } = s.page;
    const request = store.requestHost;
    let reads = 0;
    store.requestHost = async (host, method, params) => {
      if (method === 'settings.get') reads++;
      if (method === 'settings.update' && s.B.length === 0) {
        const patch = params.patch.marketplace;
        if (outcome === 'legacy offline' && patch.mcpEdit) throw new HostCallError('invalid_params', 'marketplace.mcpEdit');
        s.B = structuredClone(patch.mcpEdit?.put ?? patch.mcp);
        if (outcome === 'legacy conflict') throw new HostCallError('invalid_params', 'marketplace.mcpEdit');
        if (outcome.endsWith('offline')) throw new Error('offline');
        throw new HostCallError(outcome, 'Rejected before applying');
      }
      return request(host, method, params);
    };
    await s.page.submitInstall();
    store.requestHost = request;
    await reconnect(s);
    assert.equal(s.B[0]?.title, 'New', outcome);
    assert.equal(reads, outcome.startsWith('legacy') ? 2 : 1, outcome);
    assert.equal(s.page.change, null);
    assert.equal(s.page.restorePending, false);
    assert.deepEqual(s.writes, []);
  }
});

for (const stop of ['locked', 'queued', 'sent']) {
  test('only a write that reached the sender can require recovery: ' + stop, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const s = install();
    const { store } = s.page;
    const request = store.requestHost;
    const reads = [];
    const cancelled = [];
    const sends = [];
    const client = new HostSessions('B', 'Computer B', async (raw, upload, reply, canSend) => {
      const req = JSON.parse(raw);
      sends.push(req.id);
      if (stop === 'sent') {
        assert.ok(canSend());
        await request('B', req.method, req.params);
      }
    }, () => {}, id => cancelled.push(id));
    client.isAppLocked = () => stop === 'locked';
    store.clients.set('B', client);
    let failure;
    store.requestHost = async (...args) => {
      const [host, method, params] = args;
      if (method === 'settings.get') reads.push(host);
      if (method !== 'settings.update' || failure) return request(...args);
      try {
        return await Object.getPrototypeOf(store).requestHost.call(store, ...args);
      } catch (error) {
        failure = error;
        // Another phone independently installed the same version while this one was waiting.
        if (stop !== 'sent') s.B = structuredClone(params.patch.marketplace.mcpEdit.put);
        throw error;
      }
    };
    const pending = replace(s);
    await settle();
    await settle();
    t.mock.timers.tick(60000);
    await pending;
    assert.ok(failure);
    assert.equal(isUnsentHostRequest(failure), false, 'other callers must not see an offline rejection');
    assert.equal(sends.length, stop === 'locked' ? 0 : 1);
    assert.deepEqual(cancelled, sends);
    assert.equal(s.page.change, null);
    assert.equal(store.mcpInstalls.get('B')?.size ?? 0, 0);
    await reconnect(s);
    if (stop === 'sent') {
      assert.equal(s.B[0].title, 'New');
      assert.deepEqual(s.writes, ['B']);
      assert.deepEqual(reads, ['B', 'B', 'B']);
      assert.match(s.messages.at(-1), /computer/i);
    } else {
      assert.equal(s.B[0]?.title, 'New');
      assert.deepEqual(reads, ['B', 'B'], 'no recovery read after local rejection');
      assert.deepEqual(s.writes, []);
    }
  });
}

test('an uncertain host error after installation leaves an unverified write in place', async () => {
  for (const code of ['internal', 'timeout', 'unexpected_error']) {
    const s = install();
    const { store } = s.page;
    const request = store.requestHost;
    store.requestHost = async (...args) => {
      const reply = await request(...args);
      if (args[1] === 'settings.update' && s.writes.length === 1) {
        throw new HostCallError(code, 'Could not answer');
      }
      return reply;
    };
    await replace(s);
    assert.equal(s.B[0].title, 'New', code);
    assert.deepEqual(s.writes, ['B']);
    assert.match(s.messages.at(-1), /computer/i);
    assert.equal(s.page.change, null);
    assert.deepEqual(s.done, []);
  }
});

test('an uncertain error mentioning mcpEdit cannot trigger a legacy write', async () => {
  const s = install();
  const { store } = s.page;
  const request = store.requestHost;
  store.requestHost = async (...args) => {
    if (args[1] === 'settings.update' && args[2].patch.marketplace.mcpEdit) {
      throw new HostCallError('internal', 'Could not confirm marketplace.mcpEdit');
    }
    return request(...args);
  };
  await replace(s);
  assert.deepEqual(s.writes, []);
  assert.deepEqual(s.B, [old]);
  assert.equal(s.page.change, null);
});

test('an offline installation readback cannot authorize a restore after reconnecting', async () => {
  const s = install();
  const request = s.page.store.requestHost;
  s.page.store.requestHost = async (...args) => {
    const result = await request(...args);
    if (args[1] === 'settings.update' && s.writes.length === 1) {
      s.offline = true;
      return null;
    }
    return result;
  };
  await replace(s);
  assert.equal(s.page.restorePending, true);
  await reconnect(s);
  assert.equal(s.B[0].title, 'New');
  assert.deepEqual(s.writes, ['B']);
  assert.match(s.messages.at(-1), /computer/i);
});

function holdRequest(s, method) {
  const { store } = s.page;
  const request = store.requestHost;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  store.requestHost = async (...args) => {
    if (args[1] !== method) return request(...args);
    store.requestHost = request;
    const result = await request(...args);
    started.resolve();
    await gate.promise;
    return result;
  };
  return { started: started.promise, release: gate.resolve, fail: gate.reject };
}

test('a reconnect during a restore waits for the old read and makes just one fresh attempt', async () => {
  for (const failAgain of [false, true]) {
    const s = install();
    await replace(s);
    const read = holdRequest(s, 'settings.get');
    const cancel = s.page.cancelAndRollback();
    await read.started;
    await reconnect(s);
    const request = s.page.store.requestHost;
    let reads = 0;
    s.page.store.requestHost = async (...args) => {
      if (args[1] === 'settings.get') {
        reads++;
        if (failAgain) throw new Error('offline');
      }
      return request(...args);
    };
    read.fail(new Error('host_restarted'));
    await cancel;
    await settle();
    assert.equal(reads, failAgain ? 1 : 2);
    assert.equal(s.page.restorePending, failAgain);
    if (!failAgain) assert.deepEqual(s.B, [old]);
  }
});

test('a reconnect while locked defers the entire restore until unlock', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  const { store } = s.page;
  store.connections.clear();
  store.setDesktopLocked(true);
  const request = store.requestHost;
  const calls = [];
  store.requestHost = async (...args) => {
    calls.push(args[1]);
    return request(...args);
  };
  await reconnect(s);
  assert.deepEqual(calls, []);
  store.setDesktopLocked(false);
  await settle();
  assert.deepEqual(calls, ['settings.get', 'settings.update', 'settings.get']);
  assert.deepEqual(s.B, [old]);
  assert.equal(s.page.restorePending, false);
});

function signedIn(s) {
  s.event('B', { type: 'market.connectionChanged', raw: {
    serverId: old.id, loginId: 'login', connection: { state: 'connected' },
  } });
}

test('a lost input receipt warns about keys only after restoring the server', async () => {
  for (const sent of [true, false]) {
    const s = install();
    s.page.inputValues = { workspace: 'sample' };
    await replace(s);
    const save = holdRequest(s, 'marketplace.setKeys');
    signedIn(s);
    await save.started;
    s.offline = true;
    save.fail(new Error(sent ? 'host_restarted' : 'offline'));
    await settle();
    s.messages.length = 0;
    await reconnect(s);
    assert.deepEqual(s.B, [old]);
    assert.equal(s.page.restorePending, false);
    assert.equal(s.messages.length, sent ? 1 : 0);
    if (sent) assert.match(s.messages[0], /restored.*keys.*sign-in/i);
  }
});

test('a host error saving inputs warns about the keys unless it rules out a write', async () => {
  for (const code of ['invalid_params', 'forbidden', 'unknown_method', 'internal', 'timeout', 'unknown_error']) {
    const s = install();
    s.page.inputValues = { workspace: 'sample' };
    await replace(s);
    const save = holdRequest(s, 'marketplace.setKeys');
    signedIn(s);
    await save.started;
    s.offline = true;
    save.fail(new HostCallError(code, 'Could not answer'));
    await settle();
    const uncertain = ['internal', 'timeout', 'unknown_error'].includes(code);
    assert.equal(s.page.change.checkKeys, uncertain, code);
    s.messages.length = 0;
    await reconnect(s);
    assert.deepEqual(s.B, [old]);
    assert.equal(s.messages.length, uncertain ? 1 : 0, code);
    if (uncertain) assert.match(s.messages[0], /restored.*keys.*sign-in/i);
  }
});

test('only a keyTargets difference counts as restored with a warning, even after a lost reply', async () => {
  for (const outcome of ['changed targets', 'lost reply', 'different title']) {
    const original = { ...old, keyTargets: { workspace: 'old' } };
    const s = install([original]);
    await replace(s);
    const { store } = s.page;
    store.effectiveAppLanguage = () => 'zh-CN';
    const request = store.requestHost;
    store.requestHost = async (...args) => {
      const reply = await request(...args);
      if (args[1] !== 'settings.update') return reply;
      s.B[0].keyTargets = { workspace: 'updated' };
      if (outcome === 'different title') s.B[0].title = 'Changed';
      if (outcome === 'lost reply') throw new Error('host_restarted');
      return reply;
    };
    await s.page.cancelAndRollback();
    if (outcome === 'lost reply') {
      s.messages.length = 0;
      await reconnect(s);
    }
    assert.equal(s.page.restorePending, outcome === 'different title');
    if (outcome !== 'different title') {
      assert.equal(s.page.change, null);
      assert.deepEqual(s.messages, ['原来的服务已经放回，密钥或登录信息请核对一遍。']);
    }
  }
});

test('losing the account or computer clears the open retry sheet and its restore callback', async () => {
  for (const action of ['account', 'forget']) {
    const s = install();
    s.page.inputValues = { workspace: 'sample' };
    await replace(s);
    s.offline = true;
    await s.page.cancelAndRollback();
    const change = s.page.change;
    assert.equal(typeof change.onRestored, 'function');
    await forgetOwner(s.page.store, action);
    assert.equal(s.page.change, null);
    assert.equal(change.onRestored, undefined);
    assert.equal(change.previous, null);
    assert.deepEqual(change.written, {});
    assert.equal(s.page.restorePending, false);
    assert.equal(s.page.errorText, '');
    assert.deepEqual(s.page.inputValues, {});
    assert.deepEqual(s.page.pendingInputs, {});
    assert.equal(s.page.connectInfo, null);
    assert.equal(s.page.installedServerId, '');
    assert.equal(s.page.earlyResults.size, 0);
    assert.equal(s.dismiss, null);
  }
});

test('a delayed login cannot populate the sheet or act after its account goes away', async () => {
  const s = install([]);
  const login = holdRequest(s, 'market.connect');
  const pending = s.page.submitInstall();
  await login.started;
  signedIn(s);
  await forgetOwner(s.page.store, 'account');
  login.release();
  await pending;
  assert.equal(s.page.connectInfo, null);
  assert.equal(s.page.change, null);
  assert.equal(s.page.earlyResults.size, 0);
  assert.equal(s.page.restorePending, false);
  assert.deepEqual(s.done, []);
  assert.deepEqual(s.cancelled, []);
  assert.deepEqual(s.writes, ['B']);
});

async function waitingForBrowser() {
  const s = install([]);
  const { store } = s.page;
  s.page.item.oauthFlow = 'browser';
  const request = store.requestHost;
  store.requestHost = async (...args) => args[1] === 'market.connect'
    ? { loginId: 'login', kind: 'browser' } : request(...args);
  await s.page.submitInstall();
  store.requestHost = request;
  assert.equal(s.page.stage, 'waiting');
  return s;
}

for (const phase of ['initial', 'reopen', 'restart']) {
  test('a queued browser login stops before send when cancelled: ' + phase, async () => {
    for (const exit of ['close', 'account', 'forget', 'disappear']) {
      const s = phase === 'initial' ? install([]) : await waitingForBrowser();
      s.page.item.oauthFlow = 'browser';
      const { store } = s.page;
      const request = store.requestHost;
      const gate = Promise.withResolvers();
      const queued = [];
      const sent = [];
      store.requestHost = async (...args) => {
        const [host, method, , , canSend] = args;
        if (phase === 'restart' && method === 'market.openConnect') {
          throw new HostCallError('not_found', 'not_found');
        }
        if (method !== 'market.connect' && method !== 'market.openConnect') return request(...args);
        queued.push([host, method, canSend?.() ?? true]);
        await gate.promise;
        if (canSend && !canSend()) throw new Error('offline');
        sent.push(method);
        return { loginId: 'later', kind: 'browser', opened: true };
      };
      const pending = phase === 'initial' ? s.page.submitInstall() : s.page.reopenBrowserAuth();
      await settle();
      assert.deepEqual(queued, [['B', phase === 'reopen' ? 'market.openConnect' : 'market.connect', true]]);
      if (exit === 'close') s.dismiss();
      else if (exit === 'disappear') s.page.aboutToDisappear();
      else await forgetOwner(store, exit);
      gate.resolve();
      await pending;
      await settle();
      assert.deepEqual(sent, [], exit);
      assert.deepEqual(s.done, []);
      assert.equal(s.page.connectInfo, null);
      assert.deepEqual(s.writes, ['B']);
    }
  });
}

test('expired browser logins restart by code in both languages', async () => {
  for (const message of ['That browser sign-in is no longer active', '该浏览器登录已失效或不存在']) {
    const s = await waitingForBrowser();
    const { store } = s.page;
    store.marketOpenConnect = async () => { throw new HostCallError('not_found', message); };
    store.marketConnect = async () => ({ loginId: 'later', kind: 'browser', openedOnHost: true });
    await s.page.reopenBrowserAuth();
    assert.equal(s.page.connectInfo.loginId, 'later');
    assert.deepEqual(s.messages, ['Reopened']);
  }
});

test('an unrelated host error mentioning not_found cannot restart sign-in', async () => {
  const s = await waitingForBrowser();
  const { store } = s.page;
  store.marketOpenConnect = async () => { throw new HostCallError('internal', 'not_found'); };
  let attempts = 0;
  store.marketConnect = async () => { attempts++; return null; };
  await s.page.reopenBrowserAuth();
  assert.equal(attempts, 0);
  assert.equal(s.page.connectInfo.loginId, 'login');
});

test('a late restarted login is cancelled only while it belongs to the same account and computer', async () => {
  for (const exit of ['close', 'account', 'forget', 'account after close', 'forget after close']) {
    const s = await waitingForBrowser();
    const { store } = s.page;
    const restart = Promise.withResolvers();
    store.marketOpenConnect = async () => { throw new HostCallError('not_found', 'not_found'); };
    let started = false;
    store.marketConnect = () => { started = true; return restart.promise; };
    const reopening = s.page.reopenBrowserAuth();
    await settle();
    assert.ok(started);
    const closed = exit.endsWith('close');
    if (closed) {
      s.dismiss();
      await settle();
      assert.equal(s.closed, true);
      assert.equal(s.B.length, 1);
    }
    if (exit !== 'close') await forgetOwner(store, exit.startsWith('account') ? 'account' : 'forget');
    restart.resolve({ loginId: 'later', kind: 'browser' });
    await reopening;
    const expected = closed ? [['B', 'login']] : [];
    if (exit === 'close') expected.push(['B', 'later']);
    assert.deepEqual(s.cancelled, expected, exit);
    assert.equal(s.page.connectInfo, null);
  }
});

test('closing before writing invalidates the sheet immediately, including a late confirmation', async () => {
  for (const step of ['read', 'confirm']) {
    const s = install();
    const read = step === 'read' ? holdRequest(s, 'settings.get') : null;
    const pending = s.page.submitInstall();
    await settle();
    s.dismiss();
    assert.equal(s.closed, true);
    if (read) read.release();
    else s.dialog.secondaryButton.action();
    await pending;
    assert.deepEqual(s.writes, []);
    assert.deepEqual(s.B, [old]);
  }
});

test('closing during a write, login or input save waits, restores and never reports success', async () => {
  for (const method of ['settings.update', 'market.connect', 'marketplace.setKeys']) {
    const s = install();
    const hold = holdRequest(s, method);
    s.page.inputValues = { workspace: 'sample' };
    const pending = replace(s);
    if (method === 'marketplace.setKeys') {
      await pending;
      signedIn(s);
    }
    await hold.started;
    if (method === 'marketplace.setKeys') void s.page.cancelAndRollback();
    else s.dismiss();
    assert.ok(!s.closed);
    assert.match(s.page.primaryButtonLabel(), /finishing/i);
    hold.release();
    await pending;
    await settle();
    assert.equal(s.closed, true, method);
    assert.deepEqual(s.done, []);
    assert.deepEqual(s.B, [old]);
    assert.deepEqual(s.writes, ['B', 'B']);
    assert.deepEqual(s.cancelled, method === 'settings.update' ? [] : [['B', 'login']]);
  }
});

test('a deferred close does not queue a removal when the initial write loses its reply', async () => {
  const s = install([]);
  const write = holdRequest(s, 'settings.update');
  const pending = s.page.submitInstall();
  await write.started;
  s.dismiss();
  s.offline = true;
  write.release();
  await pending;
  assert.equal(s.closed, true);
  assert.equal(s.page.restorePending, false);
  await reconnect(s);
  assert.deepEqual(s.writes, ['B']);
  assert.equal(s.B.length, 1);
});

test('a pending dismissal still works after reconnection completed the restore', async () => {
  const s = install();
  await replace(s);
  s.offline = true;
  await s.page.cancelAndRollback();
  s.dismiss();
  await reconnect(s);
  assert.equal(s.page.change, null);
  s.dialog.secondaryButton.action();
  assert.equal(s.closed, true);
});

test('MCP installation freezes fields and access, including prior callbacks, until a failed read returns', async () => {
  const { page } = install([]);
  page.item.oauthFlow = null;
  page.item.specRaw.headers = [{ name: 'workspace', input: true }];
  page.store.hostAgentsByHost = { B: [{ id: 'one', name: 'First agent' }, { id: 'two', name: 'Second agent' }] };
  const choose = label => controls(page).find(button => button.label.includes(label)).press;
  const input = () => all(page, 'TextInput')[0];
  const type = input().onChange[0];
  type('first');
  const some = choose('Only some agents');
  some();
  const first = choose('First agent');
  const everyone = choose('All agents');
  assert.deepEqual(page.selectedAgentIds, ['one', 'two']);
  const read = Promise.withResolvers();
  page.store.requestHost = () => read.promise;
  const pending = page.submitInstall();
  assert.equal(page.submitting, true);
  assert.equal(input().enabled?.[0], false);
  assert.ok(!controls(page).some(button => /All agents|Only some agents|First agent/.test(button.label)));
  type('late');
  first();
  everyone();
  assert.deepEqual(page.inputValues, { workspace: 'first' });
  assert.equal(page.allAgentsMode, false);
  assert.deepEqual(page.selectedAgentIds, ['one', 'two']);
  read.reject(new Error('offline'));
  await pending;
  assert.equal(page.submitting, false);
  assert.notEqual(input().enabled?.[0], false);
  assert.deepEqual(page.inputValues, { workspace: 'first' });
  type('second');
  first();
  assert.deepEqual(page.inputValues, { workspace: 'second' });
  assert.deepEqual(page.selectedAgentIds, ['two']);
});

test('a restored replacement retires its first login on the original computer', async () => {
  for (const exit of ['restore', 'account', 'forget']) {
    const s = install();
    const { page } = s;
    const login = holdRequest(s, 'market.connect');
    page.inputValues = { workspace: 'sample' };
    const pending = replace(s);
    await login.started;
    signedIn(s);
    await page.rollbackInstall();
    assert.deepEqual(s.B, [old]);
    if (exit !== 'restore') await forgetOwner(page.store, exit);
    login.release();
    await pending;
    signedIn(s);
    await settle();
    assert.deepEqual(s.cancelled, exit === 'restore' ? [['B', 'login']] : [], exit);
    assert.deepEqual(s.B, [old]);
    assert.deepEqual(s.done, []);
    assert.equal(page.connectInfo, null);
    assert.equal(page.stage, 'form');
    assert.equal(page.earlyResults.size, 0);
    assert.equal(page.change, null);
  }
});

test('a first login finishing during restoration stays out of the sheet', async () => {
  const s = install();
  const login = holdRequest(s, 'market.connect');
  const pending = replace(s);
  await login.started;
  const restore = holdRequest(s, 'settings.get');
  const restoring = s.page.rollbackInstall();
  await restore.started;
  login.release();
  await pending;
  assert.equal(s.page.submitting, true);
  assert.equal(s.page.connectInfo, null);
  assert.equal(s.page.stage, 'form');
  restore.release();
  await restoring;
  assert.deepEqual(s.cancelled, [['B', 'login']]);
  assert.deepEqual(s.B, [old]);
  assert.deepEqual(s.done, []);
  assert.equal(s.page.submitting, false);
});

test('an earlier login reply leaves the next sign-in in progress', async () => {
  for (const failed of [true, false]) {
    const s = install();
    const login = holdRequest(s, 'market.connect');
    const first = replace(s);
    await login.started;
    await s.page.rollbackInstall();
    const next = Promise.withResolvers();
    const request = s.page.store.requestHost;
    s.page.store.requestHost = async (...args) => args[1] === 'market.connect' ? next.promise : request(...args);
    const second = replace(s);
    await settle();
    const nextChange = s.page.change;
    assert.ok(nextChange);
    if (failed) login.fail(new Error('unavailable'));
    else login.release();
    await first;
    assert.equal(s.page.change, nextChange);
    assert.equal(s.page.submitting, true);
    assert.equal(s.page.errorText, '');
    assert.deepEqual(s.cancelled, failed ? [] : [['B', 'login']]);
    next.resolve({ loginId: 'next', kind: 'browser' });
    await second;
    assert.equal(s.page.connectInfo.loginId, 'next');
    assert.equal(s.page.stage, 'waiting');
  }
});

test('only the replacement login can complete the install, not a connection status update', async () => {
  const spec = { type: 'http', url: 'https://example.org/new', oauth: { flow: 'browser' } };
  const s = install([{ ...old, spec, on: true }]);
  s.page.item.specRaw = spec;
  s.page.item.oauthFlow = 'browser';
  s.page.inputValues = { workspace: 'next' };
  const saved = [];
  s.page.store.marketConnect = async () => ({ kind: 'browser', loginId: 'active' });
  s.page.store.setMcpKeys = async (host, id) => saved.push([host, id]);
  const pending = s.page.submitInstall();
  await settle();
  s.dialog.secondaryButton.action();
  await pending;
  const result = (host, serverId, loginId, state) => s.event(host, {
    type: 'market.connectionChanged', raw: { serverId, loginId, connection: { state } },
  });
  result('B', old.id, undefined, 'connected');
  result('B', old.id, undefined, 'error');
  result('B', old.id, 'previous', 'connected');
  result('A', old.id, 'active', 'connected');
  result('B', 'other', 'active', 'connected');
  await settle();
  assert.equal(s.page.stage, 'waiting');
  assert.deepEqual(saved, []);
  assert.deepEqual(s.done, []);
  result('B', old.id, 'active', 'connected');
  await settle();
  assert.deepEqual(saved, [['B', old.id]]);
  assert.deepEqual(s.done, ['B']);
});

test('restarted sign-in handles a matching result before the browser reply and ignores the retired login', async () => {
  for (const state of ['connected', 'error']) {
    const s = await waitingForBrowser();
    const { store } = s.page;
    const result = (loginId, status) => s.event('B', {
      type: 'market.connectionChanged', raw: { serverId: old.id, loginId, connection: { state: status } },
    });
    store.marketOpenConnect = async () => { throw new HostCallError('not_found', 'Expired'); };
    const reply = Promise.withResolvers();
    store.marketConnect = () => reply.promise;
    const reopening = s.page.reopenBrowserAuth();
    await settle();
    result('next', state);
    result('other', 'error');
    await settle();
    assert.deepEqual(s.done, []);
    reply.resolve({ loginId: 'next', kind: 'browser', openedOnHost: true });
    await reopening;
    assert.equal(s.page.stage, state === 'connected' ? 'ready' : 'form');
    assert.deepEqual(s.done, state === 'connected' ? ['B'] : []);
    assert.equal(s.page.earlyResults.size, 0);
    assert.deepEqual(s.messages, state === 'connected' ? [] : ['Added New. Not signed in yet.']);
    s.dismiss();
    await settle();
    assert.equal(s.B.length, 1);
  }
});

test('an expired browser login cannot finish while its replacement is starting', async () => {
  const s = await waitingForBrowser();
  const { store } = s.page;
  store.marketOpenConnect = async () => { throw new HostCallError('not_found', 'Expired'); };
  const reply = Promise.withResolvers();
  store.marketConnect = () => reply.promise;
  const reopening = s.page.reopenBrowserAuth();
  await settle();
  s.event('B', { type: 'market.connectionChanged', raw: {
    serverId: old.id, loginId: 'login', connection: { state: 'connected' },
  } });
  await settle();
  assert.deepEqual(s.done, []);
  reply.resolve({ loginId: 'next', kind: 'browser', openedOnHost: true });
  await reopening;
  assert.equal(s.page.stage, 'waiting');
  assert.equal(s.page.connectInfo.loginId, 'next');
  assert.equal(s.page.earlyResults.size, 0);
});

async function localBundle(version = '0.2.20', previous, replacement = false, form) {
  const s = install([]);
  const { store } = s.page;
  store.hosts[1].version = version;
  if (previous) {
    store.hostDetailsByHost = { B: { version: previous } };
    await reconnect(s, 'B', version);
    assert.equal(store.hostDetailsByHost.B, undefined);
  }
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', {
    ...kit, ...mcp, ...market, ...copy, ...sessions, ...strings, formatRpcFailure, yuyuUiCopy, DARK_PALETTE: {},
  });
  const sheet = Object.assign(new MarketplaceAddFolderSheet.struct(), {
    store, hostId: 'B', hostName: 'Computer B', kind: 'bundle', folderPath: '/echo.mcpb',
    strings: { language: 'en' }, onAdded: () => s.done.push('added'),
    getUIContext: () => ({ showAlertDialog: options => { s.dialog = options; } }),
    onClose: () => sheet.aboutToDisappear(),
  });
  const server = {
    id: 'local-mcpb:echo-1234abcd', title: 'Echo', version: '1.0.0',
    spec: { type: 'stdio', command: 'node', args: ['echo.js', 'room'],
      env: [{ name: 'ECHO_KEY', input: true, secret: true, required: true }] },
  };
  if (replacement) s.B = [{ ...old, id: server.id, source: 'manual', terminal: false,
    projects: { mode: 'only', paths: ['/mine'] }, run: { idleMinutes: 12 } }];
  const request = store.requestHost;
  const calls = [];
  store.requestHost = async (host, method, params) => {
    assert.equal(host, 'B');
    if (method === 'market.bundlePrepareLocal') {
      s.prepared = true;
      s.preview = params.review;
      return { serverId: server.id, replaces: s.B[0]?.title ?? null,
        token: 'once', name: 'Echo', version: server.version, type: 'node',
        previous: form?.previous, inputs: form?.inputs ?? [
          { key: 'channel', args: true }, { key: 'key', env: 'ECHO_KEY', secret: true, required: true },
        ] };
    }
    if (method !== 'settings.get') calls.push([method, params]);
    if (method === 'market.bundleCommit') {
      if (form) {
        form.previous = structuredClone(params.values);
        server.spec.args = ['echo.js', params.values.room, params.values.added];
      }
      return server;
    }
    if (method === 'settings.update' && s.reject) throw new HostCallError('invalid_params', s.reject);
    if (method === 'marketplace.setKeys' && s.keyError) throw new Error('sample-secret');
    const result = await request(host, method, params);
    if (method === 'settings.update' && params.patch.marketplace.mcpEdit?.put) {
      const entry = s.B[0];
      assert.equal(entry.source, 'registry');
      entry.source = 'manual';
      result.marketplace.mcp = structuredClone(s.B);
    }
    if (method === 'settings.get') result.mcpKeyTargetVersions = { [server.id]: 'b'.repeat(64) };
    return result;
  };
  await sheet.handleContinue();
  if (version !== '0.2.20') return { s, sheet, calls };
  assert.equal(sheet.bundlePlan?.token, 'once', sheet.errorText);
  if (!form) sheet.bundleValues = { channel: ' room ', key: 'sample-secret' };
  return { s, sheet, server, calls };
}

test('local bundle preflight reuses only ordinary arguments and keeps an explicit edit on the next open', async () => {
  const form = {
    previous: { room: 'work', key: 'old-public', removed: 'unused' },
    inputs: [
      { key: 'room', args: true, default: 'public' },
      { key: 'added', args: true, default: 'new' },
      { key: 'key', env: 'ECHO_KEY', secret: true, required: true },
    ],
  };
  for (const edit of [undefined, 'other']) {
    const { s, sheet, calls } = await localBundle('0.2.20', undefined, true, form);
    assert.deepEqual(sheet.bundleValues, { room: 'work', added: 'new' });
    if (edit) sheet.bundleValues.room = edit;
    sheet.bundleValues.key = 'sample-secret';
    const pending = sheet.confirmInstall();
    await settle();
    s.dialog.secondaryButton.action();
    await pending;
    assert.deepEqual(s.done, ['added'], sheet.errorText);
    const room = edit ?? 'work';
    assert.deepEqual(calls[0], ['market.bundleCommit', { token: 'once', values: { room, added: 'new' } }]);
    assert.deepEqual(s.B[0].spec.args, ['echo.js', room, 'new']);
    delete form.inputs[0].default;
  }
  const next = await localBundle('0.2.20', undefined, true, form);
  assert.deepEqual(next.sheet.bundleValues, { room: 'other', added: 'new' });
  next.sheet.aboutToDisappear();
});

test('local bundle retries registration without recommitting or putting secrets in arguments', async () => {
  const { s, sheet, server, calls } = await localBundle();
  s.reject = 'invalid name';
  await sheet.confirmInstall();
  assert.deepEqual(calls[0], ['market.bundleCommit', { token: 'once', values: { channel: 'room' } }]);
  assert.deepEqual(s.done, []);
  assert.ok(sheet.errorText);
  s.reject = null;
  await sheet.confirmInstall();
  assert.deepEqual(calls.map(([method]) => method),
    ['market.bundleCommit', 'settings.update', 'settings.update', 'marketplace.setKeys'], sheet.errorText);
  assert.equal(s.B.length, 1);
  assert.equal(s.B[0].id, server.id);
  assert.equal(s.B[0].source, 'manual');
  assert.deepEqual(s.B[0].spec, server.spec);
  assert.deepEqual(calls.at(-1)[1].patch, { serverId: server.id, values: { ECHO_KEY: 'sample-secret' } });
  assert.equal(calls.at(-1)[1].expectedTargetVersion, 'b'.repeat(64));
  assert.deepEqual(s.done, ['added']);
});

test('local bundle reports an old computer without claiming success or writing keys', async () => {
  const { s, sheet, calls } = await localBundle();
  s.reject = '"marketplace.mcpEdit.put[0].id" must be manual: and a UUID';
  await sheet.confirmInstall();
  assert.match(sheet.errorText, /update/i);
  assert.deepEqual(s.done, []);
  assert.deepEqual(s.messages, []);
  assert.deepEqual(s.B, []);
  sheet.aboutToDisappear();
  assert.deepEqual(calls.map(([method]) => method), ['market.bundleCommit', 'settings.update', 'settings.update']);
});

test('local bundle key failure keeps the registration and retries only the new value', async () => {
  const { s, sheet, calls } = await localBundle();
  s.keyError = true;
  await sheet.confirmInstall();
  assert.deepEqual(s.done, []);
  assert.match(sheet.errorText, /key/i);
  assert.doesNotMatch(sheet.errorText, /sample-secret/);
  sheet.bundleValues.key = 'retry';
  s.keyError = false;
  await sheet.confirmInstall();
  assert.deepEqual(calls.map(([method]) => method),
    ['market.bundleCommit', 'settings.update', 'marketplace.setKeys', 'marketplace.setKeys']);
  assert.deepEqual(calls.at(-1)[1].patch.values, { ECHO_KEY: 'retry' });
  assert.deepEqual(s.done, ['added']);
});

test('local bundle cannot continue across a computer switch or a missing commit result', async () => {
  for (const problem of ['switch', 'invalid']) {
    const { s, sheet, calls } = await localBundle();
    const commit = sheet.store.commitBundle.bind(sheet.store);
    sheet.store.commitBundle = async (...args) => {
      const server = await commit(...args);
      if (problem === 'invalid') return null;
      sheet.hostId = 'A';
      sheet.folderHostChanged();
      return server;
    };
    await sheet.confirmInstall();
    assert.deepEqual(s.done, []);
    assert.deepEqual(s.B, []);
    assert.deepEqual(s.A, []);
    assert.equal(calls.some(([method]) => method === 'marketplace.setKeys'), false);
    if (problem === 'invalid') assert.ok(sheet.errorText);
  }
});

test('closing the local bundle form before committing removes its staging directory', async () => {
  const { sheet, calls } = await localBundle();
  sheet.aboutToDisappear();
  assert.deepEqual(calls, [['market.bundleCancel', { token: 'once' }]]);
});

test('a required local bundle key must be filled before consuming the token', async () => {
  const { s, sheet, calls } = await localBundle();
  sheet.bundleValues.key = ' ';
  await sheet.confirmInstall();
  assert.deepEqual(calls, []);
  assert.deepEqual(s.done, []);
  assert.ok(sheet.errorText);
});

test('a local reinstall preserves the latest restrictions and unknown settings on its computer', async () => {
  const { s, sheet, server, calls } = await localBundle('0.2.20', undefined, true);
  const previous = structuredClone(s.B[0]);
  const installing = sheet.confirmInstall();
  await settle();
  assert.deepEqual(calls, []);
  s.dialog.secondaryButton.action();
  await installing;
  assert.deepEqual(s.done, ['added'], sheet.errorText);
  assert.deepEqual(s.B, [{ ...previous, ...server }]);
});

test('closing after approved registration and a key error keeps the registered program', async () => {
  const { s, sheet, server, calls } = await localBundle('0.2.20', undefined, true);
  s.keyError = true;
  const pending = sheet.confirmInstall();
  await settle();
  s.dialog.secondaryButton.action();
  await pending;
  assert.match(sheet.errorText, /key/i);
  sheet.aboutToDisappear();
  await settle();
  assert.deepEqual(s.B[0].spec, server.spec);
  assert.equal(calls.filter(([method]) => method === 'settings.update').length, 1);
});

test('the current handshake supersedes details from either side of an upgrade', async () => {
  const up = await localBundle('0.2.20', '0.2.18');
  assert.equal(up.s.prepared, true);
  const down = await localBundle('0.2.18', '0.2.20');
  assert.match(down.sheet.errorText, /update/i);
  assert.ok(!down.s.prepared);
  assert.deepEqual(down.calls, []);
  assert.deepEqual(down.s.writes, []);
});

test('declining, closing or changing a local replacement never consumes its token', async () => {
  for (const action of ['cancel', 'close', 'edit']) {
    const { s, sheet, calls } = await localBundle('0.2.20', undefined, true);
    const original = structuredClone(s.B);
    const pending = sheet.confirmInstall();
    await settle();
    assert.deepEqual(calls, []);
    assert.equal(s.preview, true);
    assert.match(s.dialog.message, /Original/);
    if (action === 'close') sheet.aboutToDisappear();
    if (action === 'edit') s.B[0].title = 'Edited';
    if (action === 'cancel') s.dialog.primaryButton.action();
    else s.dialog.secondaryButton.action();
    await pending;
    assert.ok(calls.every(([method]) => method === 'market.bundleCancel'));
    if (action !== 'edit') assert.deepEqual(s.B, original);
    assert.deepEqual(s.done, []);
  }
});

test('old computers are stopped before even staging a local file', async () => {
  for (let patch = 14; patch <= 19; patch++) {
    const { sheet, s, calls } = await localBundle('0.2.' + patch);
    assert.match(sheet.errorText, /update/i);
    assert.ok(!s.prepared);
    assert.deepEqual(calls, []);
    assert.deepEqual(s.writes, []);
  }
});
