import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as api from '../main/ets/state/RolesProtocol.ts';
import * as editor from '../main/ets/state/RoleEditor.ts';
import * as selection from '../main/ets/state/SessionRoles.ts';
import * as copy from '../main/ets/yuyu/YuyuRoleText.ts';
import { openApp } from './app-store.mjs';

const parts = {
  ...kit, ...api, ...editor, ...selection, ...copy, HostCallError, scaledFont: n => n,
  ...load('theme/HomeNewSessionStrings.ets'), emptyRelaySnapshot: () => ({ rows: [] }),
  attachmentsReady: () => true, NEW_SESSION_DRAFT: 'new', resolveNewWorktree: () => undefined,
};
const settle = () => new Promise(setImmediate);
const user = { title: 'Review', ref: 'review', slug: 'review', origin: { kind: 'user' }, body: 'Read it' };
const plugin = { ...user, title: 'Inspect', slug: 'inspect', ref: 'kit:inspect', origin: { kind: 'plugin', id: 'p', title: 'Kit' } };
function store() {
  return {
    rows: [user, plugin], writes: [], loads: 0, roleDrafts: new Map(), textSizeIndex: 2, agentOptionsByHost: {}, preparedConfigsByKey: {},
    onHostEvent(fn) { this.event = fn; return () => { this.event = null; }; },
    hostConnectionGeneration: () => 1, refreshAgentOptions: async () => true, availableAgents: async () => [],
    hostAgentsByHost: {}, isHostLoadSupported: () => false, loadHostAdminCore: () => {},
    probeHostFiles: async () => true,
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
const manage = (app = store(), hostId = 'mac') =>
  open(load('pages/HostRolesPage.ets', parts).HostRolesPage, { ...props(), store: app, hostId });
const rebuild = page => {
  page.aboutToDisappear();
  return manage(page.store, page.hostId);
};

test('role fields use readable placeholders when creating or editing on a dark surface', async () => {
  for (const action of ['New role', 'Review']) {
    const page = manage();
    page.palette = { ink2: '#dddddd', subtle: '#222222' };
    await settle();
    press(page, action);
    const fields = [...all(page, 'TextInput').slice(0, 2), ...all(page, 'TextArea')];
    assert.equal(fields.length, 3);
    for (const field of fields) assert.deepEqual(field.placeholderColor, [page.palette.ink2]);
    page.aboutToDisappear();
  }
});

test('a rebuilt role editor keeps the original, edits and hints until the user discards', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  all(page, 'TextArea')[0].onChange[0]('My draft');
  page.setHint('model', 'mine');
  page.store.rows = [{ ...user, body: 'Edited elsewhere' }];
  const next = rebuild(page);
  await settle();
  assert.equal(next.draft.body, 'My draft');
  assert.equal(next.draft.suggests.model, 'mine');
  assert.equal(next.source.body, user.body);
  press(next, 'Save');
  await settle();
  assert.match(textOn(next), /Overwrite/);
  assert.deepEqual(page.store.writes, []);
  press(next, 'Cancel');
  next.back();
  press(next, 'Discard');
  assert.equal(rebuild(next).editing, false);
});

test('new and copied roles stay in memory per computer and go away with their computer', async () => {
  const { store: app, disk } = openApp();
  Object.assign(app, store(), { roleDrafts: app.roleDrafts });
  const first = manage(app, 'h1');
  await settle();
  press(first, 'New role');
  all(first, 'TextInput')[0].onChange[0]('My title');
  first.aboutToDisappear();
  const second = manage(app, 'h2');
  await settle();
  assert.equal(second.editing, false);
  press(second, 'Inspect');
  press(second, 'Edit a copy');
  all(second, 'TextInput')[1].onChange[0]('Copy description');
  second.aboutToDisappear();
  assert.equal(manage(app, 'h1').draft.title, 'My title');
  const copyPage = manage(app, 'h2');
  assert.equal(copyPage.draft.description, 'Copy description');
  assert.equal(copyPage.source, null);
  assert.equal(disk.size, 0);
  app.discardHostDrafts('h1');
  assert.equal(manage(app, 'h1').editing, false);
  assert.equal(rebuild(copyPage).draft.description, 'Copy description');
});

test('a save or deletion finishing after a rebuild clears the restored editor', async () => {
  for (const deleting of [false, true]) {
    const page = manage();
    await settle();
    press(page, 'Review');
    all(page, 'TextArea')[0].onChange[0]('Sent');
    const write = Promise.withResolvers();
    page.store.requestHost = async (_, method) => method === 'roles.listEditable' ?
      { roles: [user], rolesDir: '/roles' } : write.promise;
    if (deleting) press(page, 'Delete');
    press(page, deleting ? 'Delete' : 'Save');
    await settle();
    const next = rebuild(page);
    assert.equal(next.busy, true);
    write.resolve(deleting ? {} : { role: { ...user, body: 'Sent' } });
    await settle();
    assert.equal(next.editing, false);
    assert.equal(rebuild(next).editing, false);
  }
});

test('a lost save reply can be reconciled after the role page is rebuilt', async () => {
  const page = manage();
  await settle();
  press(page, 'New role');
  all(page, 'TextInput')[0].onChange[0]('Reader');
  all(page, 'TextArea')[0].onChange[0]('Read now');
  press(page, 'Save');
  await settle();
  page.store.rows.push({ ...user, ...page.store.writes[0][1], ref: 'reader' });
  const next = rebuild(page);
  assert.equal(next.draft.body, 'Read now');
  press(next, 'Save');
  await settle();
  assert.equal(page.store.writes.length, 1);
  assert.equal(next.editing, false);
});

test('a refusal after a rebuild shows the host reason and keeps a 32 KB body for editing', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  const body = '🌐'.repeat(8192);
  all(page, 'TextArea')[0].onChange[0](body);
  const write = Promise.withResolvers();
  page.store.requestHost = async (_, method) => method === 'roles.save' ? write.promise :
    { roles: [user], rolesDir: '/roles' };
  press(page, 'Save');
  await settle();
  const next = rebuild(page);
  write.reject(new HostCallError('invalid_params', 'The file exceeds 32 KB including the title.'));
  await settle();
  assert.match(textOn(next), /The file exceeds 32 KB including the title/);
  assert.equal(next.draft.body, body);
  assert.equal(next.busy, false);
  assert.match(textOn(rebuild(next)), /including the title/);
});

for (const cause of ['offline', 'Request timed out', 'Request cancelled']) {
  test('role writes with no confirmed outcome report uncertainty for ' + cause, async () => {
    const page = manage();
    await settle();
    press(page, 'Review');
    page.strings = { language: 'zh-CN' };
    page.store.requestHost = async (_, method) => {
      if (method === 'roles.listEditable') return { roles: [user], rolesDir: '/roles' };
      throw new Error(cause);
    };
    press(page, '保存');
    await settle();
    assert.match(textOn(page), /没能确认存没存成，修改还在这里。再点一次「保存」，会先和电脑上的核对/);
    press(page, '删除');
    press(page, '删除');
    await settle();
    assert.match(textOn(page), /没能确认是否已删除/);
  });
}

test('an unreadable role reply keeps edits and explains the unknown outcome', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  all(page, 'TextArea')[0].onChange[0]('My changes');
  page.strings = { language: 'zh-CN' };
  const client = new HostSessions('one', 'Mac', async () => {}, () => {});
  page.store.requestHost = async (_, method) => {
    if (method === 'roles.listEditable') return { roles: [user], rolesDir: '/roles' };
    const request = client.wire.request(method);
    const reply = client.call(request);
    client.receive({ type: 'error', id: request.id, error: null });
    return await reply;
  };
  press(page, '保存');
  await settle();
  assert.match(textOn(page), /没能确认存没存成/);
  assert.equal(page.draft.body, 'My changes');
  press(page, '删除');
  press(page, '删除');
  await settle();
  assert.match(textOn(page), /没能确认是否已删除/);
});

test('a refused deletion shows the computer message or the fallback if empty', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  for (const reason of ['Role is locked', '']) {
    page.store.requestHost = async (_, method) => {
      if (method === 'roles.listEditable') return { roles: [user], rolesDir: '/roles' };
      throw new HostCallError('invalid_params', reason);
    };
    press(page, 'Delete');
    press(page, 'Delete');
    await settle();
    assert.match(textOn(page), reason ? /Role is locked/ : /Could not delete/);
    assert.equal(page.editing, true);
  }
});

test('a role filename taken after a refusal requires confirmation before retrying', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  all(page, 'TextInput')[0].onChange[0]('Reader');
  page.store.requestHost = async (_, method, params) => {
    if (method === 'roles.listEditable') return { roles: page.store.rows, rolesDir: '/roles' };
    page.store.writes.push(params);
    const role = { ...user, ...params, ref: params.slug };
    if (page.store.writes.length > 1) return { role };
    page.store.rows.push(role);
    throw new HostCallError('invalid_params', '');
  };
  press(page, 'Save');
  await settle();
  assert.match(textOn(page), /Could not save/);
  const next = rebuild(page);
  all(next, 'TextArea')[0].onChange[0]('Edited again');
  press(next, 'Save');
  await settle();
  assert.equal(page.store.writes.length, 1);
  press(next, 'Use another filename');
  await settle();
  assert.equal(page.store.writes[1].slug, 'reader-2');
  assert.equal(page.store.writes[1].previousSlug, 'review');
  assert.equal(next.editing, false);
});

test('role page retains a failed draft across refreshes and requires deletion confirmation', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  all(page, 'TextArea')[0].onChange[0]('Local instructions');
  press(page, 'Save');
  await settle();
  assert.match(textOn(page), /Could not confirm whether the role was saved/);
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
    hostOnline: () => true, newSessionDraftHost: () => '', newSessionText: () => '', newTiles: [],
    setDraftOptions(_, options) { this.savedOptions = options; },
    restoreAttachments(_, hostId) { this.attachmentHost = hostId; },
    isOfficialDisabled: () => false, defaultProviderView: () => null,
    prepareSession: async () => null, discardSession: async () => {}, setPreparedConfig: async () => {},
    needsSessionAccountPick: () => false, hostConnectionGeneration: () => 1, sessionLoginId: (_, id) => 'login-' + id,
    hostRichAgent: (_, id) => ({ account: { id: 'login-' + id } }), hostAccountGuard: () => () => true,
    hostAgentsByHost: {}, sessionAgentCurrent: () => true, sessionAgentUnavailable: () => false,
    hostSettingsByHost: { mac: {}, studio: {} }, async refreshHostSettings() {},
    sendOnce(_h, _p, _t, _s, send) { return send('req-role-test'); }, sendFailureWords: () => 'Failed',
    async createSession(...params) { this.created = params; return 's'; },
  });
  const page = open(NewSessionPage, { store: app, palette: {}, strings: { language: 'en' } });
  Object.assign(page, { hostId: 'mac', hosts: [{ id: 'mac', connection: 'direct' }], prompt: 'go',
    agents: [{ id: 'pi' }, { id: 'codex~one' }], agentId: 'pi', noProject: true, optionsReady: true });
  return page;
}

test('new session applies role hints as options arrive and sends the manual pick on the prepared path', async () => {
  const page = newSession();
  page.store.rows = [{ ...plugin, suggests: { agent: 'codex', model: 'Large' } }];
  await page.loadRoles();
  page.chooseRole(page.roles[0]);
  assert.equal(page.agentId, 'codex~one');
  assert.equal(page.store.savedOptions?.hostId, 'mac');
  assert.equal(page.store.savedOptions?.accountId, 'login-codex~one');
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

function rolePage(draft, owner = 'alice') {
  const page = newSession();
  Object.assign(page, {
    roleDraft: draft, optionsReady: true, hostId: '', defaultAgentIdFor: () => 'pi',
    prepare() {}, refreshGitSummary() {},
  });
  Object.assign(page.store, {
    workflowOwner: () => owner, projectWorkflow: () => '', draftOptions: () => undefined,
    closeDraftBox() {}, availableAgents: async () => [{ id: 'pi' }, { id: 'codex~one' }],
    listProjects: async () => [], refreshWorkflows() {}, refreshAgentOptions: async () => true, refreshPluginRefs() {},
    refreshHostModelProviders() {}, rows: [{ ...plugin, suggests: { agent: 'codex', model: 'Large' } }],
  });
  return page;
}

async function selectedDraft() {
  const draft = { owner: 'alice' };
  const page = rolePage(draft);
  await page.chooseHost('mac', false);
  await settle();
  assert.equal(page.failed, false);
  page.chooseRole(page.roles[0]);
  page.store.agentOptionsByHost.mac = [{ agentId: page.agentId, config: [
    { id: 'model', category: 'model', value: '1', choices: [{ value: '1', name: 'Small' }, { value: '2', name: 'Large' }] },
  ] }];
  await page.pick('model', '1');
  page.aboutToDisappear();
  return draft;
}

test('rebuilding a new session waits for the current role and keeps the manual model', async () => {
  const draft = await selectedDraft();
  const page = rolePage(draft);
  const pending = Promise.withResolvers();
  page.store.requestHost = () => pending.promise;
  await page.chooseHost('mac', false);
  assert.equal(page.failed, false);
  await page.start();
  assert.equal(page.store.created, undefined);
  pending.reject(new Error('offline'));
  await settle();
  assert.equal(page.roleFailed, true);
  await page.start();
  assert.equal(page.store.created, undefined);
  page.store.requestHost = async () => ({ roles: [{ ...plugin, title: 'Latest' }] });
  await page.loadRoles();
  assert.equal(page.roleLabel(), 'Latest');
  assert.equal(page.agentId, 'codex~one');
  assert.equal(page.selectedRole.hints.model, undefined);
  assert.equal(page.picks.get('model'), '1');
  await page.start();
  assert.equal(page.store.created[8], 'kit:inspect');
});

test('a rebuilt role belongs to one route, account, computer and plugin', async () => {
  for (const change of ['account', 'computer', 'plugin', 'clear']) {
    const draft = await selectedDraft();
    const page = rolePage(draft, change === 'account' ? 'bob' : 'alice');
    if (change === 'computer') page.hosts = [{ id: 'pc', connection: 'direct' }];
    if (change === 'plugin') page.store.rows = [{ ...plugin, origin: { ...plugin.origin, id: 'other' } }];
    await page.chooseHost(page.hosts[0].id, false);
    await settle();
    if (change === 'clear') {
      assert.equal(page.selectedRole?.role.ref, 'kit:inspect');
      page.chooseRole(null);
      page.aboutToDisappear();
      const next = rolePage(draft);
      await next.chooseHost('mac', false);
      await settle();
      assert.equal(next.selectedRole, null);
    }
    assert.equal(page.selectedRole, null, change);
  }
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
  assert.equal(page.store.attachmentHost, 'offline');
  assert.equal(page.selectedRole, null);
  assert.deepEqual(page.roles, []);
});

test('creating with an unqualified plugin role sends the plugin qualifier and survives a same-named personal role', async () => {
  const barePlugin = {
    ref: 'inspect',
    title: 'Inspect',
    description: '',
    suggests: {},
    origin: { kind: 'plugin', id: 'p1', name: 'kit', title: 'Kit' },
  };
  const page = newSession();
  page.store.rows = [barePlugin];
  await page.loadRoles();
  page.chooseRole(page.roles[0]);

  // Even before refreshing roles, sending qualifies the plugin role so a newly added personal role cannot hijack it.
  await page.start();
  assert.equal(page.store.created[8], 'kit:inspect');

  // After a same-named personal role appears on the computer, reloading keeps the plugin role selected.
  page.store.created = undefined;
  page.store.rows = [
    { ref: 'user:inspect', title: 'Personal Inspect', description: '', suggests: {}, origin: { kind: 'user' } },
    { ...barePlugin, ref: 'kit:inspect' },
  ];
  await page.loadRoles();
  assert.equal(page.selectedRole?.role.origin.kind, 'plugin');
  assert.equal(page.selectedRole?.role.ref, 'kit:inspect');
  await page.start();
  assert.equal(page.store.created[8], 'kit:inspect');
});

test('a host error reply without a message falls back to localized save and delete wording', async () => {
  const page = manage();
  await settle();
  press(page, 'Review');
  page.strings = { language: 'zh-CN' };
  const client = new HostSessions('one', 'Mac', async () => {}, () => {});
  let errorPayload = { code: 'invalid_params', message: '' };
  page.store.requestHost = async (_, method) => {
    if (method === 'roles.listEditable') return { roles: [user], rolesDir: '/roles' };
    const request = client.wire.request(method);
    const reply = client.call(request);
    client.receive({ type: 'error', id: request.id, error: errorPayload });
    return await reply;
  };
  press(page, '保存');
  await settle();
  assert.match(textOn(page), /没存成，修改还在这里/);
  assert.ok(!textOn(page).includes('Host request failed'), textOn(page));

  errorPayload = { code: 'internal' };
  press(page, '删除');
  press(page, '删除');
  await settle();
  assert.match(textOn(page), /未能删除这个角色/);
  assert.ok(!textOn(page).includes('Host request failed'), textOn(page));
});
