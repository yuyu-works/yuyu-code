import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { yuyuAgentText } from '../main/ets/yuyu/YuyuAgentText.ts';

const { HostAgentsPage } = load('pages/HostAgentsPage.ets', {
  ...load('theme/HostAdminStrings.ets'), yuyuAgentText, scaledFont: n => n,
});

test('computer commands separate user prompts from plugins and never borrow another host’s list', async () => {
  const reads = [];
  const store = {
    isHostConnected: () => true, refreshCommands: async id => reads.push(id),
    hostRichAgentsByHost: {}, commandsByHost: { other: [{ name: 'hidden' }] },
  };
  const page = Object.assign(new HostAgentsPage.struct(), { hostId: 'work', palette: {}, strings: { language: 'en' }, store });
  controls(page).find(c => c.label.includes('Your commands')).press();
  assert.deepEqual(reads, ['work']);
  await settle();
  assert.match(textOn(page), /Couldn't read commands/);
  store.commandsByHost.work = [];
  assert.match(textOn(page), /No commands yet/);
  store.commandsByHost.work = [
    { name: 'review', description: 'Check files', qualifier: 'user', pluginId: 'plugin' },
    { name: 'build', description: 'Build project', qualifier: 'user' },
  ];
  assert.match(textOn(page), /Yours.*1.*\/build.*Build project.*From plugins.*1.*\/review.*Check files/);
  assert.doesNotMatch(textOn(page), /hidden/);
  store.isHostConnected = () => false;
  assert.match(textOn(page), /Offline/);
  assert.doesNotMatch(textOn(page), /Check files/);
});
