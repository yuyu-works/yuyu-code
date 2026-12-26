import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';

const kinds = ['Sessions', 'PlanLimits', 'Usage', 'Overview', 'Bot', 'Bots', 'Project', 'Projects'];
const account = id => id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' };

for (const [event, server, user] of [['sign out', 'a', null], ['switch account', 'a', '2'], ['switch server', 'b', '1']]) {
  test(event + ' erases every kind before a pending refresh can render old data', async () => {
    const files = new Map();
    const gate = Promise.withResolvers();
    let last;
    let concurrent = 0;
    const feed = new SessionCardFeed({
      save(value, name) {
        if (value === null) files.delete(name);
        else files.set(name, value);
        return true;
      },
      async refresh(latest) {
        assert.equal(++concurrent, 1);
        await gate.promise;
        last = kinds.map(name => latest(name));
        concurrent--;
      },
    });
    feed.observe('a', account('1'));
    for (const name of kinds) feed.publish(name, { updatedAt: 1, rows: [] });
    assert.deepEqual([...files.keys()], kinds);
    feed.observe(server, account(user));
    assert.equal(files.size, 0);
    gate.resolve();
    await settle();
    assert.deepEqual(last, kinds.map(() => null));
  });
}
