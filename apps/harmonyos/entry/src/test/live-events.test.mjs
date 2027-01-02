// What a computer tells through events has to reach the screens: LiveSessions reads an event,
// HostSessions passes it on, and AppStore shows it (#214).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { sameHostAccount } from '../main/ets/state/AgentSettingsModel.ts';
import { encodeRoutineDraft, executeRoutineFullAccessGrant, withRoutineRuns } from '../main/ets/state/RoutineProtocol.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { allowsNotificationKind } from '../main/ets/state/HostNotificationScope.ts';
import { SUBSCRIPTION_DATES } from '../main/ets/state/UsageSubscriptions.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { subSessionDraftId } from '../main/ets/state/SubSessionDraft.ts';
import { workflowNoteId } from '../main/ets/state/WorkflowNote.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { listAllAgentProviders, listModelProviders } from '../main/ets/state/ProvidersProtocol.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const liveSource = read('state/LiveSessions.ts');
const storeSource = read('state/AppStore.ets');

const AT = 1_798_000_000_000;

const task = (id, over = {}) => ({
  id, title: `Task ${id}`, workflowId: 'wf', workflowName: 'Review', projectPath: '/demo', status: 'running',
  running: true, needsYou: true, error: false, unread: false, agents: [], createdAt: AT, updatedAt: AT,
  steps: [{ id: 's1', name: 'Plan', state: 'waiting' }], rounds: [], needs: [], ...over,
});
const run = (id, over = {}) => ({
  id, routineId: 'r1', trigger: 'schedule', count: 1, status: 'running', startedAt: AT, workingMs: 0,
  changedFiles: [], seen: true, ...over,
});
const routine = (over = {}) => ({
  id: 'r1', name: 'Nightly', prompt: 'Check', agentId: 'claude-code', options: {}, timeLimitMinutes: 30,
  trigger: { kind: 'schedule', schedule: { kind: 'daily', time: '09:00' } }, scope: { level: 'read', web: false },
  enabled: true, state: 'on', createdAt: AT, updatedAt: AT, sessions: 0, ...over,
});
const summary = (id) => ({
  id, agentId: 'claude-code', projectPath: '/demo', status: 'ready', title: id, createdAt: AT, updatedAt: AT, origin: 'user',
});

/** One event of every kind the app reads, with content it understands. */
const EVENTS = {
  'sharing.changed': { status: {} },
  'diagnostics.changed': { status: {} },
  'updates.changed': { status: {} },
  'host.load': { load: { cpu: { percent: 10 }, memory: { used: 1, total: 2, state: 'plenty' } } },
  'host.app': { issue: 'suspended' },
  'plugins.changed': {},
  'agent.options': { options: { agentId: 'codex', config: [] } },
  'agent.status': { status: { id: 'codex', name: 'Codex', state: 'ready' } },
  'agent.removed': { agentId: 'codex' },
  'agents.signInLink': { agentId: 'codex', url: 'https://auth.openai.com/codex/device', signInId: 's1', deviceCode: 'ABCD-1234' },
  'environment.changed': { environment: {} },
  'memory.changed': {},
  'providers.changed': {},
  'agentProviders.changed': { agentId: 'codex' },
  'remote.changed': { status: {} },
  'remote.deviceJoined': { device: { id: 'a'.repeat(32), name: 'Phone' }, via: 'account' },
  'forwards.changed': { status: { enabled: false, active: [] } },
  'inbox.changed': { status: { enabled: false, items: [] } },
  'settings.changed': { settings: {} },
  'star.changed': { state: { gh: { installed: true, account: 'demo' }, starred: false } },
  'browser.tabs': { sessionId: 's1', tabs: [{ id: 't1', title: 'Docs', url: 'https://example.com' }] },
  'projects.changed': { projects: [{ path: '/demo', name: 'Demo' }], noProject: {} },
  'artifacts.changed': {},
  'session.viewers': { sessionId: 's1', viewers: [] },
  'files.changed': { projectPath: '/demo' },
  'git.changed': { status: { projectPath: '/demo', branch: 'main', files: [] } },
  'bot.changed': { bot: { id: 'b1', name: 'Bot' } },
  'bot.removed': { botId: 'b1' },
  'bot.personalChanged': { personalBotId: 'b1', routingMode: 'auto' },
  'bot.orderChanged': { order: ['b1'] },
  'bot.request': { request: { id: 'q1', botId: 'b1', status: 'pending' } },
  'bot.memoryProposals': { botId: 'b1', proposals: [] },
  'bot.channelsChanged': { channels: [] },
  'bot.targetsChanged': {},
  'bot.groupsChanged': { pins: { b1: { pinnedAt: AT, pinScope: 'sidebar' } } },
  'sshVault.changed': { snapshot: {} },
  'ssh.leases': { leases: [] },
  'agentInbox.changed': { removedId: 'i1' },
  'workflows.suggestion': { suggestion: { id: 'g1', sessionId: 's1', status: 'open' } },
  'workflows.changed': {},
  'routine.changed': { routine: routine() },
  'routine.removed': { routineId: 'r1' },
  'routine.run': { run: run('run1') },
  'task.changed': { task: task('t1') },
  'task.removed': { taskId: 't1' },
  'attention': { attention: { kind: 'turn-ended', sessionId: 's1', title: 'Done', body: 'Finished' } },
  'session.summary': { summary: summary('s1') },
  'session.removed': { sessionId: 's1' },
};
/** Read, and rightly saying nothing by themselves. */
const SILENT = ['bot.hostOnline'];
/** Covered with an open thread by the session tests. */
const THREAD = ['session.patches'];

function published(event) {
  const updates = [];
  const client = new HostSessions('h1', 'Mac', async () => {}, (update) => updates.push(update));
  client.receive({ type: 'event', event });
  client.close();
  return updates;
}

test('every kind of event the app reads is named here, so a new one is checked too', () => {
  const start = liveSource.indexOf('  receive(message: unknown, forwardAgentStatus: boolean = false)');
  assert.notEqual(start, -1);
  const body = liveSource.slice(start, liveSource.indexOf('  private response('));
  const kinds = new Set([...body.matchAll(/event\.type === '([^']+)'/g)].map((m) => m[1]));
  assert.ok(kinds.size > 30);
  const known = [...Object.keys(EVENTS), ...SILENT, ...THREAD];
  assert.deepEqual([...kinds].filter((kind) => !known.includes(kind)), []);
});

test('every event that is read is passed on, and the store takes each of its fields', () => {
  const body = storeSource.slice(storeSource.indexOf('  private receiveUpdate('), storeSource.indexOf('  private emitTurnCompletions('));
  // Said beside the fields the store takes.
  const beside = new Set(['summary']);
  const lost = Object.keys(EVENTS).filter((type) => published({ type, ...EVENTS[type] }).length !== 1);
  assert.deepEqual(lost, []);
  for (const [type, content] of Object.entries(EVENTS)) {
    const updates = published({ type, ...content });
    for (const [field, value] of Object.entries(updates[0])) {
      if (value === undefined || beside.has(field)) continue;
      assert.match(body, new RegExp(`update\\.${field}\\b`), `${type}: the store ignores ${field}`);
    }
  }
  for (const type of ['git.pr', 'themes.changed', 'terminal.output', 'device.changed', 'market.changed']) {
    assert.equal(published({ type }).length, 1, `${type} was lost`);
  }
});

test('a page hears every event it listens for, after the store has taken it', () => {
  const wanted = new Set(['pages', 'components'].flatMap((folder) => readdirSync(new URL(`../main/ets/${folder}`, import.meta.url))
    .filter((name) => name.endsWith('.ets'))
    .flatMap((name) => [...read(`${folder}/${name}`).matchAll(/\bev\.type === '([^']+)'/g)].map((m) => m[1]))));
  for (const type of ['providers.changed', 'agentProviders.changed', 'routine.run']) assert.ok(wanted.has(type), type);
  const unheard = [...wanted].filter((type) => published({ type, ...EVENTS[type] })[0]?.hostEvent?.type !== type);
  assert.deepEqual(unheard, []);

  const { store, hosts } = connect('h1');
  const heard = [];
  store.onHostEvent((hostId, ev) => heard.push([hostId, ev.type, store.routineFor('h1', 'r1')?.prompt]));
  hosts.h1.event({ type: 'routine.changed', routine: routine({ prompt: 'New' }) });
  assert.deepEqual(heard, [['h1', 'routine.changed', 'New']]);
});

test('an event that says nothing or is unknown is not passed on', () => {
  for (const event of [{ type: 'bot.hostOnline' }, { type: 'task.changed', task: {} }, { type: 'something.new' }]) {
    assert.deepEqual(published(event), []);
  }
});

test('a Bot renamed or given another avatar on the computer is drawn again in every list', () => {
  const bot = { id: 'b1', name: 'Bot', avatar: { kind: 'image', file: 'avatar.1.png' } };
  const key = kit.botFaceKey(bot);
  assert.equal(kit.botFaceKey({ ...bot, status: 'running' }), key);
  assert.notEqual(kit.botFaceKey({ ...bot, name: 'Other' }), key);
  assert.notEqual(kit.botFaceKey({ ...bot, avatar: { kind: 'image', file: 'avatar.2.png' } }), key);
  for (const [file, lists] of [['components/HomeBotsStrip', 2], ['pages/ProjectPage', 1], ['pages/HostMemoryPage', 1]]) {
    const source = read(`${file}.ets`);
    assert.equal(source.split('${botFaceKey(bot)}').length - 1, lists, file);
  }
});

test('a list inside a group is read again, not kept from when the group was drawn', () => {
  assert.match(read('pages/ProjectPage.ets'), /ForEach\(this\.groupNodes\(group\.key\)/);
  assert.match(read('pages/WorkflowLibraryPage.ets'), /ForEach\(\s*this\.workflowsForHost\(\)/);
});

function storeClass() {
  const source = stripTypeScriptTypes(storeSource.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const deps = {
    ...kit, sameHostAccount, HostCallError, HostSessions, AttachmentDraft, encodeRoutineDraft, restoredTile, withRoutineRuns, withSessionChanges, withThread,
    allowsNotificationKind, SUBSCRIPTION_DATES,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, listAllAgentProviders, listModelProviders,
    writeAppearancePref: () => {},
    APPEARANCE_KEY_STAR_RECORD: 'star', util: { generateRandomUUID: randomUUID },
    ...drafts, ...sends, normalizeLoadedDraft, SessionSendCoordinator, subSessionDraftId, workflowNoteId,
    accountSession: { state: { status: 'signedOut' } }, currentHostStorageScope: () => 'official', LiveHost: { pairingKey: id => id },
    securityLock: { isLocked: false },
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
  };
  return new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
}

const Store = storeClass();

/** A store connected to computers that answer from `answers`, and note what they were asked. */
function connect(...ids) {
  const store = new Store();
  store.refreshDevices = async () => {};
  store.pruneExpiredPairingRequests = () => {};
  store.hosts = ids.map((id) => ({ id, name: id, connection: 'direct', signal: 'connected' }));
  const hosts = {};
  for (const id of ids) {
    const host = { asked: [], answers: { 'tasks.list': [] } };
    const client = new HostSessions(id, id, async (raw) => {
      const { id: requestId, method } = JSON.parse(raw);
      host.asked.push(method);
      queueMicrotask(() => client.receive(method in host.answers
        ? { type: 'response', id: requestId, result: host.answers[method] }
        : { type: 'error', id: requestId, error: { code: 'unknown_method', message: method } }));
    }, (update) => store.receiveUpdate(id, update));
    host.event = (event) => client.receive({ type: 'event', event });
    store.clients.set(id, client);
    hosts[id] = host;
  }
  return { store, hosts };
}

test('app notices follow their host and ignore resource readings', () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.event({ type: 'host.app', issue: 'suspended' });
  hosts.h2.event({ type: 'host.app', issue: 'unresponsive' });
  assert.equal(store.appIssues.h1, 'suspended');
  hosts.h1.event({ type: 'host.shortage', shortage: null });
  assert.equal(store.appIssues.h1, 'suspended');
  hosts.h1.event({ type: 'host.app', issue: null });
  assert.equal(store.appIssues.h1, undefined);
  assert.equal(store.appIssues.h2, 'unresponsive');
  hosts.h2.event({ type: 'host.app', issue: 'future' });
  assert.equal(store.appIssues.h2, undefined);
});

test('switch targets follow subscription stops and recoveries without another list', async () => {
  const { store, hosts } = connect('h1');
  const agent = { id: 'claude-code~a', name: 'Other', state: 'ready' };
  hosts.h1.answers['agents.list'] = [agent];
  const liveAgents = await store.availableAgents('h1');
  const targets = () => kit.resolveSwitchAgentTargets({
    currentAgentId: 'claude-code', allAgents: store.allAgentsByHost.h1, liveAgents,
    agentOptions: [], agentProviders: {}, providers: [], language: 'en',
  }).targets.map((target) => target.agentId);
  assert.deepEqual(targets(), [agent.id]);
  hosts.h1.event({ type: 'agent.status', status: { ...agent, subscription: { stopped: { at: AT } } } });
  assert.deepEqual(targets(), []);
  hosts.h1.event({ type: 'agent.status', status: agent });
  assert.deepEqual(targets(), [agent.id]);
  hosts.h1.event({ type: 'agent.status', status: { ...agent, id: 'unlisted' } });
  assert.deepEqual(store.allAgentsByHost.h1.map((item) => item.id), [agent.id]);
});

test('a task started, answered and removed on one computer shows at once, and only there', () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.event({ type: 'task.changed', task: task('t1') });
  hosts.h2.event({ type: 'task.changed', task: task('t1', { title: 'Other' }) });
  assert.deepEqual(store.tasks.map((t) => [t.hostId, t.needsYou]), [['h1', true], ['h2', true]]);

  hosts.h1.event({ type: 'task.changed', task: task('t1', { status: 'done', running: false, needsYou: false, updatedAt: AT + 1 }) });
  assert.equal(store.taskViewFor('h1', 't1').summary.status, 'done');
  assert.equal(store.taskViewFor('h2', 't1').summary.title, 'Other');
  assert.deepEqual(store.tasks.map((t) => [t.hostId, t.needsYou]), [['h1', false], ['h2', true]]);

  hosts.h1.event({ type: 'task.removed', taskId: 't1' });
  assert.deepEqual(store.tasks.map((t) => t.hostId), ['h2']);
  assert.equal(store.taskViewFor('h1', 't1'), undefined);
  assert.notEqual(store.taskViewFor('h2', 't1'), undefined);
});

for (const outcome of ['removed', 'event first', 'event after publish', 'older host', 'partly kept']) {
  test(`task worktree removal keeps the receipt without restoring a deleted task: ${outcome}`, async () => {
    const { store, hosts } = connect('h1', 'h2');
    const ended = task('t1', { status: 'done', running: false, needsYou: false });
    hosts.h1.event({ type: 'task.changed', task: ended });
    hosts.h2.event({ type: 'task.changed', task: ended });
    const reply = { task: { ...ended, title: 'After removal' } };
    if (outcome === 'removed' || outcome === 'partly kept') reply.taskRemoved = true;
    if (outcome === 'partly kept' || outcome === 'event first') {
      reply.kept = [{ repo: '/p', path: '/wt', why: 'failed', message: 'busy' }];
      reply.saved = [{ repo: '/p', ref: 'refs/heads/recovered', count: 1, until: 5 }];
    }
    hosts.h1.answers['tasks.removeWorktree'] = reply;
    if (outcome === 'event after publish') {
      const receive = store.receiveUpdate.bind(store);
      store.receiveUpdate = (id, update) => {
        receive(id, update);
        if (update.ack?.method === 'tasks.removeWorktree') hosts.h1.event({ type: 'task.removed', taskId: 't1' });
      };
    }
    const inspected = kit.parseWorktreeInspection({ exists: true, branchExists: true, merged: true, others: [] });
    const removal = store.removeTaskWorktree('h1', 't1', 'lane', inspected);
    if (outcome === 'event first') hosts.h1.event({ type: 'task.removed', taskId: 't1' });
    else hosts.h1.event({ type: 'task.removed', taskId: 'other' });
    const receipt = await removal;
    assert.deepEqual(receipt.kept, reply.kept ?? []);
    assert.deepEqual(receipt.saved, reply.saved ?? []);
    const title = outcome === 'older host' ? 'After removal' : undefined;
    assert.equal(store.taskViewFor('h1', 't1')?.summary.title, title);
    assert.equal(store.tasks.find(t => t.hostId === 'h1' && t.id === 't1')?.title, title);
    assert.equal(store.taskViewFor('h2', 't1').summary.title, ended.title);
  });
}

test('a session renamed on the computer keeps that name when it is opened', async () => {
  const { store, hosts } = connect('h1');
  const names = () => [store.sessions.find((s) => s.id === 'h1/s1')?.title, store.activeSummary?.title];
  hosts.h1.answers['sessions.watch'] = {};
  // The thread carries the title the agent gave, the summary the one the user gave.
  hosts.h1.answers['sessions.open'] = { session: { ...summary('s1'), title: 'Agent title' }, entries: [], seq: 1 };
  hosts.h1.event({ type: 'session.summary', summary: { ...summary('s1'), title: 'Renamed' } });

  await store.openSession('h1/s1');
  await settle();
  assert.equal(store.threads['h1/s1']?.title, 'Agent title');
  assert.deepEqual(names(), ['Renamed', 'Renamed']);

  hosts.h1.event({ type: 'session.patches', batch: { sessionId: 's1', seq: 2,
    patches: [{ op: 'session.update', changes: { title: 'Agent title 2' } }] } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(store.threads['h1/s1']?.title, 'Agent title 2');
  assert.deepEqual(names(), ['Renamed', 'Renamed']);

  hosts.h1.event({ type: 'session.summary', summary: { ...summary('s1'), title: 'Renamed again' } });
  assert.deepEqual(names(), ['Renamed again', 'Renamed again']);
});

test('a late browser tab list cannot roll back a live request or cross a reconnect', async () => {
  const { store, hosts } = connect('h1');
  const tab = { id: 't', control: 'asks', asks: { entryId: 'old', title: 'Log in' } };
  hosts.h1.answers['browser.tabs'] = { tabs: [tab] };
  const fresh = { ...tab, asks: { ...tab.asks, entryId: 'new' } };
  const read = store.refreshBrowserTabs('h1/s1');
  hosts.h1.event({ type: 'browser.tabs', sessionId: 's1', tabs: [fresh] });
  assert.equal((await read)[0].asks.entryId, 'new');
  assert.equal(store.browserTabsForSession('h1/s1')[0].asks.entryId, 'new');
  const stale = store.refreshBrowserTabs('h1/s1');
  store.accountConnectionEpoch++;
  await stale;
  assert.equal(store.browserTabsForSession('h1/s1')[0].asks.entryId, 'new');
  await store.refreshBrowserTabs('h1/s1');
  assert.equal(store.browserTabsForSession('h1/s1')[0].asks.entryId, 'old');
});

test('projects, routines, browser tabs and the star follow the computer they came from', () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.event({ type: 'projects.changed', ...EVENTS['projects.changed'] });
  hosts.h1.event({ type: 'routine.changed', routine: routine() });
  hosts.h1.event({ type: 'browser.tabs', ...EVENTS['browser.tabs'] });
  hosts.h1.event({ type: 'star.changed', ...EVENTS['star.changed'] });
  assert.deepEqual(store.hostProjectsByHost.h1.map((p) => p.path), ['/demo']);
  assert.equal(store.hostProjectsByHost.h2, undefined);
  assert.deepEqual(store.routines.map((r) => r.hostId), ['h1']);
  assert.equal(store.browserTabsForSession('h1/s1').length, 1);
  assert.equal(store.browserTabsForSession('h2/s1').length, 0);
  assert.equal(store.starHostId(), 'h1');
  hosts.h1.event({ type: 'routine.removed', routineId: 'r1' });
  assert.deepEqual(store.routines, []);
});

test('routine consent checks the current target even when a list reply arrives after a change', async () => {
  for (const stage of ['during read', 'after read', 'removed', 'reconnected', 'other host']) {
    const { store, hosts } = connect('h1', 'h2');
    const original = routine({ botId: 'bot', scope: { level: 'commands', web: false } });
    const changed = { type: 'routine.changed', routine: { ...original, prompt: 'New', updatedAt: AT + 1 } };
    hosts.h1.event({ type: 'routine.changed', routine: original });
    hosts.h1.answers['routines.list'] = { routines: [original], problem: null };
    const current = () => store.routineFor('h1', original.id);
    const sent = [];
    const outcome = await executeRoutineFullAccessGrant(current(), {
      isReady: () => true, currentRoutine: current, features: () => ['bot-routine-full-access'],
      verify: async () => true,
      fetchFresh: async () => {
        const reply = store.fetchFreshRoutine('h1', original.id);
        if (stage === 'during read') hosts.h1.event(changed);
        if (stage === 'removed') hosts.h1.event({ type: 'routine.removed', routineId: original.id });
        if (stage === 'reconnected') store.accountConnectionEpoch++;
        if (stage === 'other host') hosts.h2.event(changed);
        const fresh = await reply;
        if (stage === 'after read') hosts.h1.event(changed);
        return fresh;
      },
      submit: async patch => { sent.push(patch); },
    });
    assert.equal(sent.length, stage === 'other host' ? 1 : 0, stage);
    if (stage === 'removed') assert.equal(current(), undefined);
    if (stage === 'during read' || stage === 'after read') {
      assert.equal(current().prompt, 'New');
      assert.equal(outcome, 'target_changed');
    }
  }
});

test('an older routine refresh keeps edits and removals while loading the other rows', async () => {
  const { store, hosts } = connect('h1');
  hosts.h1.answers['routines.list'] = { routines: [routine(), routine({ id: 'gone' }), routine({ id: 'other' })], problem: null };
  const reading = store.refreshRoutines('h1');
  hosts.h1.event({ type: 'routine.changed', routine: routine({ prompt: 'New' }) });
  hosts.h1.event({ type: 'routine.removed', routineId: 'gone' });
  await reading;
  assert.equal(store.routineFor('h1', 'r1').prompt, 'New');
  assert.equal(store.routineFor('h1', 'gone'), undefined);
  assert.ok(store.routineFor('h1', 'other'));
});

test('each computer’s time zone comes with its routines, even when it has none', async () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.answers['routines.list'] = { routines: [], problem: null, timeZone: 'Asia/Tokyo' };
  hosts.h2.answers['routines.list'] = { routines: [routine()], problem: null, timeZone: 'America/New_York' };
  await store.refreshRoutines('h1');
  await store.refreshRoutines('h2');
  assert.deepEqual(store.routineZoneByHost, { h1: 'Asia/Tokyo', h2: 'America/New_York' });

  // A computer can move to another zone. One that stops saying its zone has none.
  hosts.h1.answers['routines.list'] = { routines: [], problem: null, timeZone: 'Asia/Kolkata' };
  hosts.h2.answers['routines.list'] = { routines: [routine()], problem: null };
  await store.refreshRoutines('h1');
  await store.refreshRoutines('h2');
  assert.deepEqual(store.routineZoneByHost, { h1: 'Asia/Kolkata' });

  // A read that fails keeps what the last one said.
  delete hosts.h1.answers['routines.list'];
  await store.refreshRoutines('h1');
  assert.deepEqual(store.routineZoneByHost, { h1: 'Asia/Kolkata' });

  store.demoHosts.add('h1');
  await store.removeHost('h1');
  assert.deepEqual(store.routineZoneByHost, {});
});

test('changed workflows and providers are read again from the computer that changed', async () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.event({ type: 'workflows.changed' });
  hosts.h1.event({ type: 'providers.changed' });
  hosts.h1.event({ type: 'agentProviders.changed', agentId: 'codex' });
  await settle();
  assert.deepEqual(hosts.h1.asked.sort(), ['agentProviders.listAll', 'providers.list', 'workflows.list']);
  assert.deepEqual(hosts.h2.asked, []);
  assert.ok(store);
});

test('coming to the front reads the lists of every connected computer again', async () => {
  const { store, hosts } = connect('h1', 'h2');
  hosts.h1.event({ type: 'task.changed', task: task('gone') });
  hosts.h1.event({ type: 'task.changed', task: task('t1') });
  hosts.h1.answers['tasks.list'] = [task('t1', { needsYou: false, updatedAt: AT + 5 })];
  hosts.h1.answers['tasks.get'] = task('t1', { needsYou: false, updatedAt: AT + 5 });
  store.hosts[1].signal = 'offline';

  store.setForeground(true);
  await settle();
  assert.deepEqual(hosts.h1.asked, [], 'it was in front already');

  store.setForeground(false);
  store.setForeground(true);
  await settle();
  for (const method of ['tasks.list', 'routines.list', 'workflows.list', 'projects.list', 'providers.list']) {
    assert.ok(hosts.h1.asked.includes(method), method);
  }
  assert.deepEqual(hosts.h2.asked, [], 'a computer that is away is read when it connects');
  assert.deepEqual(store.tasks.map((t) => [t.id, t.needsYou]), [['t1', false]]);
  assert.equal(store.taskViewFor('h1', 't1').summary.needsYou, false);
  assert.equal(store.taskViewFor('h1', 'gone'), undefined);
});

test('the end of a routine run is told once, and an old run sent again changes nothing', () => {
  const { store, hosts } = connect('h1');
  const told = [];
  store.onTurnCompleted = (event) => told.push([event.isError, event.sessionId]);
  const send = (value) => hosts.h1.event({ type: 'routine.run', run: value });
  hosts.h1.event({ type: 'routine.changed', routine: routine() });
  store.routineRunsByKey = { 'h1/r1': [] };

  send(run('a'));
  const failed = run('a', { status: 'failed', endedAt: AT + 10, error: { message: 'No agent' } });
  send(failed);
  send(failed);
  assert.deepEqual(told, [[true, '']]);

  // The end of its turn tells about a run with a session, unless it was stopped for time.
  send(run('b', { startedAt: AT + 20, sessionId: 's1' }));
  send(run('b', { startedAt: AT + 20, sessionId: 's1', status: 'succeeded', endedAt: AT + 30 }));
  assert.equal(told.length, 1);
  send(run('c', { startedAt: AT + 40, sessionId: 's2' }));
  send(run('c', { startedAt: AT + 40, sessionId: 's2', status: 'timed_out', endedAt: AT + 50 }));
  assert.deepEqual(told[1], [true, 'h1/s2']);

  send(run('b', { startedAt: AT + 20, status: 'succeeded', endedAt: AT + 30 }));
  send(run('older', { startedAt: AT - 90, status: 'succeeded', endedAt: AT - 80 }));
  assert.equal(told.length, 2);
  assert.equal(store.routines[0].lastRun.id, 'c');
  assert.deepEqual(store.routineRunsFor('h1', 'r1').map((r) => r.id), ['c', 'b', 'a']);
});

test('finished and failed turn notifications follow host attention events, with legacy fallback for old hosts', () => {
  const { store, hosts } = connect('modern', 'legacy');
  store.hosts[0].version = '0.2.18';
  store.hosts[1].version = '0.2.13';
  const told = [];
  store.onTurnCompleted = (event) => told.push(event);

  // Modern host: sub-session and Bot work finish/fail without host attention -> no notification.
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('sub1'), origin: 'subagent', parentId: 'p1', status: 'running' },
  });
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('sub1'), origin: 'subagent', parentId: 'p1', status: 'ready', lastTurn: { reason: 'end_turn', endedAt: AT + 10 } },
  });
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('bw1'), origin: 'bot_work', status: 'running' },
  });
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('bw1'), origin: 'bot_work', status: 'failed', attention: 'error' },
  });
  assert.deepEqual(told, [], 'modern host without attention event must stay silent');

  // Modern host: when the host sends an attention event, notify with its title/body.
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('u1'), status: 'ready', attention: 'unread', title: 'Main chat' },
  });
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'turn-ended', sessionId: 'u1', title: 'Main chat', body: 'Edited 1 file' },
  });
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'error', sessionId: 'bw1', title: 'Bot work', body: 'Command failed' },
  });
  // Permission attention does not go through onTurnCompleted (approvals notify via waiting items).
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'permission', sessionId: 'bw1', title: 'Bot work', body: 'Run git status' },
  });
  assert.deepEqual(
    told.map((e) => [e.hostId, e.sessionId, e.isError, e.notice, e.summaryText]),
    [
      ['modern', 'modern/u1', false, 'finished', 'Edited 1 file'],
      ['modern', 'modern/bw1', true, 'failed', 'Command failed'],
    ],
  );

  // Muted session or disabled host choices suppresses host attention turn notices.
  store.mutedSessionsByHost = { modern: ['u1'] };
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'turn-ended', sessionId: 'u1', title: 'Main chat', body: 'Again' },
  });
  assert.equal(told.length, 2, 'muted session must not notify');

  store.mutedSessionsByHost = {};
  store.hostNotificationsByHost = {
    modern: {
      choices: { permission: true, turnEnded: false, errors: false, routines: true, onlyAway: false, details: true, muted: [] },
      hasTarget: true,
      signedIn: true,
    },
  };
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'turn-ended', sessionId: 'u1', title: 'Main chat', body: 'Off' },
  });
  hosts.modern.event({
    type: 'attention',
    attention: { kind: 'error', sessionId: 'bw1', title: 'Bot work', body: 'Off' },
  });
  assert.equal(told.length, 2, 'disabled host choices must suppress turn-ended and error notices');

  // Quiet background-task updates still flow on modern hosts so an already-shown notice updates in place.
  store.hostNotificationsByHost = {};
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('bg1'), status: 'ready', stillRunning: { commands: 2, subagents: 0, monitors: 0, workflows: 0, scheduled: 0, unnamed: false } },
  });
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('bg1'), status: 'ready', stillRunning: { commands: 1, subagents: 0, monitors: 0, workflows: 0, scheduled: 0, unnamed: false } },
  });
  hosts.modern.event({
    type: 'session.summary',
    summary: { ...summary('bg1'), status: 'ready', stillRunning: null },
  });
  assert.deepEqual(
    told.slice(2).map((e) => [e.sessionId, e.notice]),
    [['modern/bg1', 'left'], ['modern/bg1', 'allDone']],
  );

  // Legacy host without attention events: falls back to session-list turn completion diffs.
  hosts.legacy.event({
    type: 'session.summary',
    summary: { ...summary('old1'), status: 'running' },
  });
  hosts.legacy.event({
    type: 'session.summary',
    summary: { ...summary('old1'), status: 'ready', lastTurn: { reason: 'end_turn', endedAt: AT + 20 } },
  });
  assert.deepEqual(
    told.slice(4).map((e) => [e.hostId, e.sessionId, e.isError, e.notice]),
    [['legacy', 'legacy/old1', false, 'finished']],
  );
});

test('a workflow that ended is told as a finished turn is, and one that waits is left to the waiting list', () => {
  const { store, hosts } = connect('modern');
  store.hosts[0].version = '0.2.17';
  const told = [];
  store.onTurnCompleted = (event) => told.push(event);
  const send = (kind) => hosts.modern.event({
    type: 'attention', attention: { kind, taskId: 't1', title: 'Ship it is done', body: 'Review · 3 steps' },
  });
  send('task-needs-you');
  assert.deepEqual(told, []);

  send('task-ended');
  assert.deepEqual(
    told.map((e) => [e.hostId, e.sessionId, e.taskId, e.sessionTitle, e.summaryText, e.isError]),
    [['modern', '', 't1', 'Ship it is done', 'Review · 3 steps', false]],
  );

  const choices = { permission: true, turnEnded: true, errors: true, routines: false, onlyAway: false, details: true, muted: [] };
  store.hostNotificationsByHost = { modern: { choices: { ...choices, turnEnded: false }, hasTarget: true, signedIn: true } };
  send('task-ended');
  assert.equal(told.length, 1, 'finished turns are off for this computer');
  store.hostNotificationsByHost = { modern: { choices, hasTarget: true, signedIn: true } };
  send('task-ended');
  assert.equal(told.length, 2);
  const previous = kit.shownLanguage();
  try {
    kit.setShownLanguage('zh-CN');
    hosts.modern.event({ type: 'attention', attention: {
      kind: 'task-ended', taskId: 't1', sessionId: 'step', title: 'Review was cancelled', body: 'Ship · 2 steps',
      titleTemplate: { key: 'tasks.cancelled', params: { title: 'Review' } },
      bodyTemplate: { key: 'tasks.endedBody', params: { workflow: 'Ship', steps: 2 } },
    } });
    assert.deepEqual([told[2].sessionTitle, told[2].summaryText], ['Review 已取消', 'Ship · 2 步']);
  } finally {
    kit.setShownLanguage(previous);
  }
  choices.details = false;
  send('task-ended');
  assert.deepEqual([told[3].taskId, told[3].sessionTitle, told[3].summaryText], ['t1', '', '']);
});

test('routine board uses its own connected host, ready thread and separate summary', async () => {
  const { store, hosts } = connect('h1', 'h2');
  const id = 'h2/run';
  store.routineSessions.set(id, { ...summary(id), hostId: 'h2', origin: 'routine', stillRunning: { subagents: 2 } });
  store.activeSessionId = id;
  store.threads[id] = {
    sessionId: id, entries: [], queuedMessages: [],
    background: [{ id: 'job', title: 'Build', status: 'running', kind: 'shell' }],
  };
  const board = () => store.boardWork(id);
  assert.equal(store.findSession(id), undefined);
  assert.equal(board().live, false);
  store.readySession = 'h1/run';
  assert.equal(board().live, false);
  store.readySession = id;
  assert.equal(board().status, 'updating');
  const wire = store.clients.get('h2').wire;
  wire.receive({ type: 'response', id: wire.listSessions().id, result: [] });
  assert.equal(board().live, true);
  assert.equal(board().runningCount, 3);
  assert.equal(store.isLive(id), false);
  const { load, controls, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const strings = load('theme/Strings.ets', kit);
  const { boardStatusLabel } = load('yuyu/BoardStrings.ets', strings);
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    ...kit, boardStatusLabel, scaledFont: n => n, sessionStrings: () => ({ stopAction: 'Stop' }),
  });
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    panel: 'board', embedded: true, sessionId: id, palette: {}, strings: { language: 'en' }, store,
  });
  assert.match(textOn(sheet), /Build.*Running/);
  const stop = controls(sheet).find(c => c.label === 'Stop');
  assert.ok(stop);
  store.hosts[1].signal = 'reconnecting';
  assert.equal(board().live, false);
  assert.match(textOn(sheet), /Connecting…/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  stop.press();
  assert.deepEqual(hosts.h2.asked, []);
  store.hosts[1].signal = 'connected';
  store.readySession = null;
  assert.equal(board().live, false);
  store.readySession = id;
  store.threads[id].sessionId = 'h1/run';
  assert.equal(board().live, false);
  store.threads[id].sessionId = id;
  assert.equal(board().live, true);
  hosts.h2.answers['sessions.stopTask'] = null;
  controls(sheet).find(c => c.label === 'Stop').press();
  await settle();
  assert.deepEqual(hosts.h2.asked, ['sessions.stopTask']);
  assert.deepEqual(hosts.h1.asked, []);
  store.threads[id].background.push({ id: 'job', title: 'Build', status: 'stopped', kind: 'shell' });
  assert.match(textOn(sheet), /Build.*Stopped/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  assert.equal(await store.stopBackgroundTask(id, 'job'), false);
  store.clients.delete('h2');
  assert.equal(board().live, false);
  assert.equal(store.findSession(id), undefined);
});
