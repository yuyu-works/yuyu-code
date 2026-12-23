// A switch for a setting the computer keeps moves at once, and goes back with the reason when it is refused.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { all, load, open } from './ets-page.mjs';

const told = [];
const toastFailure = (request, language) => void request.catch((err) => told.push(rpcFailureWords(err, language)));
const { HostSwitch } = load('components/HostSwitch.ets', { toastFailure });
const isOn = (page) => all(page, 'Toggle').length === 1 && page.shown;
const tap = (page, on) => all(page, 'Toggle')[0].onChange[0](on);
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A switch on a computer whose answers the test gives. */
function setting(on) {
  const mac = { on, asked: [] };
  const page = open(HostSwitch, {
    on, palette: {}, language: 'zh-CN',
    current: () => mac.on,
    change: (next) => new Promise((resolve, reject) => mac.asked.push({
      next, allow: () => { mac.on = next; resolve(); }, refuse: () => reject(new HostCallError('internal', '磁盘满了')),
    })),
  });
  told.length = 0;
  return { mac, page };
}

test('it moves before the computer answers, and stays when it agrees', async () => {
  const { mac, page } = setting(false);
  tap(page, true);
  assert.equal(isOn(page), true);
  // ArkUI calls again when the switch is moved by the app.
  tap(page, true);
  assert.deepEqual(mac.asked.map(({ next }) => next), [true]);
  mac.asked[0].allow();
  await settled();
  assert.equal(isOn(page), true);
  assert.deepEqual(told, []);
});

test('it goes back when the computer refuses, and says why', async () => {
  const { mac, page } = setting(true);
  tap(page, false);
  assert.equal(isOn(page), false);
  mac.asked[0].refuse();
  await settled();
  assert.equal(isOn(page), true);
  assert.equal(told.length, 1);
  assert.match(told[0], /磁盘满了/);
});

test('an earlier refusal does not undo a later choice, and news waits for the answer', async () => {
  const { mac, page } = setting(false);
  tap(page, true);
  tap(page, false);
  tap(page, true);
  mac.asked[0].refuse();
  await settled();
  assert.equal(isOn(page), true);
  page.on = false;
  page.follow();
  assert.equal(isOn(page), true);
  mac.asked[1].allow();
  mac.asked[2].allow();
  await settled();
  assert.equal(isOn(page), true);
  page.follow();
  assert.equal(isOn(page), false);
});

test("the computer's settings pages use it, so none keeps a switch the computer refused", () => {
  const pages = new URL('../../../entry/src/main/ets/pages/', import.meta.url);
  for (const name of [...readdirSync(pages).filter((file) => /^Host\w+SettingsPage\.ets$/.test(file)),
    'HostUpdatesPage.ets', 'HostDiagnosticsPage.ets', 'HostMemoryPage.ets', 'RemoteAccessPage.ets',
    'BotSettingsPage.ets']) {
    assert.doesNotMatch(readFileSync(new URL(name, pages), 'utf8'), /ToggleType\.Switch/, name);
  }
  assert.ok(yuyuUiCopy('en').saveFailed.length > 0);
});
