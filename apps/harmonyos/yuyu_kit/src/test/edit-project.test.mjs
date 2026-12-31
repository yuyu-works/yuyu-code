// Saving a project sends only what was changed on the sheet, and keeps what the computer got meanwhile.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { discoveredRepositories, projectChangedText, projectCheckText, repositoryKey } from '../../../entry/src/main/ets/yuyu/parity/YuyuProjectModel.ts';
import { controls, load, open } from './ets-page.mjs';

const APP = '/code/app';
const FILE = 'a1b2c3d4e5f60718.png';
const PICTURE = { kind: 'image', value: FILE, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
const ROCKET = { kind: 'emoji', value: '\u{1F680}' };
const repo = (name) => ({ path: `${APP}/${name}`, name, source: 'discovered', git: true });

/** The app's own reading of a project, from what a computer answers. */
function read(raw) {
  const wire = new LiveSessions('mac');
  const { id } = wire.listProjects();
  return wire.receive({ type: 'response', id, result: [{ path: APP, name: 'app', ...raw }] }).projects[0];
}

/** The sheet over a computer that has `raw`. What it shows of its icon picker and folder browser is kept. */
function sheet(raw, { fail } = {}) {
  const computer = { raw };
  const sent = [];
  const shown = {};
  const copy = new Proxy({}, { get: (_, key) => String(key) });
  const securityLock = { snapshot: () => ({ locked: false }), lockCount: 0 };
  const accountSession = { sessionGeneration: 1 };
  const { EditProjectSheet } = load('components/EditProjectSheet.ets', {
    ...kit, rpcFailureWords, scaledFont: (size) => size, projectStrings: () => copy, homeNewSessionStrings: () => copy,
    discoveredRepositories, projectChangedText, projectCheckText, repositoryKey, securityLock, accountSession,
    ProjectIconPickerSheet: (props) => { shown.icons = props; }, HostFolderBrowser: (props) => { shown.folders = props; },
  });
  const initial = read(raw);
  const page = open(EditProjectSheet, {
    hostId: 'mac', project: initial, palette: {}, strings: { language: 'zh-CN' },
    store: {
      isHostConnected: () => true, hostById: () => undefined, refreshHostProjects: async () => {},
      hostConnectionGeneration: () => 0, hostPairingKey: () => 'mac', workflowOwner: () => 'owner',
      cardForeground: () => true, hostProjectsByHost: { mac: [initial] },
      projectsLoadedHosts: { mac: true }, homeListReads: {},
      projectFor: () => page.project,
      readHostProject: async () => page.project,
      requestHost: async (_, method, params) => {
        if (fail !== undefined) throw fail;
        if (method === 'projects.rescan') return { path: APP, ...computer.raw };
        sent.push(params);
        return {};
      },
    },
  });
  const press = (label) => controls(page).find((control) => control.label === label).press();
  return {
    page, sent, press,
    /** Something else changes the project, and this phone reads the list again. */
    changeElsewhere: (next) => { computer.raw = next; page.project = read(next); },
    pickIcon: (icon) => { page.iconPickerOpen = true; controls(page); shown.icons.onSaved(icon); },
    addFolder: (path) => { page.folderBrowserOpen = true; controls(page); shown.folders.onPickPath(path); },
    save: async () => { await page.save(); assert.equal(page.errorMessage, ''); return sent.at(-1); },
  };
}

const FULL = { icon: PICTURE, folders: [APP, '/code/docs'], ignoreRepositories: ['old'], repositories: [repo('lib')] };

test('removing a project waits for the refreshed list', () => {
  const { page } = sheet(FULL);
  page.store.homeListReads['mac/projects'] = 'reading';
  assert.match(page.removalHint(), /核对项目列表/);
});

test('a project edit keeps changes received while reading the folder list', async () => {
  const { store } = openApp();
  const edit = sheet({ folders: [APP] });
  const requests = [];
  const client = new HostSessions('h1', 'Mac', async raw => requests.push(JSON.parse(raw)),
    update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  const project = { path: APP, name: 'app', folders: [APP] };
  store.hostProjectsByHost = { h1: [project] };
  store.projectsLoadedHosts = { h1: true };
  const change = folder => client.receive({ type: 'event', event: {
    type: 'projects.changed', projects: [{ ...project, folders: [APP, folder] }],
  } });
  let canSend;
  Object.assign(edit.page.store, {
    readHostProject: (_, path) => store.readHostProject('h1', path),
    projectFor: (_, path) => store.projectFor('h1', path),
    hostConnectionGeneration: () => store.hostConnectionGeneration('h1'),
    requestHost: async (_, method, params, start, current) => {
      edit.sent.push(params);
      canSend = current;
    },
  });
  edit.addFolder('/mobile');
  const saving = edit.save();
  change('/computer');
  client.receive({ type: 'response', id: requests[0].id, result: [project] });
  assert.deepEqual((await saving).folders, [APP, '/computer', '/mobile']);
  assert.equal(canSend(), true);
  change('/new');
  assert.equal(canSend(), false);
  client.close();
});

test('a new name goes out alone, also without a rescan', async () => {
  for (const raw of [{}, FULL]) {
    const edit = sheet(raw);
    edit.page.nameDraft = 'New';
    assert.deepEqual(await edit.save(), { path: APP, name: 'New' });
  }
  const cleared = sheet({ name: 'Mine', customName: true });
  cleared.page.nameDraft = ' ';
  assert.deepEqual(await cleared.save(), { path: APP, name: null });
});

test('what changed on the computer while the sheet is open is no change of the user', async () => {
  const edit = sheet({ name: 'Mine', customName: true });
  edit.changeElsewhere({ ...FULL, name: 'Theirs', customName: true });
  assert.equal(edit.page.isDirty(), false);
  edit.pickIcon(ROCKET);
  assert.equal(edit.page.isDirty(), true);
  assert.deepEqual(await edit.save(), { path: APP, icon: ROCKET });

  const named = sheet(FULL);
  named.changeElsewhere({});
  named.page.nameDraft = 'New';
  assert.deepEqual(await named.save(), { path: APP, name: 'New' });
});

test('an icon is sent once picked or cleared, a picture as its reference', async () => {
  const picked = sheet({});
  picked.pickIcon(PICTURE);
  assert.deepEqual(await picked.save(), { path: APP, icon: { kind: 'image', value: FILE } });
  const cleared = sheet(FULL);
  cleared.pickIcon(undefined);
  assert.deepEqual(await cleared.save(), { path: APP, icon: null });
  // Cleared here while the computer dropped it too: still what the user asked for.
  cleared.changeElsewhere({});
  assert.deepEqual(await cleared.save(), { path: APP, icon: null });
});

test('added and removed folders keep the ones added elsewhere', async () => {
  const first = sheet({});
  first.addFolder('/code/site');
  assert.deepEqual(await first.save(), { path: APP, folders: [APP, '/code/site'] });

  const edit = sheet(FULL);
  edit.page.removeExtraFolder('/code/docs');
  edit.addFolder('/code/site');
  edit.changeElsewhere({ ...FULL, folders: [APP, '/code/docs', '/code/theirs'] });
  assert.deepEqual(await edit.save(), { path: APP, folders: [APP, '/code/theirs', '/code/site'] });
});

test('ignoring and restoring keep the rest of the list, with and without a rescan', async () => {
  const edit = sheet(FULL);
  edit.press('ignoreAction');
  assert.deepEqual(await edit.save(), { path: APP, ignoreRepositories: ['old', 'lib'] });
  edit.changeElsewhere({ ...FULL, ignoreRepositories: ['old', 'theirs'] });
  assert.deepEqual(await edit.save(), { path: APP, ignoreRepositories: ['old', 'theirs', 'lib'] });

  const scanned = sheet(FULL);
  scanned.press('ignoreAction');
  scanned.changeElsewhere({ ...FULL, ignoreRepositories: ['old', 'theirs'] });
  await scanned.page.rescan();
  scanned.page.restoreIgnoredRepo('old');
  assert.deepEqual(await scanned.save(), { path: APP, ignoreRepositories: ['theirs', 'lib'] });
});

test('a list that cannot be read is not replaced', async () => {
  const edit = sheet(FULL);
  edit.press('ignoreAction');
  edit.page.store.readHostProject = async () => { throw new Error('host_restarted'); };
  await edit.page.save();
  assert.deepEqual(edit.sent, []);
  assert.match(edit.page.errorMessage, /连接已断开/);
});

test('a lost connection is told in words', async () => {
  const edit = sheet({}, { fail: new Error('host_restarted') });
  edit.page.nameDraft = 'New';
  await edit.page.save();
  assert.match(edit.page.errorMessage, /连接已断开/);
});
