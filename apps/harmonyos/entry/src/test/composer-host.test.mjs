import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp } from './app-store.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));

function computers() {
  const { store } = openApp();
  store.pruneExpiredPairingRequests = () => {};
  store.hosts = ['a', 'b'].map(id => ({ id, name: id, signal: 'connected', connection: 'direct' }));
  const connect = id => {
    const calls = [];
    const client = new HostSessions(id, id, async raw => calls.push(JSON.parse(raw)), update => store.receiveUpdate(id, update));
    store.clients.set(id, client);
    store.connections.set(id, { connectionGeneration: 1 });
    return {
      calls,
      event: event => client.receive({ type: 'event', event }),
      answer: (index, result) => client.receive({ type: 'response', id: calls[index].id, result }),
      reject: (index, code) => client.receive({ type: 'error', id: calls[index].id, error: { code, message: code } }),
    };
  };
  return { store, a: connect('a'), b: connect('b'), connect };
}

const command = (name, id) => ({ name, description: 'test', origin: id ? { kind: 'plugin', name: 'kit', id } : { kind: 'user' } });

test('command requests coalesce per computer and ignore old connections after switching', async () => {
  const { store, a, b, connect } = computers();
  const old = store.refreshCommands('a');
  void store.refreshCommands('a');
  const other = store.refreshCommands('b');
  assert.deepEqual(a.calls.map(c => [c.method, c.params]), [['commands.list', null]]);
  b.answer(0, { commands: [command('run', 'one'), command('run', 'two'), command('mine'), { name: 'invalid' }] });
  await other;
  assert.deepEqual(store.commandsByHost.b.map(c => [c.name, c.qualifier, c.pluginId]),
    [['run', 'kit', 'one'], ['run', 'kit', 'two'], ['mine', 'user', undefined]]);
  const next = connect('a');
  const latest = store.refreshCommands('a');
  next.answer(0, { commands: [command('fresh')] });
  await latest;
  a.answer(0, { commands: [command('old')] });
  await old;
  assert.deepEqual(store.commandsByHost.a.map(c => c.name), ['fresh']);
  b.event({ type: 'plugins.changed', plugins: [] });
  assert.equal(b.calls[1].method, 'commands.list');
  b.answer(1, { commands: [] });
  await tick();
  assert.deepEqual(store.commandsByHost.b, []);
  const detached = store.refreshCommands('a');
  store.connections.get('a').connectionGeneration++;
  next.answer(1, { commands: [command('late')] });
  await detached;
  assert.notEqual(store.commandsByHost.a?.[0]?.name, 'late');
});

test('an agent option event survives a stale list while other agents and computers still update', async () => {
  const { store, a, b } = computers();
  const first = store.refreshAgentOptions('a');
  const second = store.refreshAgentOptions('b');
  a.event({ type: 'agent.options', options: { agentId: 'pi', startMode: 'fresh' } });
  b.answer(0, [{ agentId: 'pi', startMode: 'other' }]);
  a.answer(0, [{ agentId: 'pi', startMode: 'old' }, { agentId: 'codex', startMode: 'kept' }]);
  await Promise.all([first, second]);
  const modes = () => store.agentOptionsByHost.a.map(o => o.startMode).sort();
  assert.deepEqual(modes(), ['fresh', 'kept']);
  a.event({ type: 'agent.options', options: { agentId: 'pi', startMode: 'newer' } });
  a.event({ type: 'agent.options', options: {} });
  assert.deepEqual(modes(), ['kept', 'newer']);
  assert.equal(store.agentOptionsByHost.b[0].startMode, 'other');
});
