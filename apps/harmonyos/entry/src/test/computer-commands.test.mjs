import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { harnessesToAddTo } from '../main/ets/state/HostAgentsProtocol.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { yuyuAgentText } from '../main/ets/yuyu/YuyuAgentText.ts';

const { HostAgentsPage } = load('pages/HostAgentsPage.ets', {
  ...load('theme/HostAdminStrings.ets'), harnessesToAddTo, yuyuAgentText, rpcFailureWords, scaledFont: n => n,
});

test('computer commands separate user prompts from plugins and never borrow another host’s list', async () => {
  const reads = [];
  const store = {
    isHostConnected: () => true, refreshCommands: async id => reads.push(id),
    hostRichAgentsByHost: {}, commandLoadsByHost: {}, commandsByHost: { other: [{ name: 'hidden' }] },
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

test('command hints update in place and a retry keeps useful results until it succeeds', async () => {
  const store = {
    isHostConnected: () => true, hostRichAgentsByHost: {}, commandLoadsByHost: {},
    commandsByHost: { work: [{ name: 'ship', description: '', inputHint: '<version>', qualifier: 'user' }] },
    async refreshCommands(id) {
      assert.equal(id, 'work');
      store.commandLoadsByHost = { work: { loading: true } };
    },
  };
  const page = Object.assign(new HostAgentsPage.struct(), {
    hostId: 'work', commandsOpen: true, palette: {}, strings: { language: 'en' }, store,
  });
  assert.match(textOn(page), /\/ship.*<version>/);
  store.commandLoadsByHost = { work: { loading: false, error: new HostCallError('timeout', 'timeout') } };
  assert.match(textOn(page), /timed out/);
  assert.match(textOn(page), /<version>/);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /请求超时/);
  controls(page).find(row => row.label.includes('重试')).press();
  await settle();
  assert.doesNotMatch(textOn(page), /请求超时/);
  store.commandsByHost = { work: [{ name: 'ship', description: '', inputHint: '[branch]', qualifier: 'user' }] };
  store.commandLoadsByHost = {};
  assert.match(textOn(page), /\/ship.*\[branch\]/);
  assert.doesNotMatch(textOn(page), /<version>|重试/);
});
