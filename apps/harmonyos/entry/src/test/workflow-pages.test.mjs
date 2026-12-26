import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuWorkflowText.ts';

const parts = { ...kit, ...copy, ...load('theme/WorkflowStrings.ets', kit) };
const { TaskScreen } = load('pages/TaskScreen.ets', parts);

test('a task with no view distinguishes offline from a failed read and retries the same task', async () => {
  const reads = [];
  const store = { isHostConnected: () => false, tasks: [], taskViewFor: () => undefined,
    loadTaskView: async (...args) => reads.push(args) };
  const page = Object.assign(new TaskScreen.struct(), { hostId: 'mac', taskId: 'release', palette: {}, store });
  assert.match(textOn(page), /Offline/);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  store.isHostConnected = () => true;
  assert.match(textOn(page), /Couldn't open this task/);
  controls(page).find(c => c.label === 'Retry').press();
  assert.deepEqual(reads, [['mac', 'release']]);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  await settle();
  assert.match(textOn(page), /Couldn't open this task/);
});
