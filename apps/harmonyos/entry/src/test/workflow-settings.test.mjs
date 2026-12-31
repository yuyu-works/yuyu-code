import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { openApp } from './app-store.mjs';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '@yuyu/kit';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parseWorkflowSettings } from '../main/ets/state/WorkflowProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';

test('the wire preserves supported step limits and never invents controls on older computers', () => {
  const wire = new LiveSessions('h1', 'Mac');
  for (const value of [1, 12, 0, 13, 2.5, '4', undefined]) {
    const request = wire.getHostSettings();
    const result = { workflow: { maxWorkingSteps: value } };
    const reply = wire.receive({ type: 'response', id: request.id, result });
    assert.equal(reply.hostSettings.workflow.maxWorkingSteps, [1, 12].includes(value) ? value : undefined);
  }
  const patch = { workflow: { maxWorkingSteps: 7 } };
  assert.deepEqual(wire.updateHostSettings(patch).params, { patch });
  assert.equal(parseWorkflowSettings({}), undefined);
  assert.deepEqual(parseWorkflowSettings({ suggest: false, agents: [{ agentId: 'old' }] }),
    { suggest: false, agents: [] });
});

test('the library passes the selected computer to the workflow controls', () => {
  let shown;
  const { store } = openApp();
  const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', {
    ...kit, ...load('theme/Strings.ets'), ...load('theme/WorkflowStrings.ets', kit), WorkflowRunSettings(props) { shown = props; },
  });
  const page = Object.assign(new WorkflowLibraryPage.struct(), { store, hostId: 'h1', palette: {}, lang: 'en' });
  textOn(page);
  assert.equal(shown?.hostId, 'h1');
  page.hostId = 'h2';
  textOn(page);
  assert.equal(shown.hostId, 'h2');
});

async function fixture() {
  const lock = { lockCount: 0, isLocked: false };
  const account = { state: { status: 'signedIn', reading: { account: { id: 'me' } } }, sessionGeneration: 1 };
  const { store } = openApp(new Map(), { accountSession: account, securityLock: lock });
  const host = 'h1';
  const client = store.clients.get(host);
  const state = {
    pairing: 'original', limit: 3, suggest: true,
    agents: [{ agentId: 'codex', allowed: true, byDefault: true },
      { agentId: 'paid', allowed: false, byDefault: false }],
  };
  store.hostPairingKey = () => state.pairing;
  store.agentDisplayName = (_host, id) => id;
  const writes = [];
  const reads = [];
  client.call = async (req, _, current, mode) => {
    let result;
    const writing = ['workflows.setSettings', 'settings.update'].includes(req.method);
    if (writing) {
      writes.push({ req, current, mode });
      if (state.send) return state.send(current);
      if (req.params.suggest !== undefined) state.suggest = req.params.suggest;
      if (req.params.patch) state.limit = req.params.patch.workflow.maxWorkingSteps;
      for (const [id, value] of Object.entries(req.params.autoPick ?? {})) {
        const agent = state.agents.find(a => a.agentId === id);
        agent.allowed = value ?? agent.byDefault;
      }
    } else reads.push(req.method);
    if (req.method.startsWith('workflows.')) result = { suggest: state.suggest, agents: state.agents };
    else result = { workflow: { maxWorkingSteps: state.limit } };
    return client.wire.receive({ type: 'response', id: req.id, result });
  };
  const { WorkflowRunSettings } = load('pages/WorkflowRunSettings.ets', { ...kit, HostCallError });
  const page = open(WorkflowRunSettings, { hostId: host, store, palette: {}, lang: 'en' });
  await tick();
  const action = label => {
    const row = controls(page).find(c => c.label.startsWith(label));
    assert.ok(row, label + ' missing from ' + textOn(page));
    return row.press;
  };
  const press = async label => { action(label)(); await tick(); };
  return { store, state, lock, account, writes, reads, page, press, action, client };
}

test('suggestions, step limits and individual Auto picks use separate patches and reset only overrides', async () => {
  const { page, press, writes } = await fixture();
  await press('Agents can suggest');
  assert.equal(page.settings.suggest, false);
  assert.match(String(textOn(page)), /Steps working at once/);
  assert.deepEqual(controls(page).map(c => c.label).filter(label => /^\d+$/.test(label)),
    Array.from({ length: 12 }, (_, i) => String(i + 1)));
  await press('12');
  assert.equal(page.limit, 12);
  await press('Agents Auto can pick');
  await press('paid');
  await press('Use the defaults');
  assert.deepEqual(writes.map(w => [w.req.method, w.req.params]), [
    ['workflows.setSettings', { suggest: false }],
    ['settings.update', { patch: { workflow: { maxWorkingSteps: 12 } } }],
    ['workflows.setSettings', { autoPick: { paid: true } }],
    ['workflows.setSettings', { autoPick: { paid: null } }],
  ]);
  assert.ok(writes.every(w => w.mode === 'noReplay'));
  assert.doesNotMatch(String(textOn(page)), /Use the defaults/);
});

test('queued settings writes require the same unlocked account, pairing, connection and page', async () => {
  for (const change of ['account', 'lock', 'pairing', 'connection', 'leave']) {
    const { page, store, state, account, lock, action, writes } = await fixture();
    let release;
    state.send = () => new Promise(resolve => { release = resolve; });
    const tap = action('Agents can suggest');
    tap();
    tap();
    assert.equal(writes.length, 1);
    const { current } = writes[0];
    assert.equal(current(), true);
    if (change === 'account') account.sessionGeneration++;
    if (change === 'lock') lock.lockCount++;
    if (change === 'pairing') state.pairing = 'new';
    if (change === 'connection') store.connections.get('h1').connectionGeneration = 2;
    if (change === 'leave') page.aboutToDisappear();
    assert.equal(current(), false, change);
    release({ workflowSettings: { suggest: false, agents: [] } });
    await tick();
    assert.notEqual(page.settings?.suggest, false, change);
  }
});

test('a refusal, missing reply or disconnect never leaves the attempted switch on screen or replays it', async () => {
  for (const failure of ['reject', 'missing', 'saved', 'offline']) {
    const { page, state, store, press, writes, reads } = await fixture();
    state.send = async () => {
      if (failure === 'offline') store.hosts = [{ ...store.hosts[0], signal: 'offline' }];
      if (failure === 'saved') state.suggest = false;
      if (failure === 'reject') throw new HostCallError('restricted', 'refused');
      return {};
    };
    await press('Agents can suggest');
    assert.match(String(textOn(page)), /declined|not confirmed|offline/i, failure);
    if (failure === 'offline') {
      store.hosts = [{ ...store.hosts[0], signal: 'connected' }];
      textOn(page);
      await tick();
    }
    assert.equal(page.settings?.suggest, failure !== 'saved', failure);
    assert.equal(writes.length, 1);
    assert.ok(reads.filter(r => r === 'workflows.settings').length >= 2);
  }
});

test('an unanswered write times out, checks the computer and never resends', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { page, client, state, writes, action } = await fixture();
  let rejectWrite;
  state.send = () => new Promise((_, reject) => { rejectWrite = reject; });
  client.cancelRequest = id => {
    assert.equal(id, writes[0].req.id);
    rejectWrite(new Error('timeout'));
  };
  action('Agents can suggest')();
  state.suggest = false;
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(page.settings.suggest, false);
  assert.match(String(textOn(page)), /not confirmed/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].current(), false);
});

test('an older computer can offer suggestions alone or the limit alone', async () => {
  const { page, state, writes, action } = await fixture();
  const stale = action('Agents can suggest');
  state.agents = undefined;
  state.limit = undefined;
  page.refreshed();
  await tick();
  assert.match(String(textOn(page)), /Agents can suggest/);
  assert.doesNotMatch(String(textOn(page)), /Agents Auto can pick|Steps working/);
  state.suggest = undefined;
  state.limit = 6;
  page.refreshed();
  await tick();
  assert.doesNotMatch(String(textOn(page)), /Agents can suggest|Agents Auto can pick/);
  assert.match(String(textOn(page)), /Steps working at once/);
  stale();
  assert.equal(writes.length, 0);
});

test('a computer that only accepts reads keeps the independent step limit', async () => {
  const { state, press, page } = await fixture();
  state.send = async () => { throw new HostCallError('unknown_method', 'Not supported'); };
  await press('Agents can suggest');
  assert.match(String(textOn(page)), /does not support/);
  page.refreshed();
  await tick();
  assert.doesNotMatch(String(textOn(page)), /Agents can suggest|Agents Auto can pick/);
  assert.match(String(textOn(page)), /Steps working at once/);
});
