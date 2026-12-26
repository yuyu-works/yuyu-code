import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import * as api from '../main/ets/state/RolesProtocol.ts';
import * as editor from '../main/ets/state/RoleEditor.ts';
import * as selection from '../main/ets/state/SessionRoles.ts';
import * as copy from '../main/ets/yuyu/YuyuRoleText.ts';

const parts = {
  ...kit, ...api, ...editor, ...selection, ...copy, scaledFont: n => n,
  ...load('theme/HomeNewSessionStrings.ets'), emptyRelaySnapshot: () => ({ rows: [] }),
  attachmentsReady: () => true, NEW_SESSION_DRAFT: 'new', resolveNewWorktree: () => undefined,
};
const settle = () => new Promise(setImmediate);
const user = { title: 'Review', ref: 'review', slug: 'review', origin: { kind: 'user' }, body: 'Read it' };
const plugin = { ...user, title: 'Inspect', slug: 'inspect', ref: 'kit:inspect', origin: { kind: 'plugin', id: 'p', title: 'Kit' } };
function store() {
  return {
    rows: [user, plugin], writes: [], loads: 0, textSizeIndex: 2, agentOptionsByHost: {}, preparedConfigsByKey: {},
    onHostEvent(fn) { this.event = fn; return () => { this.event = null; }; },
    hostConnectionGeneration: () => 1, refreshAgentOptions: async () => {}, availableAgents: async () => [],
    hostAgentsByHost: {}, isHostLoadSupported: () => false, loadHostAdminCore: () => {},
    async requestHost(host, method, params) {
      if (method.startsWith('roles.list')) {
        this.loads++;
        return { roles: this.rows, rolesDir: '/roles' };
      }
      this.writes.push([method, params]);
      throw new Error('offline');
    },
  };
}
const props = () => ({ hostId: 'mac', roleConnection: 1, palette: {}, strings: { language: 'en', retry: 'Retry' }, store: store() });
const press = (page, word) => {
  const control = controls(page).findLast(c => c.label.includes(word));
  assert.ok(control, 'Missing control ' + word);
  control.press();
};
const manage = () => open(load('pages/HostRolesPage.ets', parts).HostRolesPage, props());

test('role page retains a failed draft across refreshes and requires deletion confirmation', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  all(page, 'TextArea')[0].onChange[0]('Local instructions');
  press(page, 'Save');
  await settle();
  assert.match(textOn(page), /Could not save/);
  page.store.rows = [{ ...user, body: 'Updated' }];
  page.store.event('mac', { type: 'plugins.changed' });
  await settle();
  page.roleConnection++;
  textOn(page);
  await settle();
  assert.equal(page.store.loads, 4);
  assert.equal(page.store.writes.length, 1);
  assert.equal(page.draft.body, 'Local instructions');
  press(page, 'Save');
  await settle();
  assert.equal(page.store.writes.length, 1);
  press(page, 'View latest');
  assert.equal(page.draft.body, 'Updated');
  press(page, 'Delete');
  assert.equal(page.store.writes.length, 1);
  press(page, 'Delete');
  await settle();
  assert.deepEqual(page.store.writes.at(-1), ['roles.delete', { slug: 'review' }]);
  page.aboutToDisappear();
  assert.equal(page.store.event, null);
});

test('role page shows the current plugin copy and uses the selected language', async () => {
  const page = manage();
  await settle();
  page.store.rows = [{ ...plugin, title: 'Changed', body: 'New text' }];
  page.store.event('mac', { type: 'plugins.changed' });
  await settle();
  page.strings = { language: 'zh-CN' };
  press(page, 'Changed');
  assert.equal(controls(page).some(c => /保存|删除/.test(c.label)), false);
  press(page, '复制');
  assert.equal(page.draft.body, 'New text');
  assert.match(textOn(page), /保存/);
});

test('computer role entry distinguishes missing methods from connection failures', async () => {
  const { HostViewPage } = load('pages/HostViewPage.ets', parts);
  for (const [error, shown] of [[new HostCallError('unknown_method', ''), false], [new Error('offline'), true]]) {
    const p = props();
    p.store.requestHost = async () => { throw error; };
    const page = open(HostViewPage, p);
    await settle();
    assert.equal(page.rolesAvailable, shown);
  }
});

function newSession() {
  const { NewSessionPage } = load('pages/NewSessionPage.ets', parts);
  const app = Object.assign(store(), {
    newSessionDraftHost: () => '', newSessionText: () => '', newTiles: [],
    isOfficialDisabled: () => false, defaultProviderView: () => null,
    prepareSession: async () => null, discardSession: async () => {}, setPreparedConfig: async () => {},
    hostSettingsByHost: {}, async createSession(...params) { this.created = params; return 's'; },
  });
  const page = open(NewSessionPage, { store: app, palette: {}, strings: { language: 'en' } });
  Object.assign(page, { hostId: 'mac', hosts: [{ id: 'mac', connection: 'direct' }], prompt: 'go',
    agents: [{ id: 'pi' }, { id: 'codex~one' }], agentId: 'pi', noProject: true });
  return page;
}

test('new session applies role hints as options arrive and sends the manual pick on the prepared path', async () => {
  const page = newSession();
  page.store.rows = [{ ...plugin, suggests: { agent: 'codex', model: 'Large' } }];
  await page.loadRoles();
  page.chooseRole(page.roles[0]);
  assert.equal(page.agentId, 'codex~one');
  const choices = [{ value: '1', name: 'Small' }, { value: '2', name: 'Large' }];
  const config = [{ id: 'model', category: 'model', value: '1', choices }];
  page.store.agentOptionsByHost.mac = [{ agentId: page.agentId, config }];
  assert.equal(page.effectiveConfig()[0].value, '2');
  await page.pick('model', '1');
  page.preparedId = 'prepared';
  page.store.preparedConfigsByKey['mac/prepared'] = [{ ...config[0], value: '2' }];
  await page.start();
  assert.equal(page.store.created[8], 'kit:inspect');
  assert.equal(page.store.created[5], 'prepared');
  assert.deepEqual(page.store.created[3], { model: '1' });
});

test('late role lists cannot restore a selection from another computer or an older refresh', async () => {
  const page = newSession();
  await page.loadRoles();
  page.chooseRole(page.roles[0]);
  const pending = Promise.withResolvers();
  page.store.requestHost = () => pending.promise;
  const late = page.loadRoles();
  page.store.requestHost = async () => ({ roles: [] });
  await page.loadRoles();
  pending.resolve({ roles: [user] });
  await late;
  assert.equal(page.selectedRole, null);
  assert.deepEqual(page.roles, []);
  page.store.requestHost = async () => { throw new HostCallError('unknown_method', ''); };
  await page.loadRoles();
  assert.equal(page.roleLabel(), '');
});

test('the role picker uses the refreshed entry and can remove the selection', () => {
  const { NewSessionAgentBlock, NewSessionAgentSheet } = load('components/NewSessionBlocks.ets', parts);
  let selected;
  const block = open(NewSessionAgentBlock, {
    palette: {}, rows: [], roleLabel: 'Choose role', onOpenAllSheet: () => { selected = 'opened'; },
  });
  press(block, 'Choose role');
  assert.equal(selected, 'opened');
  const sheet = open(NewSessionAgentSheet, {
    ...props(), roles: [user], onRole: role => { selected = role; },
  });
  press(sheet, 'Review');
  assert.equal(selected.ref, 'review');
  sheet.roles = [{ ...user, title: 'Latest' }];
  sheet.roleRef = 'review';
  press(sheet, 'Latest');
  assert.equal(selected.title, 'Latest');
  press(sheet, 'No role');
  assert.equal(selected, null);
});

test('role session releases the preparation only after a successful non-adopted start', async () => {
  const page = newSession();
  await page.loadRoles();
  page.chooseRole(page.roles[0]);
  const discarded = [];
  page.store.discardSession = async (...args) => discarded.push(args);
  page.preparedId = 'unused';
  page.store.preparedConfigsByKey['mac/unused'] = [];
  const create = page.store.createSession;
  page.store.createSession = async () => { throw new Error('offline'); };
  await page.start();
  assert.deepEqual(discarded, []);
  page.store.createSession = create;
  await page.start();
  assert.deepEqual(discarded, [['mac', 'unused']]);
});

test('role drafts edited during a save stay open, and Back must confirm before discarding', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  const write = Promise.withResolvers();
  page.store.requestHost = async (host, method) => method === 'roles.save' ? write.promise :
    { roles: [user], rolesDir: '/roles' };
  const type = all(page, 'TextArea')[0].onChange[0];
  type('Sent');
  press(page, 'Save');
  await settle();
  type('Newer');
  write.resolve({ role: { ...user, body: 'Sent' } });
  await settle();
  assert.equal(page.editing, true);
  assert.equal(page.draft.body, 'Newer');
  page.back();
  press(page, 'Cancel');
  assert.equal(page.draft.body, 'Newer');
  page.back();
  press(page, 'Discard');
  assert.equal(page.editing, false);
});

test('changing computers clears the role before the next computer responds', async () => {
  const page = newSession();
  await page.loadRoles();
  page.chooseRole(page.roles[0]);
  assert.equal(page.selectedRole.role.ref, 'review');
  await page.chooseHost('offline', true);
  assert.equal(page.selectedRole, null);
  assert.deepEqual(page.roles, []);
});
