import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRoutine } from '../main/ets/state/RoutineProtocol.ts';
import { openApp } from './app-store.mjs';

test('direct copies drop Bot fields only after the current list confirms deletion', async () => {
  for (const loaded of [false, true]) {
    const { store, answers, calls } = openApp();
    const source = parseRoutine({
      id: 'original', name: 'Daily', prompt: 'Review', agentId: 'codex', botId: 'ops',
      inheritBotAgent: true, reportPolicy: 'never', readRoots: ['/docs'],
    }, 'h1');
    if (loaded) {
      store.refreshHostBotMeta = async () => {};
      answers['bots.list'] = { botList: { bots: [], requests: [], channels: [] } };
      await store.refreshBots('h1');
    }
    assert.equal(store.hasCurrentBotList('h1'), loaded);
    answers['routines.create'] = { routineChanged: { ...source, id: 'copy', enabled: false } };
    await store.duplicateRoutine('h1', source, 'copy');
    const { params } = calls.find(call => call.method === 'routines.create');
    assert.equal(params.botId, loaded ? undefined : 'ops');
    assert.equal(params.inheritBotAgent, loaded ? undefined : true);
    assert.equal(params.reportPolicy, loaded ? undefined : 'never');
    assert.deepEqual(params.readRoots, ['/docs']);
    assert.equal(params.enabled, false);
  }
});

test('both layouts require a confirmed off copy and never repeat creation', async () => {
  for (const layout of [false, true]) {
    for (const enabled of [undefined, false, true]) {
      const { store } = openApp(new Map(), { IOS_PARITY_UI: layout });
      const client = store.clients.get('h1');
      const calls = [];
      client.call = async request => {
        calls.push(request);
        const result = { id: 'copy', name: 'Daily copy' };
        if (request.method === 'routines.update') result.enabled = false;
        else if (enabled !== undefined) result.enabled = enabled;
        return client.wire.receive({ type: 'response', id: request.id, result });
      };
      const source = parseRoutine({ id: 'original', name: 'Daily', prompt: 'Review', enabled: true }, 'h1');
      const copy = store.duplicateRoutine('h1', source, 'copy');
      if (enabled === undefined) await assert.rejects(copy, /copy may still be on/i);
      else assert.equal((await copy).enabled, false);
      assert.equal(calls[0].params.enabled, false);
      assert.deepEqual(calls.map(call => call.method), enabled ? ['routines.create', 'routines.update'] : ['routines.create']);
      if (enabled) assert.deepEqual(calls[1].params, { routineId: 'copy', changes: { enabled: false } });
    }
  }
});
