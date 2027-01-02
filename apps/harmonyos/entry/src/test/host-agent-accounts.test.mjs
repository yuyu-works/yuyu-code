import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '@yuyu/kit';
import { all, load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import * as rolesProtocol from '../main/ets/state/RolesProtocol.ts';
import * as sessionRoles from '../main/ets/state/SessionRoles.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';
import { launch } from './external-arrival.mjs';

const { AdaptiveShellLayout } = load('components/AdaptiveShellLayout.ets', kit);
const { NewSessionPage } = load('pages/NewSessionPage.ets', {
  ...kit, ...rolesProtocol, ...sessionRoles, personalAgentCopy,
  homeNewSessionStrings: () => ({}), attachmentsReady, ATTACHMENT_COUNT: 20, NEW_SESSION_DRAFT: 'new-session',
});
const account = (id) => ({
  id, name: 'Work', state: 'ready', registered: true, isDefault: id === 'codex',
  account: { id, label: 'Work', email: 'very-long-name-for-testing-only@example.invalid' },
});
const [A, B, C] = ['codex', 'codex~b', 'codex~c'];
const turn = () => new Promise(setImmediate);

async function paired(system = {}) {
  const { store } = openApp(new Map(), system);
  const mac = {
    settings: { general: { defaultAgent: A }, disabledAgents: ['other'], agentOrder: [A, B, C] },
    agents: [A, B, C].map(account), roles: [], projects: [{ path: '/project', name: 'Project' }], calls: [], store,
  };
  const client = new HostSessions('h1', 'Mac', async (raw, upload, response, canSend) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'sessions.create' && mac.queue) {
      mac.queued = canSend(false, false);
      await mac.queue;
      mac.canReplay = canSend(true, false);
      if (!canSend(false, true)) throw new Error('stale');
    }
    mac.calls.push([method, params]);
    const reply = result => client.receive({ id, type: 'response', result: structuredClone(result) });
    if (method === 'settings.get') {
      if (mac.settingsError) return client.receive({ id, type: 'error', error: { code: mac.settingsError, message: 'read' } });
      const saved = structuredClone(mac.settings);
      await mac.wait;
      return reply(saved);
    }
    if (method === 'agents.list') {
      if (mac.failList) return client.receive({ id, type: 'error', error: { code: 'failed', message: 'offline' } });
      const agents = mac.agents.map(a => ({ ...a, disabled: mac.settings.disabledAgents.includes(a.id) }));
      const wait = mac.waitList;
      mac.waitList = undefined;
      if (wait) await wait;
      return reply(agents);
    }
    if (method === 'settings.update') {
      if (!mac.refuse) Object.assign(mac.settings, params.patch);
      return reply(mac.settings);
    }
    if (method === 'settings.removeAgent') {
      mac.agents = mac.agents.filter(a => a.id !== params.agentId);
      mac.settings.disabledAgents = mac.settings.disabledAgents.filter(id => id !== params.agentId);
      if (mac.settings.general.defaultAgent === params.agentId) mac.settings.general.defaultAgent = null;
      if (mac.dropRefresh) mac.failList = true;
      return reply(null);
    }
    if (method === 'roles.list') return reply({ roles: mac.roles });
    if (method === 'projects.list') return reply(mac.projects);
    if (method === 'sessions.prepare' || method === 'sessions.create') {
      if (method === 'sessions.prepare' && mac.starting) {
        client.receive({ type: 'agent.status', status: { ...account(params.agentId), state: 'starting' } });
        mac.starting();
      }
      return reply({ id: 'held-' + params.agentId, agentId: params.agentId, status: 'ready', projectPath: '/project' });
    }
    return reply(null);
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  mac.push = () => client.receive({ type: 'settings.changed', settings: structuredClone(mac.settings) });
  mac.writes = () => mac.calls.filter(([m]) => m === 'settings.update' || m === 'settings.removeAgent');
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');
  return mac;
}

function composer(store) {
  return Object.assign(new NewSessionPage.struct(), {
    store, hostId: 'h1', hosts: store.hosts, hostOnline: true, visible: true, strings: { language: 'en' },
    agents: store.hostAgentsByHost.h1, prompt: 'Test', noProject: true, optionsReady: true,
  });
}

test('changing the default reaches ordinary prepare and create without reusing A', async () => {
  const mac = await paired();
  const { store } = mac;
  const page = composer(store);
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.preparedId, 'held-' + A);
  assert.deepEqual(mac.writes(), []);
  await store.setHostDefaultAgent('h1', B);
  assert.deepEqual(mac.writes(), [['settings.update', { patch: { general: { defaultAgent: B } } }]]);
  assert.deepEqual(store.hostSettingsByHost.h1.agentOrder, [A, B, C]);
  page.syncAgentsFromStore();
  await turn();
  await page.start();
  assert.deepEqual(mac.calls.filter(([m]) => m === 'sessions.prepare' || m === 'sessions.create')
    .map(([m, p]) => [m, p.agentId, p.preparedId]), [
    ['sessions.prepare', A, undefined], ['sessions.prepare', B, undefined], ['sessions.create', B, 'held-' + B],
  ]);
  assert.equal(page.failed, false);
});

test('late settings replace an automatic selection, never an explicit choice or draft', async () => {
  const mac = await paired();
  const { store } = mac;
  let release;
  mac.wait = new Promise(resolve => { release = resolve; });
  const oldRead = store.refreshHostSettings('h1');
  const page = composer(store);
  page.agentId = A;
  const explicit = composer(store);
  explicit.agentId = A;
  await explicit.chooseAgent(A);
  mac.settings.general.defaultAgent = B;
  mac.push();
  release();
  await oldRead;
  assert.equal(store.defaultStartAgentForHost('h1').id, B);
  page.syncAgentsFromStore();
  assert.equal(page.agentId, B);
  explicit.syncAgentsFromStore();
  assert.equal(explicit.agentId, A);
  const draft = composer(store);
  store.draftOptions = () => ({ hostId: 'h1', agentId: A, accountId: A });
  draft.restoreOptions();
  draft.syncAgentsFromStore();
  assert.equal(draft.agentId, A);
  await explicit.start();
  await draft.start();
  assert.deepEqual(mac.calls.filter(([m]) => m === 'sessions.create').map(([, p]) => p.agentId), [A, A]);
});

test('unavailable and unsupported defaults are never labelled or written', async () => {
  const mac = await paired();
  const { store } = mac;
  mac.settings.general.defaultAgent = B;
  mac.push();
  for (const issue of [{ signIn: 'required' }, { credentialExpired: true }, { registered: false },
    { hidden: true }, { state: 'failed' }, { subscription: { stopped: { at: 1 } } }]) {
    mac.agents[1] = { ...account(B), ...issue };
    await store.refreshHostAgents('h1');
    assert.equal(store.configuredStartAgentId('h1'), '');
    assert.equal(store.defaultStartAgentForHost('h1').id, A);
    await assert.rejects(store.setHostDefaultAgent('h1', B));
  }
  mac.agents[1] = account(B);
  await store.refreshHostAgents('h1');
  mac.settings.general = {};
  mac.push();
  await assert.rejects(store.setHostDefaultAgent('h1', B));
  assert.deepEqual(mac.writes(), []);
  mac.settings.general.defaultAgent = null;
  mac.push();
  assert.equal(store.configuredStartAgentId('h1'), '');
  assert.equal(store.defaultStartAgentForHost('h1').id, A);
  mac.refuse = true;
  await assert.rejects(store.setHostDefaultAgent('h1', B));
  mac.refuse = false;
  await store.setHostDefaultAgent('h1', B);
  await store.setHostDefaultAgent('h1', '');
  assert.equal(mac.settings.general.defaultAgent, null);
});

test('one registration changes at a time, including the base account and the last one', async () => {
  const mac = await paired();
  const { store } = mac;
  mac.settings.general.defaultAgent = B;
  mac.push();
  await store.setHostAgentEnabled('h1', C, false);
  assert.deepEqual(mac.writes().at(-1), ['settings.update', {
    patch: { disabledAgents: ['other', C] }, disabledAgentIds: [C],
  }]);
  assert.deepEqual(mac.settings.disabledAgents, ['other', C]);
  await store.setHostAgentEnabled('h1', C, true);
  assert.deepEqual(mac.writes().at(-1), ['settings.update', {
    patch: { disabledAgents: ['other'] }, disabledAgentIds: [C],
  }]);
  assert.deepEqual(mac.settings.disabledAgents, ['other']);
  await store.removeHostAgent('h1', C);
  assert.deepEqual(mac.writes().at(-1), ['settings.removeAgent', { agentId: C, trash: false }]);
  assert.equal(store.defaultStartAgentForHost('h1').id, B);
  await store.removeHostAgent('h1', A);
  assert.deepEqual(mac.writes().at(-1), ['settings.removeAgent', { agentId: A, trash: false }]);
  await store.setHostAgentEnabled('h1', B, false);
  assert.equal(store.configuredStartAgentId('h1'), '');
  assert.equal(store.defaultStartAgentForHost('h1'), undefined);
  await store.setHostAgentEnabled('h1', B, true);
  assert.equal(store.configuredStartAgentId('h1'), B);
  await store.setHostAgentEnabled('h1', B, false);
  await store.removeHostAgent('h1', B);
  assert.equal(store.hostSettingsByHost.h1.general.defaultAgent, '');
  assert.equal(store.defaultStartAgentForHost('h1'), undefined);
  assert.deepEqual(mac.settings.disabledAgents, ['other']);
});

test('confirmation expires on navigation, reconnection or sign-in change and rejects repeated taps', async () => {
  const mac = await paired();
  const { store } = mac;
  let shown = 'h1';
  const guard = store.hostAccountGuard('h1', C, () => shown === 'h1');
  shown = 'h2';
  await assert.rejects(store.removeHostAgent('h1', C, guard));
  shown = 'h1';
  const changed = store.hostAccountGuard('h1', C, () => true);
  mac.agents.reverse();
  mac.agents[0].account.id = 'replacement';
  await assert.rejects(store.removeHostAgent('h1', C, changed));
  mac.agents[0] = account(C);
  await store.refreshHostAgents('h1');
  const oldConnection = store.hostAccountGuard('h1', C, () => true);
  store.connections.get('h1').connectionGeneration = 2;
  await assert.rejects(store.removeHostAgent('h1', C, oldConnection));
  let release;
  mac.wait = new Promise(resolve => { release = resolve; });
  const first = store.setHostAgentEnabled('h1', C, false);
  await assert.rejects(store.setHostAgentEnabled('h1', C, false));
  store.hostOnline = () => false;
  release();
  await assert.rejects(first);
  assert.deepEqual(mac.writes(), []);
  store.hostOnline = () => true;
  mac.dropRefresh = true;
  await assert.rejects(store.removeHostAgent('h1', C));
  assert.equal(mac.writes().length, 1);
});

test('a cold composer waits for settings and a queued create checks its selection again', async () => {
  const mac = await paired();
  const { store } = mac;
  store.hostSettingsByHost = {};
  mac.settings.general.defaultAgent = B;
  let release;
  mac.wait = new Promise(resolve => { release = resolve; });
  Object.assign(store, {
    listProjects: async () => [], refreshHostModelProviders() {}, refreshWorkflows() {}, refreshAgentOptions: async () => true,
    restoreAttachments() {}, refreshPluginRefs() {}, workflowOwner: () => 'user', projectWorkflow: () => '',
  });
  const page = composer(store);
  Object.assign(page, { loadRoles() {}, refreshGitSummary() {} });
  const opening = page.chooseHost('h1', false);
  await turn();
  await page.start();
  assert.equal(mac.calls.some(([m]) => m === 'sessions.prepare' || m === 'sessions.create'), false);
  release();
  await opening;
  await turn();
  assert.equal(page.preparedId, 'held-' + B);
  const client = store.clients.get('h1');
  const call = client.call.bind(client);
  let allowed;
  client.call = (req, timeout, verify, replay) => {
    if (req.method === 'sessions.create') {
      mac.settings.general.defaultAgent = A;
      mac.push();
      allowed = verify();
      throw new Error('stale');
    }
    return call(req, timeout, verify, replay);
  };
  await page.start();
  assert.equal(allowed, false);
  assert.equal(page.failed, true);
  assert.equal(mac.calls.some(([m]) => m === 'sessions.create'), false);
});

test('general settings offers only eligible accounts and rechecks the page before writing', async () => {
  const mac = await paired();
  const { store } = mac;
  mac.agents[0].signIn = 'expired';
  mac.agents[2].subscription = { stopped: { at: 5 } };
  await store.refreshHostAgents('h1');
  const { HostGeneralSettingsPage } = load('pages/HostGeneralSettingsPage.ets', kit);
  const page = Object.assign(new HostGeneralSettingsPage.struct(), { store, hostId: 'h1', fresh: true });
  assert.deepEqual(page.enabledAgents().map(a => a.id), [B]);
  const wait = Promise.withResolvers();
  mac.wait = wait.promise;
  const save = page.saveDefault(B);
  page.hostId = 'h2';
  wait.resolve();
  await assert.rejects(save);
  assert.deepEqual(mac.writes(), []);
  page.hostId = 'h1';
  await page.saveDefault(B);
  assert.equal(store.configuredStartAgentId('h1'), B);
});

test('preparing a starting default keeps its account through create', async () => {
  const mac = await paired();
  const page = composer(mac.store);
  await mac.store.setHostDefaultAgent('h1', B);
  mac.starting = () => page.syncAgentsFromStore();
  page.syncAgentsFromStore();
  await turn();
  assert.equal(mac.store.hostRichAgent('h1', B).state, 'starting');
  assert.equal(page.agentId, B);
  await page.start();
  assert.deepEqual(mac.calls.filter(([m]) => m.startsWith('sessions.')).map(([m, p]) => [m, p.agentId, p.preparedId]),
    [['sessions.prepare', B, undefined], ['sessions.create', B, 'held-' + B]]);
});

test('a registration changing its running directory invalidates the pending removal', async () => {
  const mac = await paired();
  mac.agents[1].configDir = { runs: '/test/one', active: null, created: true };
  await mac.store.refreshHostAgents('h1');
  const current = mac.store.hostAccountGuard('h1', B, () => true);
  mac.agents[1].configDir.runs = '/test/two';
  await assert.rejects(mac.store.removeHostAgent('h1', B, current));
  assert.deepEqual(mac.writes(), []);
});

test('picking a custom model locks its account before a default push and on draft restore', async () => {
  const mac = await paired();
  const { store } = mac;
  const provider = { providerId: 'custom', model: 'small' };
  store.providerForHost = () => ({ id: 'custom' });
  store.setAgentDefaultProvider = async () => {};
  const page = composer(store);
  store.setDraft(store.newSessionDraftId, page.prompt);
  page.agentId = A;
  page.handlePickProvider(provider);
  await turn();
  mac.settings.general.defaultAgent = B;
  mac.push();
  page.syncAgentsFromStore();
  assert.equal(page.agentId, A);
  assert.deepEqual(page.providerArgForStart(), provider);
  page.keepOptions();
  const restored = composer(store);
  restored.restoreOptions();
  restored.syncAgentsFromStore();
  assert.equal(restored.agentId, A);
  assert.deepEqual(restored.providerArgForStart(), provider);
  await restored.start();
  const created = mac.calls.filter(([m]) => m === 'sessions.create').at(-1)[1];
  assert.equal(created.agentId, A);
  assert.deepEqual(created.provider, provider);
});

for (const action of ['disable', 'remove']) {
  test('restoring an explicit draft after ' + action + ' requires a new account choice', async () => {
    const mac = await paired();
    const { store } = mac;
    const original = composer(store);
    store.setDraft(store.newSessionDraftId, original.prompt);
    await original.chooseAgent(B);
    original.keepOptions();
    if (action === 'disable') await store.setHostAgentEnabled('h1', B, false);
    else await store.removeHostAgent('h1', B);
    const restored = composer(store);
    restored.restoreOptions();
    const start = mac.calls.length;
    restored.syncAgentsFromStore();
    await turn();
    await restored.start();
    assert.deepEqual(mac.calls.slice(start).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
    assert.equal(restored.agentId, B);
    restored.keepOptions();
    assert.equal(store.draftOptions(store.newSessionDraftId).agentId, B);
    assert.equal(restored.prompt, 'Test');
    await restored.chooseAgent(A);
    await turn();
    await restored.start();
    assert.deepEqual(mac.calls.slice(start).filter(([m]) => m === 'sessions.create').map(([, p]) => p.agentId), [A]);
  });
}

test('the account prompt observes readiness even when the first render is still loading', () => {
  // The page harness strips decorators and redraws everything. On the device, short-circuiting
  // on a plain false field leaves the prompt without any observable dependency.
  const source = readFileSync(new URL('../main/ets/pages/NewSessionPage.ets', import.meta.url), 'utf8');
  assert.match(source, /@State\s+(?:private\s+)?optionsReady\b/);
});

test('a removal on the computer invalidates a picked account before a pending list returns', async () => {
  const mac = await paired();
  const { store } = mac;
  const page = composer(store);
  await page.chooseAgent(B);
  await turn();
  assert.equal(page.preparedId, 'held-' + B);
  const pending = Promise.withResolvers();
  mac.waitList = pending.promise;
  const stale = store.refreshHostAgents('h1');
  await turn();
  assert.equal(mac.waitList, undefined);
  const client = store.clients.get('h1');
  client.receive({ type: 'agent.removed', agentId: B });
  assert.equal(page.accountUnavailable(), true);
  client.receive({ type: 'agent.status', status: account(B) });
  pending.resolve();
  await stale;
  page.syncAgentsFromStore();
  const before = mac.calls.length;
  await page.prepare();
  await page.start();
  assert.equal(page.accountUnavailable(), true);
  assert.equal(page.preparedId, '');
  assert.equal(page.prompt, 'Test');
  assert.deepEqual(mac.calls.slice(before).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
  assert.deepEqual(store.hostRichAgentsByHost.h1.map(a => a.id), [A, C]);
});

test('last removal with a failed list cannot reuse a prepared session', async () => {
  const mac = await paired();
  const { store } = mac;
  mac.agents = [account(A)];
  await store.refreshHostAgents('h1');
  const page = composer(store);
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.preparedId, 'held-' + A);
  const release = Promise.withResolvers();
  mac.waitList = release.promise;
  const old = store.refreshHostAgents('h1');
  await turn();
  mac.dropRefresh = true;
  await assert.rejects(store.removeHostAgent('h1', A));
  release.resolve();
  await old;
  store.clients.get('h1').receive({ type: 'agent.status', status: account(A) });
  const start = mac.calls.length;
  await page.start();
  assert.deepEqual(mac.calls.slice(start).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
  assert.equal(store.sessionAgentCurrent('h1', A, true), false);
  assert.equal(page.prompt, 'Test');
  assert.equal(page.preparedId, '');
  assert.equal(store.defaultStartAgentForHost('h1'), undefined);
  mac.failList = false;
  await store.refreshHostAgents('h1');
  assert.equal(store.sessionAgentCurrent('h1', A, true), false);
  mac.agents = [account(B)];
  await store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.preparedId, 'held-' + B);
});

test('account removal and sharing events invalidate only their own pending reads', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const reply = (request, result) => wire.receive({ type: 'response', id: request.id, result });
  const removal = wire.removeAgent(B, false);
  const oldList = wire.listAgents();
  const oldShare = wire.refreshSharing();
  assert.equal(reply(removal, null).removedAgentId, B);

  const currentList = wire.listAgents();
  wire.receive({ type: 'agent.removed', agentId: B });
  const replacement = account(A);
  replacement.account.id = 'replacement';
  wire.receive({ type: 'agent.status', status: replacement });
  wire.receive({ type: 'sharing.changed', status: { kettu: { offered: false }, published: [] } });

  assert.deepEqual(reply(oldList, [account(B)]), { ack: { requestId: oldList.id, method: 'agents.list' } });
  const late = reply(oldShare, { kettu: { offered: true }, published: [] });
  assert.equal(late.ack.requestId, oldShare.id);
  assert.equal(late.sharingStatus, undefined);
  assert.equal(late.publishedMarks, undefined);
  assert.equal(reply(currentList, [account(A)]).richAgents[0].account.id, 'replacement');
});

test('an automatic draft follows the new default and another host does not inherit a choice', async () => {
  const mac = await paired();
  const { store } = mac;
  const page = composer(store);
  store.setDraft(store.newSessionDraftId, page.prompt);
  page.syncAgentsFromStore();
  page.keepOptions();
  mac.settings.general.defaultAgent = B;
  mac.push();
  const restored = composer(store);
  restored.restoreOptions();
  restored.syncAgentsFromStore();
  assert.equal(restored.agentId, B);
  await restored.chooseAgent(B);
  assert.equal(store.draftOptions(store.newSessionDraftId).agentId, B);
  const other = composer(store);
  other.hostId = 'h2';
  other.agentId = A;
  other.restoreOptions();
  assert.equal(other.agentId, A);
  assert.equal(other.explicitAgent, false);
});

test('a status push can invalidate an explicit choice while the menu still contains it', async () => {
  const mac = await paired();
  const page = composer(mac.store);
  await page.chooseAgent(B);
  await turn();
  mac.store.clients.get('h1').receive({ type: 'agent.status', status: { ...account(B), registered: false } });
  await page.start();
  assert.equal(page.agentId, B);
  assert.equal(page.preparedId, '');
  assert.equal(mac.calls.some(([method]) => method === 'sessions.create'), false);
});

test('a login replacement under the same registration blocks live and restored drafts until reselected', async () => {
  const mac = await paired();
  const { store } = mac;
  const original = composer(store);
  const key = store.newSessionDraftId;
  store.setDraft(key, original.prompt);
  original.chooseAgent(B);
  await turn();
  const before = store.draftOptions(key);
  mac.agents[1].account.id = 'replacement';
  await store.refreshHostAgents('h1');
  const restored = composer(store);
  restored.restoreOptions();
  const start = mac.calls.length;
  for (const page of [original, restored]) {
    page.syncAgentsFromStore();
    page.keepOptions();
    await page.prepare();
    await page.start();
    assert.equal(page.prompt, 'Test');
    assert.equal(page.preparedId, '');
    assert.equal(page.accountUnavailable(), true);
    assert.deepEqual(store.draftOptions(key), before);
  }
  assert.equal(before.accountId, B);
  assert.deepEqual(mac.calls.slice(start).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
  restored.chooseAgent(B);
  await turn();
  assert.equal(store.draftOptions(key).accountId, 'replacement');
  await restored.start();
  assert.deepEqual(mac.calls.slice(start).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m))
    .map(([m, params]) => [m, params.agentId]), [['sessions.prepare', B], ['sessions.create', B]]);
});

test('a login push wins over an older list for live and restored choices', async () => {
  const mac = await paired();
  const { store } = mac;
  const key = store.newSessionDraftId;
  const original = composer(store);
  store.setDraft(key, original.prompt);
  original.chooseAgent(B);
  await turn();
  const list = Promise.withResolvers();
  mac.waitList = list.promise;
  const stale = store.refreshHostAgents('h1');
  await turn();
  assert.equal(mac.waitList, undefined);
  const wire = store.clients.get('h1').wire;
  const checking = wire.checkAgents();
  const replacement = account(B);
  replacement.account.id = 'replacement';
  store.clients.get('h1').receive({ type: 'agent.status', status: replacement });
  assert.equal(original.accountUnavailable(), true);
  list.resolve();
  await stale;
  const checked = wire.receive({ type: 'response', id: checking.id, result: mac.agents });
  assert.equal(checked.richAgents.find(agent => agent.id === B).account.id, 'replacement');
  const restored = composer(store);
  restored.restoreOptions();
  const before = mac.calls.length;
  for (const page of [original, restored]) {
    page.syncAgentsFromStore();
    await page.prepare();
    await page.start();
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.preparedId, '');
  }
  assert.equal(store.hostRichAgent('h1', B).account.id, 'replacement');
  assert.equal(store.hostRichAgent('h1', C).account.id, C);
  assert.equal(store.draftOptions(key).accountId, B);
  assert.equal(store.draftText(key), 'Test');
  assert.deepEqual(mac.calls.slice(before).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
  restored.chooseAgent(B);
  await turn();
  await restored.start();
  assert.equal(mac.calls.filter(([m]) => m === 'sessions.create').length, 1);
});

for (const [replace, prepared] of [[true, true], [true, false], [false, true]]) {
  test(`queued automatic create keeps later edits, replaced=${replace}, prepared=${prepared}`, async () => {
    const mac = await paired();
    const { store } = mac;
    const page = composer(store);
    const key = store.newSessionDraftId;
    store.setDraft(key, page.prompt);
    if (!prepared) page.agentId = A;
    page.syncAgentsFromStore();
    await turn();
    assert.equal(page.explicitAgent, false);
    assert.equal(page.preparedId, prepared ? 'held-' + A : '');
    const queue = Promise.withResolvers();
    mac.queue = queue.promise;
    const start = page.start();
    await turn();
    assert.equal(mac.queued, true);
    page.editPrompt('Later edit');
    const status = account(A);
    if (replace) status.account.id = 'replacement';
    store.clients.get('h1').receive({ type: 'agent.status', status });
    queue.resolve();
    await start;
    assert.equal(mac.calls.filter(([m]) => m === 'sessions.create').length, replace ? 0 : 1);
    assert.equal(mac.canReplay, !replace);
    assert.equal(page.failed, replace);
    assert.equal(store.draftText(key), 'Later edit');
    assert.equal(page.prompt, 'Later edit');
    if (replace) {
      page.syncAgentsFromStore();
      assert.equal(page.preparedId, '');
    }
  });
}

test('an automatic start cannot adopt a preparation from the previous login', async () => {
  const mac = await paired();
  const page = composer(mac.store);
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.preparedId, 'held-' + A);
  const changed = account(A);
  changed.account.id = 'replacement';
  mac.store.clients.get('h1').receive({ type: 'agent.status', status: changed });
  await page.start();
  const create = mac.calls.find(([m]) => m === 'sessions.create');
  assert.equal(create?.[1].preparedId, undefined);
});

test('a queued create rechecks the login after preparation', async () => {
  const mac = await paired();
  const page = composer(mac.store);
  page.chooseAgent(B);
  await turn();
  assert.equal(page.preparedId, 'held-' + B);
  const client = mac.store.clients.get('h1');
  const call = client.call.bind(client);
  let allowed;
  client.call = (request, timeout, verify, replay) => {
    if (request.method === 'sessions.create') {
      const changed = account(B);
      changed.account.id = 'replacement';
      client.receive({ type: 'agent.status', status: changed });
      allowed = verify();
      throw new Error('stale');
    }
    return call(request, timeout, verify, replay);
  };
  await page.start();
  assert.equal(allowed, false);
  assert.equal(page.prompt, 'Test');
  assert.equal(mac.calls.some(([method]) => method === 'sessions.create'), false);
});

test('an older draft without an account identity needs an explicit pick even when its agent is available', async () => {
  const { store, calls } = await paired();
  const page = composer(store);
  store.setDraft(store.newSessionDraftId, page.prompt);
  store.setDraftOptions(store.newSessionDraftId, { hostId: 'h1', agentId: B });
  page.restoreOptions();
  await page.prepare();
  await page.start();
  assert.equal(page.accountUnavailable(), true);
  assert.equal(calls.some(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), false);
});

test('switching computers with a blocked draft waits for a choice and preserves its original owner', async () => {
  const mac = await paired();
  const { store } = mac;
  const page = composer(store);
  store.setDraft(store.newSessionDraftId, page.prompt);
  await page.chooseAgent(B);
  await turn();
  await store.removeHostAgent('h1', B);
  const start = mac.calls.length;
  page.hosts = [...page.hosts, { id: 'h2', name: 'Second', connection: 'online' }];
  store.hostAgentsByHost.h2 = [account(A)];
  store.hostSettingsByHost.h2 = { general: { defaultAgent: A } };
  Object.assign(store, {
    hostOnline: () => true, availableAgents: async id => store.hostAgentsByHost[id],
    listProjects: async () => [], refreshHostModelProviders() {}, refreshWorkflows() {}, refreshAgentOptions: async () => true,
    restoreAttachments() {}, refreshPluginRefs() {}, workflowOwner: () => 'user', projectWorkflow: () => '',
  });
  Object.assign(page, { loadRoles() {}, refreshGitSummary() {} });
  await page.chooseHost('h2', true);
  assert.equal(page.optionsReady, true);
  await page.start();
  assert.equal(page.agentId, '');
  assert.equal(page.accountUnavailable(), true);
  assert.equal(store.draftOptions(store.newSessionDraftId).hostId, 'h1');
  await page.chooseHost('h1', true);
  assert.equal(page.agentId, B);
  assert.equal(page.prompt, 'Test');
  await page.start();
  assert.deepEqual(mac.calls.slice(start).filter(([m]) => ['sessions.prepare', 'sessions.create'].includes(m)), []);
});

test('another phone changes disabled accounts during registration confirmation', async () => {
  for (const enable of [false, true]) {
    const mac = await paired();
    if (enable) mac.settings.disabledAgents.push(B);
    const gate = Promise.withResolvers();
    mac.waitList = gate.promise;
    const write = mac.store.setHostAgentEnabled('h1', B, enable);
    await turn();
    assert.equal(mac.waitList, undefined);
    mac.settings.disabledAgents.push(C);
    gate.resolve();
    await write;
    assert.deepEqual(mac.settings.disabledAgents, enable ? ['other', C] : ['other', C, B]);
  }
});

test('failed final settings read never writes the stale disabled list', async () => {
  const mac = await paired();
  const gate = Promise.withResolvers();
  mac.waitList = gate.promise;
  const write = mac.store.setHostAgentEnabled('h1', B, false);
  await turn();
  mac.settingsError = 'timeout';
  gate.resolve();
  await assert.rejects(write);
  assert.deepEqual(mac.writes(), []);
});

async function openComposer(mac, share) {
  const { store } = mac;
  Object.assign(store, {
    listProjects: async () => [{ path: '/project' }], refreshHostModelProviders() {}, refreshWorkflows() {},
    refreshAgentOptions: async () => true, restoreAttachments() {}, refreshPluginRefs() {}, workflowOwner: () => 'user',
    projectWorkflow: () => '', shareTarget: () => share,
  });
  const page = Object.assign(composer(store), {
    loadRoles() {}, refreshGitSummary() {}, shareId: share ? 'item' : '', initialHostId: 'h1',
    initialProjectPath: '/project', projectPath: '/project', noProject: false,
  });
  await page.chooseHost('h1', false);
  await turn();
  return page;
}

test('project and share badges follow the new session choice even with the same home snapshot', async () => {
  const mac = await paired();
  const { store } = mac;
  const first = 'claude-code';
  mac.agents = [first, A].map(account);
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: A },
    disabledAgents: [], agentOrder: [first, A],
  };
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');
  const source = load('yuyu/parity/YuyuHomeSource.ets', kit);
  const home = source.emptyHome();
  const { YuyuProjectListRoute } = load('yuyu/parity/YuyuProjectListRoute.ets', {
    ...source, HomeSource: class { read() { return home; } },
  });
  const { ProjectPage } = load('pages/ProjectPage.ets', { ...kit, WorkflowRecords: class {}, ListScroller: class {} });
  const { SystemShareSheet } = load('components/SystemShareSheet.ets', kit);
  const route = Object.assign(new YuyuProjectListRoute.struct(), { store, hostId: 'h1', path: '/project' });
  const project = Object.assign(new ProjectPage.struct(), { store, hostId: 'h1' });
  const share = Object.assign(new SystemShareSheet.struct(), {
    store, selectedHostId: 'h1', newSession: true, projectPath: '/project',
  });
  const page = await openComposer(mac);
  const badges = () => {
    route.sync();
    return [project.defaultAgent()?.id, route.input.defaultAgent, share.pickedAgentId()];
  };
  assert.equal(page.agentId, A);
  assert.deepEqual(badges(), Array(3).fill(page.agentId));
  mac.settings.general.lastUsedAgent = first;
  mac.push();
  page.syncAgentsFromStore();
  assert.equal(page.agentId, first);
  assert.deepEqual(badges(), Array(3).fill(page.agentId));
  assert.equal(share.selectedAgentId, '');
});

test('a shared draft follows the host default but never rebinds a picked login', async () => {
  const mac = await paired();
  mac.settings.general.defaultAgent = B;
  mac.store.hostSettingsByHost = {};
  const automatic = await openComposer(mac, {});
  assert.equal(automatic.agentId, B);
  assert.equal(automatic.explicitAgent, false);
  mac.settings.general.defaultAgent = C;
  mac.push();
  automatic.syncAgentsFromStore();
  assert.equal(automatic.agentId, C);
  const picked = await openComposer(mac, { agentId: B, agentAccountId: 'previous-login' });
  assert.equal(picked.accountUnavailable(), true);
  assert.equal(picked.preparedId, '');
});

test('a settings timeout requires a choice but an unsupported settings method does not', async () => {
  for (const code of ['timeout', 'unknown_method']) {
    const mac = await paired();
    mac.store.hostSettingsByHost = {};
    mac.settingsError = code;
    const page = await openComposer(mac);
    if (code === 'unknown_method') {
      assert.equal(page.preparedId, 'held-' + A);
      continue;
    }
    await page.start();
    assert.equal(mac.calls.some(([m]) => m === 'sessions.prepare' || m === 'sessions.create'), false);
    assert.equal(page.chooseAgent(B), true);
    await turn();
    await page.start();
    assert.equal(mac.calls.find(([m]) => m === 'sessions.create')?.[1].agentId, B);
  }
});

test('workflow defaults stay automatic across saving and reopening', async () => {
  const mac = await paired();
  const { store } = mac;
  store.setDraft(store.newSessionDraftId, 'Test');
  const page = Object.assign(composer(store), { modeTab: 'workflow', agentId: A });
  page.keepOptions();
  mac.settings.general.defaultAgent = B;
  mac.push();
  assert.equal(page.selectionCurrent('h1', A), false);
  page.syncAgentsFromStore();
  assert.equal(page.agentId, B);
  const restored = Object.assign(composer(store), { modeTab: 'workflow', agentId: B });
  restored.restoreOptions();
  restored.syncAgentsFromStore();
  assert.equal(restored.explicitAgent, false);
  assert.equal(restored.agentId, B);
  restored.chooseAgent(A);
  restored.keepOptions();
  page.restoreOptions();
  page.syncAgentsFromStore();
  assert.equal(page.agentId, A);
  assert.equal(page.explicitAgent, true);
});

test('legacy logins survive draft restore only for the same registration and email or name', async () => {
  for (const field of ['email', 'label']) {
    const mac = await paired();
    const { store } = mac;
    const status = { ...account(B), account: { [field]: 'one' } };
    store.receiveUpdate('h1', { richAgentChanged: status });
    store.setDraft(store.newSessionDraftId, 'Test');
    const page = composer(store);
    page.chooseAgent(B);
    page.keepOptions();
    const restored = composer(store);
    restored.restoreOptions();
    assert.equal(restored.accountUnavailable(), false);
    store.connections.get('h1').connectionGeneration = 2;
    assert.equal(page.accountUnavailable(), false);
    store.receiveUpdate('h1', { richAgentChanged: { ...status, account: { [field]: 'two' } } });
    assert.equal(page.accountUnavailable(), true);
    assert.equal(restored.accountUnavailable(), true);
  }
});

test('a settings timeout still starts the sole live agent without pinning a login', async () => {
  for (const code of ['timeout', 'unknown_method']) {
    const mac = await paired();
    mac.agents = [account(A), { ...account(B), registered: false }];
    mac.store.hostSettingsByHost = {};
    mac.settingsError = code;
    const page = await openComposer(mac);
    assert.equal(page.explicitAgent, false);
    assert.equal(page.accountUnavailable(), false);
    assert.equal(page.preparedId, 'held-' + A);
    await page.start();
    assert.deepEqual(mac.calls.filter(([m]) => m === 'sessions.create').map(([, p]) => p.agentId), [A]);
  }
});

test('a sole agent stops being automatic when a second choice arrives during a settings outage', async () => {
  const mac = await paired();
  mac.agents = [account(A)];
  mac.store.hostSettingsByHost = {};
  mac.settingsError = 'timeout';
  const page = await openComposer(mac);
  assert.equal(page.accountUnavailable(), false);
  mac.agents.push(account(B));
  await mac.store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  assert.equal(page.accountUnavailable(), true);
  await page.start();
  assert.equal(mac.calls.some(([m]) => m === 'sessions.create'), false);
  mac.settingsError = undefined;
  await mac.store.refreshHostSettings('h1');
  page.syncAgentsFromStore();
  assert.equal(page.accountUnavailable(), false);
  await page.start();
  assert.equal(mac.calls.filter(([m]) => m === 'sessions.create').length, 1);
});

test('a sole agent must still be unique after an incremental status update', async () => {
  const mac = await paired();
  mac.agents = [account(A)];
  mac.store.hostSettingsByHost = {};
  mac.settingsError = 'timeout';
  const page = await openComposer(mac);
  assert.equal(page.accountUnavailable(), false);
  mac.store.clients.get('h1').receive({ type: 'agent.status', status: account(B) });
  assert.equal(page.accountUnavailable(), true);
  await page.start();
  assert.equal(mac.calls.some(([m]) => m === 'sessions.create'), false);
});

test('a sole agent cannot override a disabled registration or a changed login after a settings timeout', async () => {
  for (const disabled of [true, false]) {
    const mac = await paired();
    mac.agents = [account(A)];
    if (disabled) mac.settings.disabledAgents = [A];
    mac.store.hostSettingsByHost = {};
    mac.settingsError = 'timeout';
    const page = await openComposer(mac);
    if (!disabled) {
      page.chooseAgent(A);
      mac.agents[0].account.id = 'new-login';
      await mac.store.refreshHostAgents('h1');
    }
    await page.start();
    assert.equal(mac.calls.some(([m]) => m === 'sessions.create'), false);
  }
});

test('legacy composer restores a sole account-free agent but not an omitted or ambiguous login', async () => {
  const local = {
    id: 'local', name: 'Local', state: 'ready', registered: true, signIn: 'unknown',
    account: null, apiKey: null, authMethods: [], canLogout: false,
  };
  for (const [row, extra, automatic] of [
    [local, [], true],
    [local, [account(B)], false],
    [{ ...local, state: 'starting' }, [], false],
    [{ ...local, account: undefined }, [], false],
    [{ ...local, signIn: 'signed-in' }, [], false],
    [{ ...local, authMethods: [{ id: 'login', type: 'terminal' }] }, [], false],
    [{ ...local, apiKey: { set: true } }, [], false],
    [account(A), [], false],
  ]) {
    const mac = await paired();
    mac.agents = [row, ...extra];
    await mac.store.refreshHostAgents('h1');
    const page = composer(mac.store);
    const key = mac.store.newSessionDraftId;
    mac.store.setDraft(key, page.prompt);
    mac.store.setDraftOptions(key, { hostId: 'h1', agentId: row.id, noProject: true });
    page.restoreOptions();
    assert.equal(page.accountUnavailable(), !automatic, JSON.stringify(row));
    page.keepOptions();
    await page.start();
    assert.deepEqual(mac.calls.filter(([m]) => m === 'sessions.create').map(([, p]) => p.agentId),
      automatic ? [row.id] : []);
  }
});

test('legacy composer rechecks a previously account-free registration before sending and on reopen', async () => {
  const mac = await paired();
  const { store } = mac;
  mac.agents = [{
    id: 'local', name: 'Local', state: 'ready', registered: true, signIn: 'unknown',
    account: null, apiKey: null, authMethods: [], canLogout: false,
  }];
  await store.refreshHostAgents('h1');
  const page = composer(store);
  const key = store.newSessionDraftId;
  store.setDraft(key, page.prompt);
  store.setDraftOptions(key, { hostId: 'h1', agentId: 'local', noProject: true });
  page.restoreOptions();
  assert.equal(page.accountUnavailable(), false);
  page.keepOptions();
  mac.agents[0].authMethods = [{ id: 'browser', type: 'agent' }];
  await store.refreshHostAgents('h1');
  const reopened = composer(store);
  reopened.restoreOptions();
  for (const current of [page, reopened]) {
    assert.equal(current.accountUnavailable(), true);
    await current.start();
  }
  assert.equal(mac.calls.some(([m]) => m === 'sessions.create'), false);
});

test('legacy composer retains a provider that loads after the first read timed out', async () => {
  const mac = await paired();
  const { store } = mac;
  const provider = { providerId: 'custom', model: 'small' };
  const key = store.newSessionDraftId;
  store.setDraft(key, 'Test');
  store.setDraftOptions(key, { hostId: 'h1', agentId: A, provider });
  const page = composer(store);
  page.restoreOptions();
  assert.equal(page.accountUnavailable(), true);
  page.keepOptions();
  assert.deepEqual(store.draftOptions(key).provider, provider);
  store.hostProvidersByHost.h1 = [{ id: 'custom' }];
  page.chooseAgent(A);
  await turn();
  assert.deepEqual(page.providerArgForStart(), provider);
});

test('legacy composer reselecting the original registration keeps only its still available provider', async () => {
  for (const choice of ['same', 'removed', 'different']) {
    const mac = await paired();
    const { store } = mac;
    const provider = { providerId: 'custom', model: 'small' };
    store.providerForHost = () => ({ id: 'custom' });
    const page = composer(store);
    store.setDraft(store.newSessionDraftId, page.prompt);
    store.setDraftOptions(store.newSessionDraftId, { hostId: 'h1', agentId: A, provider });
    page.restoreOptions();
    assert.equal(page.accountUnavailable(), true);
    if (choice === 'removed') store.providerForHost = () => undefined;
    assert.equal(page.chooseAgent(choice === 'different' ? B : A), true);
    await turn();
    assert.equal(page.accountUnavailable(), false);
    assert.deepEqual(store.draftOptions(store.newSessionDraftId).provider, choice === 'same' ? provider : undefined);
    await page.start();
    const created = mac.calls.find(([m]) => m === 'sessions.create')[1];
    assert.deepEqual(created.provider, choice === 'same' ? provider : undefined);
  }
});


test('new session follows host lastUsedAgent when defaultAgentUnset is last without altering fixed default', async () => {
  const D = 'codex~d';
  const mac = await paired();
  const { store } = mac;
  mac.agents = [A, B, C, D].map(account);
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');

  // Settings page mark stays empty (not treating lastUsedAgent as fixed default).
  assert.equal(store.configuredStartAgentId('h1'), '');

  // 1. First item and saved automatic agent are A, computer policy is last with lastUsedAgent B -> opens & prepares B.
  store.setDraft(store.newSessionDraftId, 'Hello');
  store.setDraftOptions(store.newSessionDraftId, { hostId: 'h1', agentId: A, automaticAgent: true, projectPath: '/project' });
  const page = await openComposer(mac);
  assert.equal(page.agentId, B);
  assert.equal(page.explicitAgent, false);
  assert.equal(page.preparedId, 'held-' + B);
  assert.equal(mac.calls.findLast(([m]) => m === 'sessions.prepare')?.[1].agentId, B);

  // Fixed default C takes precedence over lastUsedAgent B.
  mac.settings = {
    general: { defaultAgent: C, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  mac.push();
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, C);
  assert.equal(store.configuredStartAgentId('h1'), C);

  // Disabled fixed default C falls back to A rather than jumping to lastUsedAgent B.
  mac.settings = {
    general: { defaultAgent: C, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [C],
    agentOrder: [A, B, C, D],
  };
  mac.push();
  await store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, A);

  // Manual pick D wins over both lastUsedAgent B and late-arriving settings.
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  mac.push();
  await store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, B);
  assert.equal(page.chooseAgent(D), true);
  await turn();
  assert.equal(page.agentId, D);
  assert.equal(page.explicitAgent, true);
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: C },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  mac.push();
  page.syncAgentsFromStore();
  assert.equal(page.agentId, D);

  // 2. Switching computers on the same page uses target computer's own lastUsedAgent and clears on host removal.
  const h2Settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: C },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  const client2 = new HostSessions('h2', 'Mini', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    const reply = result => client2.receive({ id, type: 'response', result: structuredClone(result) });
    if (method === 'settings.get') return reply(h2Settings);
    if (method === 'agents.list') return reply([A, B, C, D].map(account));
    if (method === 'sessions.prepare') {
      return reply({ id: 'held-h2-' + params.agentId, agentId: params.agentId, status: 'ready', projectPath: '/project' });
    }
    return reply(null);
  }, update => store.receiveUpdate('h2', update));
  store.clients.set('h2', client2);
  store.hosts = [...store.hosts, { id: 'h2', name: 'Mini', connection: 'local' }];
  page.hosts = store.hosts;
  page.explicitAgent = false;
  page.agentId = A;
  await page.chooseHost('h2', true);
  await turn();
  assert.equal(page.hostId, 'h2');
  assert.equal(page.agentId, C);
  assert.equal(page.preparedId, 'held-h2-' + C);

  // Removing h2 drops its cached host settings (including lastUsedAgent).
  store.demoHosts.add('h2');
  store.refreshDevices = () => {};
  await store.removeHost('h2');
  assert.equal(store.hostSettingsByHost.h2, undefined);

  // Switch back to h1; disabled or removed B falls back to A, and unavailable explicit pick is never substituted.
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [B],
    agentOrder: [A, B, C, D],
  };
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');
  await page.chooseHost('h1', true);
  await turn();
  assert.equal(page.agentId, A);

  mac.agents = [A, C, D].map(account);
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, C, D],
  };
  mac.push();
  await store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, A);

  // Late settings arrival updates automatic selection without overwriting a manual choice.
  mac.agents = [A, B, C, D].map(account);
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'ask', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, A);
  assert.equal(store.configuredStartAgentId('h1'), '');

  // Late settings.changed switches policy to last -> automatic selection moves to B and prepares B.
  mac.settings = {
    general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
    disabledAgents: [],
    agentOrder: [A, B, C, D],
  };
  mac.push();
  assert.equal(page.selectionCurrent('h1', A), false);
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, B);
  assert.equal(page.preparedId, 'held-' + B);

  // Explicit choice whose login changes stays unavailable and is never replaced by lastUsedAgent B.
  assert.equal(page.chooseAgent(D), true);
  await turn();
  store.receiveUpdate('h1', { richAgentChanged: { ...account(D), account: { id: 'changed-login', label: 'Work' } } });
  assert.equal(page.accountUnavailable(), true);
  page.syncAgentsFromStore();
  assert.equal(page.agentId, D);

  // 3. Older host missing defaultAgentUnset/lastUsedAgent keeps prior fallback A and empty fixed default.
  mac.settings = { general: { defaultAgent: null }, disabledAgents: [], agentOrder: [A, B, C, D] };
  await store.refreshHostSettings('h1');
  await store.refreshHostAgents('h1');
  page.explicitAgent = false;
  page.agentId = '';
  page.syncAgentsFromStore();
  await turn();
  assert.equal(page.agentId, A);
  assert.equal(store.configuredStartAgentId('h1'), '');
});

test('shared and ordinary new session pages sync lastUsedAgent through workflowListChanged while keeping manual, draft, and role guards', async () => {
  const shownAgent = (page) => (page.accountUnavailable() ? '' : page.agentId);
  async function setup(share) {
    const mac = await paired();
    mac.settings = {
      general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
      disabledAgents: [],
      agentOrder: [A, B, C],
    };
    mac.store.hostSettingsByHost = {};
    const page = await openComposer(mac, share);
    page.onCreated = () => {};
    if (share) {
      const key = mac.store.newDraftKey('item');
      mac.store.setDraft(key, page.prompt);
      mac.store.changeDraft(key, { sharedFileIds: [], attachmentHost: 'h1' });
      mac.store.persistDraft = async () => true;
      page.keepOptions();
    }
    return { mac, page };
  }

  for (const kind of ['ordinary', 'automatic-share', 'manual-share']) {
    const share = kind === 'ordinary' ? undefined : kind === 'automatic-share' ? {} : { agentId: B, agentAccountId: B };
    const { mac, page } = await setup(share);
    assert.equal(shownAgent(page), B, kind);
    assert.equal(page.preparedId, 'held-' + B, kind);

    mac.settings.general.lastUsedAgent = C;
    mac.push();
    page.workflowListChanged();
    await turn();

    const expected = kind === 'manual-share' ? B : C;
    assert.equal(shownAgent(page), expected, kind);
    assert.equal(page.preparedId, 'held-' + expected, kind);

    const beforeCreate = mac.calls.length;
    await page.start();
    const created = mac.calls.slice(beforeCreate).filter(([m]) => m === 'sessions.create');
    assert.deepEqual(created.map(([, params]) => [params.agentId, params.preparedId]), [[expected, 'held-' + expected]], kind);
  }

  // A shared draft with a stale picked login stays blocked across workflowListChanged.
  {
    const { mac, page } = await setup({ agentId: B, agentAccountId: 'previous-login' });
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.preparedId, '');
    mac.settings.general.lastUsedAgent = C;
    mac.push();
    page.workflowListChanged();
    await turn();
    assert.equal(page.agentId, B);
    assert.equal(page.accountUnavailable(), true);
    assert.equal(page.preparedId, '');
    const beforeCreate = mac.calls.length;
    await page.start();
    assert.deepEqual(mac.calls.slice(beforeCreate).filter(([m]) => m === 'sessions.create'), []);
  }

  // An active role chosen on an automatic share page is preserved across workflowListChanged.
  {
    const { mac, page } = await setup({});
    page.chooseRole({ ref: 'r1', title: 'Role', description: '', suggests: {}, origin: { kind: 'user', id: 'u1' } });
    assert.equal(page.selectedRole?.role.ref, 'r1');
    mac.settings.general.lastUsedAgent = C;
    mac.push();
    page.workflowListChanged();
    await turn();
    assert.equal(shownAgent(page), B);
    assert.equal(page.preparedId, 'held-' + B);
  }
});

test('submitting right after a lastUsedAgent push updates the page and aborts instead of creating with an unseen account', async () => {
  const shownAgent = (page) => (page.accountUnavailable() ? '' : page.agentId);
  for (const share of [undefined, {}]) {
    const label = share ? 'automatic-share' : 'ordinary';
    const mac = await paired();
    mac.settings = {
      general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
      disabledAgents: [],
      agentOrder: [A, B, C],
    };
    mac.store.hostSettingsByHost = {};
    const page = await openComposer(mac, share);
    page.onCreated = () => {};
    if (share) {
      const key = mac.store.newDraftKey('item');
      mac.store.setDraft(key, page.prompt);
      mac.store.changeDraft(key, { sharedFileIds: [], attachmentHost: 'h1' });
      mac.store.persistDraft = async () => true;
      page.keepOptions();
    }
    assert.equal(shownAgent(page), B, label);
    assert.equal(page.preparedId, 'held-' + B, label);

    // Settings push lands right before submit, before the watcher has synced the page.
    mac.settings.general.lastUsedAgent = C;
    mac.push();
    const beforeFirstTap = mac.calls.length;
    await page.start();
    await turn();

    assert.deepEqual(mac.calls.slice(beforeFirstTap).filter(([m]) => m === 'sessions.create'), [], label);
    assert.equal(shownAgent(page), C, label);
    assert.equal(page.preparedId, 'held-' + C, label);
    assert.equal(page.prompt, 'Test', label);
    assert.equal(page.starting, false, label);

    // Once the user sees C and taps send again, creation proceeds with C and its preparation.
    const beforeSecondTap = mac.calls.length;
    await page.start();
    const created = mac.calls.slice(beforeSecondTap).filter(([m]) => m === 'sessions.create');
    assert.deepEqual(created.map(([, params]) => [params.agentId, params.preparedId]), [[C, 'held-' + C]], label);
  }
});


test('entering from a real share and choosing a role with a suggested agent switches the selected agent', async () => {
  const shownAgent = (page) => (page.accountUnavailable() ? '' : page.agentId);
  const claude = 'claude-code~work';
  const owner = '["official",""]';

  async function openSharedComposer({ shareId, agents = [A, B, C], order = [A, B, C], initialShare = {}, role, allowSave = true }) {
    const payload = {
      id: shareId, items: [], fileItems: [], imageCount: 0, fileCount: 0, combinedText: 'Test', oversizedNames: [],
    };
    let shares = [{
      owner, payload, note: '', newSession: true, hostId: 'h1', projectPath: '/project', ...initialShare,
    }];
    const shareSystem = {
      shareOwner: () => owner,
      pendingShares: () => shares,
      savePendingShare: (next) => {
        if (!allowSave) return false;
        shares = shares.filter(item => item.owner !== next.owner || item.payload.id !== next.payload.id).concat([next]);
        return true;
      },
      removePendingShare: (id) => {
        shares = shares.filter(item => item.payload.id !== id);
        return true;
      },
    };
    const mac = await paired(shareSystem);
    const { store } = mac;
    mac.agents = agents.map(account);
    mac.roles = [role];
    mac.settings = {
      general: { defaultAgent: null, defaultAgentUnset: 'last', lastUsedAgent: B },
      disabledAgents: [],
      agentOrder: order,
    };
    await store.refreshHostSettings('h1');
    await store.refreshHostAgents('h1');
    Object.assign(store, {
      refreshHostModelProviders() {}, refreshWorkflows() {}, refreshAgentOptions: async () => true,
      refreshPluginRefs() {}, workflowOwner: () => 'user', projectWorkflow: () => '',
      isHostConnected: (id) => id === 'h1',
      activeSessionId: null, overviewReadyCount: () => 0, subagentListSessionId: '',
      pairing: { active: false }, pairingReviews: [], newlyPairedHostId: '', frontPairingRequest: null,
    });
    const key = store.newDraftKey(shareId);
    store.setDraft(key, 'Test');
    store.changeDraft(key, { sharedFileIds: [], attachmentHost: 'h1' });
    store.persistDraft = async () => true;

    let sheetProps;
    let formProps;
    const { page: index } = launch({
      AdaptiveShellLayout,
      BOTTOM_DOCK_HEIGHT: 0,
      computeDockContentClearance: () => 0,
      computeHdsTabBarBottomMargin: () => 0,
      computeRequestBarBottomOffset: () => 0,
      ...shareSystem,
      teamInFront: () => undefined,
      accountScopeKey: () => 'official',
      SystemShareSheet: props => { sheetProps = props; },
      NewSessionPage: props => { formProps = props; },
    });
    Object.assign(index, {
      store, shellReady: true, viewportWidth: 390, topInset: 0, bottomInset: 0,
      palette: () => ({}), protectedPalette: () => ({}), isDark: () => false, overviewCount: () => 0,
      shareView: { open: true, loading: false, payload, error: '' },
      shareIntake: {
        close: () => {
          index.shareView = { open: false, loading: false, payload: null, error: '' };
          return true;
        },
      },
    });
    index.instanceState.gate = '';

    // Enter through the real share sheet handoff into Index -> NewSessionPage.
    all(index, 'Stack');
    assert.ok(sheetProps);
    sheetProps.onNewSession('h1', '/project', shareId);
    all(index, 'Stack');
    assert.ok(formProps);
    assert.equal(formProps.shareId, shareId);

    const created = [];
    const page = Object.assign(new NewSessionPage.struct(), formProps, {
      strings: { language: 'en' }, palette: {}, refreshGitSummary() {}, onCreated: (id) => created.push(id),
    });
    page.aboutToAppear();
    for (let i = 0; i < 6 && (page.loading || !page.optionsReady || page.roles.length === 0); i++) {
      await turn();
    }
    return { mac, store, page, created };
  }

  const cases = [
    {
      label: 'automatic share switches to exact suggested account',
      agents: [A, B, C],
      order: [A, B, C],
      initialShare: {},
      role: { ref: 'review-c', title: 'Review C', description: '', suggests: { agent: C }, origin: { kind: 'user', id: 'u1' } },
      beforeAgent: B,
      expectedAgent: C,
      expectedRoleRef: 'user:review-c',
    },
    {
      label: 'automatic share switches to suggested harness account',
      agents: [A, B, claude],
      order: [A, B, claude],
      initialShare: {},
      role: { ref: 'claude-review', title: 'Claude Review', description: '', suggests: { agent: 'claude-code' }, origin: { kind: 'user', id: 'u1' } },
      beforeAgent: B,
      expectedAgent: claude,
      expectedRoleRef: 'user:claude-review',
    },
    {
      label: 'share with a picked agent switches when a role suggests another agent',
      agents: [A, B, C],
      order: [A, B, C],
      initialShare: { agentId: A, agentAccountId: A },
      role: { ref: 'review-c', title: 'Review C', description: '', suggests: { agent: C }, origin: { kind: 'user', id: 'u1' } },
      beforeAgent: A,
      expectedAgent: C,
      expectedRoleRef: 'user:review-c',
    },
  ];

  for (const scenario of cases) {
    const shareId = 'share-role-1';
    const { mac, store, page, created } = await openSharedComposer({ shareId, ...scenario });
    assert.equal(page.loading, false, scenario.label);
    assert.equal(page.optionsReady, true, scenario.label);
    assert.equal(page.roles.length, 1, scenario.label);
    assert.equal(shownAgent(page), scenario.beforeAgent, scenario.label);
    assert.equal(page.preparedId, 'held-' + scenario.beforeAgent, scenario.label);

    // Choose the loaded role through NewSessionPage's real selection entry point.
    page.chooseRole(page.roles[0]);
    await turn();

    assert.equal(page.failed, false, scenario.label);
    assert.equal(page.agentId, scenario.expectedAgent, scenario.label);
    assert.equal(shownAgent(page), scenario.expectedAgent, scenario.label);
    assert.equal(page.explicitAgent, true, scenario.label);
    assert.equal(page.selectedRole?.role.ref, scenario.role.ref, scenario.label);
    assert.equal(page.preparedId, 'held-' + scenario.expectedAgent, scenario.label);
    assert.equal(store.shareTarget(shareId, 'h1', '/project')?.agentId, scenario.expectedAgent, scenario.label);
    assert.equal(store.shareTarget(shareId, 'h1', '/project')?.agentAccountId, scenario.expectedAgent, scenario.label);

    // Later lastUsedAgent updates must not overwrite the role-selected agent.
    mac.settings.general.lastUsedAgent = A;
    mac.push();
    page.workflowListChanged();
    await turn();
    assert.equal(shownAgent(page), scenario.expectedAgent, scenario.label);
    assert.equal(page.preparedId, 'held-' + scenario.expectedAgent, scenario.label);

    // Starting the shared session sends the switched agent, its preparation, and the role.
    const beforeCreate = mac.calls.length;
    await page.start();
    const sent = mac.calls.slice(beforeCreate).filter(([m]) => m === 'sessions.create');
    assert.deepEqual(
      sent.map(([, params]) => [params.agentId, params.preparedId, params.role]),
      [[scenario.expectedAgent, 'held-' + scenario.expectedAgent, scenario.expectedRoleRef]],
      scenario.label,
    );
    assert.equal(created.length, 1, scenario.label);
  }

  // If persisting the share's new agent fails, chooseRole does not switch the agent or apply the role.
  {
    const { page } = await openSharedComposer({
      shareId: 'share-role-refused',
      role: { ref: 'review-c', title: 'Review C', description: '', suggests: { agent: C }, origin: { kind: 'user', id: 'u1' } },
      allowSave: false,
    });
    page.chooseRole(page.roles[0]);
    await turn();
    assert.equal(page.failed, true);
    assert.equal(shownAgent(page), B);
    assert.equal(page.selectedRole, null);
  }
});
