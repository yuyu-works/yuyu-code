import assert from 'node:assert/strict';
import test from 'node:test';
import { appLockLaunch } from '../main/ets/model/AppLockLaunch.ts';

test('app lock launch distinguishes a missing choice from a failed read', () => {
  for (const noAuth of [false, true]) {
    const off = { enabled: false, locked: false, readFailed: false };
    assert.deepEqual(appLockLaunch('missing', noAuth), off);
    assert.deepEqual(appLockLaunch(false, noAuth), off);
    assert.deepEqual(appLockLaunch(true, noAuth), { enabled: true, locked: !noAuth, readFailed: false });
    assert.deepEqual(appLockLaunch('failed', noAuth), { enabled: true, locked: true, readFailed: true });
  }
});
