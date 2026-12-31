import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
// Wire-level & AppStore tests for three-place pinning:
// - Wire decoding of pinScope, NoProject.sidebarPins, bots.groups, bot.groupsChanged, and unknown values
// - Strict sidebarPins capability gating on sessions.pin, tasks.update, projects.pin, bots.pin
// - Optimistic updates, rollback on host refusal, legacy phone-local Bot pin migration
// - Archiving clears pin, and Undo restores pin with its previous place

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { listAllAgentProviders, listModelProviders } from '../main/ets/state/ProvidersProtocol.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const storeSource = read('state/AppStore.ets');
const AT = 1_798_000_000_000;

let StoreClass;
let diskWrites = [];
function loadStoreClass() {
  if (StoreClass) return StoreClass;
  const source = stripTypeScriptTypes(storeSource.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const noop = () => {};
  const deps = {
    ...kit, IOS_PARITY_UI: false, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official',
    securityLock: { isLocked: false, snapshot: () => ({ confirmFullAccess: true }) },
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) },
    ...drafts,
    HostSessions,
    HostCallError,
    AttachmentDraft,
    restoredTile,
    withSessionChanges,
    withThread,
    listAllAgentProviders,
    listModelProviders,
    buildGlobalNeedItems,
    isSessionPending,
    pendingAskReadKey,
    writeAppearancePref: (k, v) => diskWrites.push(['appearance', k, v]),
    writeStoredStringListPref: (k, v) => diskWrites.push(['stringList', k, v]),
    writeHomeFolds: (o, f) => diskWrites.push(['folds', o, f]),
    relayRegions: {
      setHostRoutePreference: (id, pref) => diskWrites.push(['relayRegions', id, pref]),
    },
    LiveHost: {
      savePairedHost: async () => { diskWrites.push(['LiveHost.savePairedHost']); },
      updatePairedHost: async () => { diskWrites.push(['LiveHost.updatePairedHost']); },
      forgetHost: async () => { diskWrites.push(['LiveHost.forgetHost']); },
      loadPairedHosts: async () => { diskWrites.push(['LiveHost.loadPairedHosts']); return { hosts: [], unreadable: [], copied: [], copyProblem: '' }; },
    },
    APPEARANCE_KEY_STAR_RECORD: 'star',
    APPEARANCE_KEY_THEME: 'theme',
    APPEARANCE_KEY_LANGUAGE: 'language',
    APPEARANCE_KEY_HOST_FILTER: 'hostFilter',
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    util: { generateRandomUUID: () => randomUUID() },
    AppStorage: { get: () => undefined, setOrCreate: noop },
    deviceCache: {
      load: async () => null,
      save: async () => { diskWrites.push(['deviceCache.save']); },
      clearHost: async () => { diskWrites.push(['deviceCache.clearHost']); },
      loadThread: async () => null,
      saveThread: async () => { diskWrites.push(['deviceCache.saveThread']); },
    },
    savedHosts: {
      load: async () => ({ hosts: [], unread: false }),
      save: async () => { diskWrites.push(['savedHosts.save']); },
      clear: async () => { diskWrites.push(['savedHosts.clear']); },
    },
    themeStore: {
      setHostData: noop,
      clearHostData: noop,
      reconcileWithHost: noop,
    },
    accountSession: { state: { reading: null } },
  };
  StoreClass = new Function(...Object.keys(deps), `${source}\nreturn AppStore;`)(...Object.values(deps));
  return StoreClass;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function createConnectedStore(hostConfigs) {
  const Store = loadStoreClass();
  const store = new Store();
  store.refreshDevices = async () => {};
  store.pruneExpiredPairingRequests = () => {};
  const callsByHost = {};
  const handlersByHost = {};
  const clientsByHost = {};

  store.hosts = hostConfigs.map((cfg) => ({
    id: cfg.id,
    name: cfg.name,
    platform: cfg.platform ?? 'darwin',
    connection: 'direct',
    signal: 'connected',
    agentCount: 1,
    sessionCount: 0,
    needsYouCount: 0,
    runningCount: 0,
  }));

  for (const cfg of hostConfigs) {
    const id = cfg.id;
    callsByHost[id] = [];
    handlersByHost[id] = cfg.respond ?? (() => ({ ok: true }));
    const client = new HostSessions(
      id,
      cfg.name,
      async (raw) => {
        const msg = JSON.parse(raw);
        callsByHost[id].push({ method: msg.method, params: msg.params });
        const reply = handlersByHost[id](msg.method, msg.params);
        queueMicrotask(() => {
          if (reply && reply.__error) {
            client.receive({ type: 'error', id: msg.id, error: { code: 'invalid_params', message: reply.__error } });
          } else {
            client.receive({ type: 'response', id: msg.id, result: reply });
          }
        });
      },
      (update) => store.receiveUpdate(id, update),
    );
    clientsByHost[id] = client;
    store.clients.set(id, client);
    void store.refreshHostProjects(id);
    void client.call(client.wire.listSessions()).catch(() => {});
    void store.refreshTasks(id);
  }
  return { store, callsByHost, handlersByHost, clientsByHost };
}

test('wire decoding reads pinScope, NoProject.sidebarPins, bots.groups, bot.groupsChanged, and ignores unknown values', async () => {
  const { store, clientsByHost } = createConnectedStore([
    {
      id: 'h-new',
      name: 'Mac Studio',
      respond: (method) => {
        if (method === 'projects.list') {
          return [
            { path: '/p/a', name: 'A', pinnedAt: AT, pinScope: 'sidebar' },
            { path: '/p/b', name: 'B', pinnedAt: AT, pinScope: 'future-scope' },
          ];
        }
        if (method === 'projects.noProject') {
          return {
            count: 2,
            pinnedAt: AT,
            pinScope: 'sidebar',
            sidebarPins: true,
            pinnedBotOrder: ['b1'],
            pinnedProjectSort: 'custom',
          };
        }
        if (method === 'sessions.list') {
          return [
            { id: 's1', title: 'S1', agentId: 'claude-code', projectPath: '/p/a', status: 'ready', pinnedAt: AT, pinScope: 'sidebar', createdAt: AT, updatedAt: AT },
            { id: 's2', title: 'S2', agentId: 'claude-code', projectPath: '/p/a', status: 'ready', pinnedAt: AT, pinScope: 'bogus', createdAt: AT, updatedAt: AT },
          ];
        }
        if (method === 'tasks.list') {
          return [
            { id: 't1', title: 'T1', workflowId: 'w', workflowName: 'W', projectPath: '/p/a', status: 'running', pinnedAt: AT, pinScope: 'project', createdAt: AT, updatedAt: AT, steps: [] },
            { id: 't2', title: 'T2', workflowId: 'w', workflowName: 'W', projectPath: '/p/a', status: 'running', pinnedAt: AT, pinScope: 'alien', createdAt: AT, updatedAt: AT, steps: [] },
          ];
        }
        if (method === 'bots.groups') {
          return {
            pins: {
              b1: { pinnedAt: AT, pinScope: 'sidebar' },
              b2: { pinnedAt: AT + 1, pinScope: 'unknown-place' },
            },
          };
        }
        return [];
      },
    },
  ]);

  await flush();
  await flush();

  assert.equal(store.hostSupportsSidebarPins('h-new'), true);
  assert.equal(store.noProjectByHost['h-new']?.pinScope, 'sidebar');
  assert.deepEqual(store.noProjectByHost['h-new']?.pinnedBotOrder, ['b1']);

  const projs = store.hostProjectsByHost['h-new'];
  assert.equal(projs.find((p) => p.path === '/p/a')?.pinScope, 'sidebar');
  assert.equal(projs.find((p) => p.path === '/p/b')?.pinScope, undefined); // unknown reads as absent

  const s1 = store.findSession('h-new/s1');
  const s2 = store.findSession('h-new/s2');
  assert.equal(s1?.pinScope, 'sidebar');
  assert.equal(s2?.pinScope, undefined);

  const t1 = store.tasks.find((t) => t.id === 't1');
  const t2 = store.tasks.find((t) => t.id === 't2');
  assert.equal(t1?.pinScope, 'project');
  assert.equal(t2?.pinScope, undefined);

  assert.deepEqual(store.botPinsByHost['h-new'], {
    b1: { pinnedAt: AT, pinScope: 'sidebar' },
    b2: { pinnedAt: AT + 1 },
  });

  // Live bot.groupsChanged event updates botPinsByHost immediately
  clientsByHost['h-new'].receive({
    type: 'event',
    event: {
      type: 'bot.groupsChanged',
      pins: { b1: { pinnedAt: AT + 50 } },
    },
  });
  assert.deepEqual(store.botPinsByHost['h-new'], {
    b1: { pinnedAt: AT + 50 },
  });
});

test('AppStore sends new pin values and methods ONLY to hosts with sidebarPins and never to older hosts', async () => {
  const { store, callsByHost } = createConnectedStore([
    {
      id: 'h-new',
      name: 'Mac Studio',
      respond: (method) => {
        if (method === 'projects.noProject') return { count: 1, sidebarPins: true };
        if (method === 'projects.list') return [{ path: '/p/a', name: 'A' }];
        if (method === 'sessions.list') {
          return [
            { id: 's1', title: 'S1', agentId: 'claude-code', projectPath: '/p/a', status: 'ready', createdAt: AT, updatedAt: AT },
            { id: 's-scr', title: 'Scratch', agentId: 'claude-code', scratch: true, projectPath: '', status: 'ready', createdAt: AT, updatedAt: AT },
          ];
        }
        if (method === 'tasks.list') {
          return [{ id: 't1', title: 'T1', workflowId: 'w', workflowName: 'W', projectPath: '/p/a', status: 'running', createdAt: AT, updatedAt: AT, steps: [] }];
        }
        if (method === 'bots.groups') return { pins: {} };
        return { ok: true };
      },
    },
    {
      id: 'h-old',
      name: 'Workstation',
      respond: (method) => {
        if (method === 'projects.noProject') return { count: 1 }; // NO sidebarPins
        if (method === 'projects.list') return [{ path: '/p/old', name: 'Old' }];
        if (method === 'sessions.list') {
          return [
            { id: 's-old', title: 'OldS', agentId: 'claude-code', projectPath: '/p/old', status: 'ready', createdAt: AT, updatedAt: AT },
            { id: 's-old-scr', title: 'OldScr', agentId: 'claude-code', scratch: true, projectPath: '', status: 'ready', createdAt: AT, updatedAt: AT },
          ];
        }
        if (method === 'tasks.list') {
          return [{ id: 't-old', title: 'OldT', workflowId: 'w', workflowName: 'W', projectPath: '/p/old', status: 'running', createdAt: AT, updatedAt: AT, steps: [] }];
        }
        return { ok: true };
      },
    },
  ]);

  await flush();
  await flush();

  // Older host must NEVER be queried with bots.groups
  assert.equal(callsByHost['h-old'].some((c) => c.method === 'bots.groups'), false);
  assert.equal(callsByHost['h-new'].some((c) => c.method === 'bots.groups'), true);

  callsByHost['h-new'].length = 0;
  callsByHost['h-old'].length = 0;

  // --- Modern host (sidebarPins: true) ---
  assert.equal(await store.pinSession('h-new/s1', true, 'sidebar'), true);
  assert.equal(await store.pinSession('h-new/s-scr', true, 'project'), true);
  assert.equal(await store.pinTask('h-new', 't1', true, 'sidebar'), true);
  assert.equal(await store.pinTask('h-new', 't1', false), true);
  assert.equal(await store.pinProject('h-new', '/p/a', true, 'sidebar'), true);
  assert.equal(await store.pinProject('h-new', null, true, 'global'), true);
  // Seed a legacy phone-local Bot pin on h-new -> choosing any place migrates it to host and drops local key!
  store.localBotPinnedKeys = ['h-new/b1', 'h-old/b-old'];
  assert.equal(await store.pinBot('h-new', 'b1', true, 'sidebar'), true);
  assert.deepEqual(store.localBotPinnedKeys, ['h-old/b-old']);

  const newPinCalls = callsByHost['h-new'].filter((c) =>
    ['sessions.pin', 'tasks.update', 'projects.pin', 'bots.pin'].includes(c.method),
  );
  assert.deepEqual(newPinCalls, [
    { method: 'sessions.pin', params: { sessionId: 's1', pinned: true, scope: 'sidebar' } },
    { method: 'sessions.pin', params: { sessionId: 's-scr', pinned: true, scope: 'project' } },
    { method: 'tasks.update', params: { taskId: 't1', pinned: true, pinScope: 'sidebar' } },
    { method: 'tasks.update', params: { taskId: 't1', pinned: false } },
    { method: 'projects.pin', params: { path: '/p/a', pinned: true, scope: 'sidebar' } },
    { method: 'projects.pin', params: { path: null, pinned: true, scope: 'global' } },
    { method: 'bots.pin', params: { botId: 'b1', pinned: true, scope: 'sidebar' } },
  ]);

  // --- Older host (no sidebarPins) ---
  // Forbidden calls must return false and emit ZERO wire RPCs
  assert.equal(await store.pinSession('h-old/s-old', true, 'sidebar'), false);
  assert.equal(await store.pinSession('h-old/s-old-scr', true, 'project'), false);
  assert.equal(await store.pinTask('h-old', 't-old', true, 'sidebar'), false);
  assert.equal(await store.pinTask('h-old', 't-old', true, 'project'), false);
  assert.equal(await store.pinProject('h-old', '/p/old', true, 'sidebar'), false);
  assert.equal(await store.pinBot('h-old', 'b-old', true, 'sidebar'), false);
  assert.equal(callsByHost['h-old'].length, 0);

  // Allowed legacy calls on older host omit new fields
  assert.equal(await store.pinSession('h-old/s-old', true, 'project'), true);
  assert.equal(await store.pinSession('h-old/s-old', true, 'global'), true);
  assert.equal(await store.pinTask('h-old', 't-old', true, 'global'), true);
  assert.equal(await store.pinProject('h-old', '/p/old', true, 'global'), true);
  // Bot pin/unpin on older host stays phone-local and NEVER sends bots.pin
  assert.equal(await store.pinBot('h-old', 'b-old', false), true);
  assert.deepEqual(store.localBotPinnedKeys, []);
  assert.equal(await store.pinBot('h-old', 'b-old', true, 'global'), true);
  assert.deepEqual(store.localBotPinnedKeys, ['h-old/b-old']);

  const oldPinCalls = callsByHost['h-old'].filter((c) =>
    ['sessions.pin', 'tasks.update', 'projects.pin', 'bots.pin'].includes(c.method),
  );
  assert.deepEqual(oldPinCalls, [
    { method: 'sessions.pin', params: { sessionId: 's-old', pinned: true, scope: 'project' } },
    { method: 'sessions.pin', params: { sessionId: 's-old', pinned: true } },
    { method: 'tasks.update', params: { taskId: 't-old', pinned: true } },
    { method: 'projects.pin', params: { path: '/p/old', pinned: true } },
  ]);
});

test('cached and previous-connection pin capabilities never authorize scoped writes', async () => {
  const { store, callsByHost, handlersByHost } = createConnectedStore([{
    id: 'mac', name: 'Mac', respond: method => method === 'projects.noProject' ? { sidebarPins: true } : {},
  }]);
  await flush();
  assert.equal(store.hostSupportsSidebarPins('mac'), true);
  store.connections.set('mac', { connectionGeneration: 1 });
  const calls = callsByHost.mac;
  calls.length = 0;
  assert.equal(store.noProjectByHost.mac.sidebarPins, true);
  assert.equal(store.hostSupportsSidebarPins('mac'), false);
  assert.equal(await store.pinTask('mac', 'task', true, 'sidebar'), false);
  assert.equal(await store.pinProject('mac', '/demo', true, 'sidebar'), false);
  assert.equal(await store.pinBot('mac', 'bot', true, 'sidebar'), false);
  assert.deepEqual(calls, []);
  handlersByHost.mac = method => method === 'projects.noProject' ? { count: 1 } : {};
  await store.refreshHostProjects('mac');
  assert.equal(store.hostSupportsSidebarPins('mac'), false);
  store.receiveUpdate('mac', { noProject: { sidebarPins: true } });
  assert.equal(store.hostSupportsSidebarPins('mac'), true);
  store.receiveUpdate('mac', { noProject: {} });
  assert.equal(store.hostSupportsSidebarPins('mac'), false);
});

test('host refusal rolls back optimistic pin changes and local Bot pin migration', async () => {
  const { store } = createConnectedStore([
    {
      id: 'h1',
      name: 'Mac Studio',
      respond: (method) => {
        if (method === 'projects.noProject') return { count: 0, sidebarPins: true };
        if (method === 'projects.list') return [{ path: '/p/a', name: 'A' }];
        if (method === 'sessions.list') {
          return [{ id: 's1', title: 'S1', agentId: 'claude-code', projectPath: '/p/a', status: 'ready', pinnedAt: AT, pinScope: 'project', createdAt: AT, updatedAt: AT }];
        }
        if (method === 'bots.groups') return { pins: {} };
        if (method === 'sessions.pin' || method === 'projects.pin' || method === 'bots.pin') {
          return { __error: 'invalid params' };
        }
        return [];
      },
    },
  ]);

  await flush();
  await flush();

  store.localBotPinnedKeys = ['h1/b1'];

  assert.equal(await store.pinSession('h1/s1', true, 'sidebar'), false);
  assert.equal(store.findSession('h1/s1')?.pinScope, 'project');
  assert.equal(store.findSession('h1/s1')?.pinnedAt, AT);

  assert.equal(await store.pinProject('h1', '/p/a', true, 'sidebar'), false);
  assert.equal(store.hostProjectsByHost['h1'][0].pinnedAt, undefined);
  assert.equal(store.hostProjectsByHost['h1'][0].pinScope, undefined);

  // Bot pin refusal must roll back BOTH host botPinsByHost AND restored localBotPinnedKeys!
  assert.equal(await store.pinBot('h1', 'b1', true, 'sidebar'), false);
  assert.equal(store.botPinsByHost['h1']?.['b1'], undefined);
  assert.deepEqual(store.localBotPinnedKeys, ['h1/b1']);
});

test('archiving clears pin and Undo restores both the item and its previous pin place', async () => {
  const { store, callsByHost } = createConnectedStore([
    {
      id: 'h1',
      name: 'Mac Studio',
      respond: (method) => {
        if (method === 'projects.noProject') return { count: 0, sidebarPins: true };
        if (method === 'sessions.list') {
          return [{ id: 's1', title: 'S1', agentId: 'claude-code', projectPath: '/p/a', status: 'ready', pinnedAt: AT, pinScope: 'sidebar', createdAt: AT, updatedAt: AT }];
        }
        if (method === 'tasks.list') {
          return [{ id: 't1', title: 'T1', workflowId: 'w', workflowName: 'W', projectPath: '/p/a', status: 'running', pinnedAt: AT, pinScope: 'project', createdAt: AT, updatedAt: AT, steps: [] }];
        }
        if (method === 'bots.groups') return { pins: {} };
        return { ok: true };
      },
    },
  ]);

  await flush();
  await flush();
  callsByHost['h1'].length = 0;

  assert.equal(await store.archiveSession('h1/s1'), true);
  assert.equal(store.findSession('h1/s1')?.pinnedAt, undefined);
  assert.equal(store.findSession('h1/s1')?.pinScope, undefined);

  assert.equal(await store.unarchiveSessionRestoringPin('h1/s1', 'sidebar'), true);
  assert.deepEqual(
    callsByHost['h1'].filter((c) => ['sessions.archive', 'sessions.unarchive', 'sessions.pin'].includes(c.method)),
    [
      { method: 'sessions.archive', params: { sessionId: 's1' } },
      { method: 'sessions.unarchive', params: { sessionId: 's1' } },
      { method: 'sessions.pin', params: { sessionId: 's1', pinned: true, scope: 'sidebar' } },
    ],
  );

  callsByHost['h1'].length = 0;
  const prevScope = await store.archiveTaskClearingPin('h1', 't1');
  assert.equal(prevScope, 'project');
  assert.equal(await store.unarchiveTaskRestoringPin('h1', 't1', prevScope), true);
  assert.deepEqual(
    callsByHost['h1'].filter((c) => c.method === 'tasks.update'),
    [
      { method: 'tasks.update', params: { taskId: 't1', archived: true } },
      { method: 'tasks.update', params: { taskId: 't1', archived: false } },
      { method: 'tasks.update', params: { taskId: 't1', pinned: true, pinScope: 'project' } },
    ],
  );
});

test('demoOnly store stays strictly in memory and never touches paired hosts, cache, or preferences on disk', async () => {
  const { store } = createConnectedStore([
    {
      id: 'h-demo',
      name: 'Mac Studio',
      respond: (method) => {
        if (method === 'projects.noProject') return { count: 0, sidebarPins: true };
        if (method === 'projects.list') return [{ path: '/p/a', name: 'A' }];
        if (method === 'bots.groups') return { pins: {} };
        return { ok: true };
      },
    },
  ]);
  await flush();
  await flush();

  store.demoOnly = true;
  store.deviceCache = {
    saveLists: () => { diskWrites.push(['deviceCache.saveLists']); },
    saveThread: () => { diskWrites.push(['deviceCache.saveThread']); },
    remove: () => { diskWrites.push(['deviceCache.remove']); },
  };
  diskWrites = [];

  await store.restoreHosts();
  await store.removeUnreadableHosts();
  store.setHomeProjectLayout('flat');
  store.setHomeProjectStyle('tree');
  store.pickComputer('h-demo');
  store.setThemePreference('dark');
  store.setLanguagePreference('zh-CN');
  store.setHomeNodeFold('host:h-demo', false);
  store.localBotPinnedKeys = ['h-demo/b1'];
  await store.pinBot('h-demo', 'b1', true, 'sidebar');
  await store.pinProject('h-demo', '/p/a', true, 'sidebar');
  await store.removeHost('h-demo');

  assert.deepEqual(diskWrites, []);
});

test('a workflow and its source are peers with independent pins and unpins', async () => {
  const { store, callsByHost } = createConnectedStore([{
    id: 'mac', name: 'Mac', respond(method) {
      if (method === 'projects.noProject') return { sidebarPins: true };
      if (method === 'sessions.list') return [{ id: 's', title: 'Notes', agentId: 'codex', projectPath: '/p',
        status: 'ready', createdAt: AT, updatedAt: AT }];
      if (method === 'tasks.list') return [{ id: 't', title: 'Run', workflowId: 'w', workflowName: 'W',
        from: { sessionId: 's' }, projectPath: '/p', status: 'running', createdAt: AT, updatedAt: AT, steps: [] }];
      return {};
    },
  }]);
  await flush();
  const pins = () => {
    const groups = kit.buildHomeGroups(store.sessions, store.tasks, [], 'mac');
    const rows = groups.running.concat(groups.needsYou, groups.recent);
    assert.equal(rows.length, 2);
    const source = rows.find(n => n.session?.id === 'mac/s');
    const task = rows.find(n => n.task?.id === 't');
    assert.equal(task.task.from.sessionId, 's');
    assert.equal(task.children.some(row => row.session?.id === source.session.id), false);
    return [source.pinScope, task.pinScope];
  };
  assert.deepEqual(pins(), [undefined, undefined]);
  assert.equal(await store.pinSession('mac/s', true, 'sidebar'), true);
  assert.equal(await store.pinTask('mac', 't', true, 'project'), true);
  assert.deepEqual(pins(), ['sidebar', 'project']);
  callsByHost.mac.length = 0;
  assert.equal(await store.pinTask('mac', 't', false), true);
  assert.deepEqual(pins(), ['sidebar', undefined]);
  assert.equal(await store.pinTask('mac', 't', true, 'sidebar'), true);
  assert.equal(await store.pinSession('mac/s', false), true);
  assert.deepEqual(pins(), [undefined, 'sidebar']);
  assert.deepEqual(callsByHost.mac.map(c => c.method), ['tasks.update', 'tasks.update', 'sessions.pin']);
});

test('pinning and unpinning a project keeps its worktreeDefault setting', async () => {
  const { store } = createConnectedStore([{
    id: 'mac',
    name: 'Mac',
    respond(method) {
      if (method === 'projects.noProject') return { sidebarPins: true };
      if (method === 'projects.list') {
        return [{ path: '/p/wt', name: 'WT', isRepository: true, worktreeDefault: 'worktree' }];
      }
      return { ok: true };
    },
  }]);
  await flush();
  await flush();
  assert.equal(store.hostProjectsByHost.mac?.[0]?.worktreeDefault, 'worktree');
  assert.equal(await store.pinProject('mac', '/p/wt', true, 'sidebar'), true);
  assert.equal(store.hostProjectsByHost.mac?.[0]?.worktreeDefault, 'worktree');
  assert.equal(await store.pinProject('mac', '/p/wt', false), true);
  assert.equal(store.hostProjectsByHost.mac?.[0]?.worktreeDefault, 'worktree');
});
