// A Bot's notice card keeps to its width whatever the names on it are.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { all, load, open, textOn } from './ets-page.mjs';

const entry = (given) => ({
  id: 'n', botId: 'b', requestId: 'r', sourceKind: 'routine', sourceLabel: 'Nightly check', asked: 'Check the build',
  job: { title: 'Build check', projectName: 'app', status: 'done' }, ...given,
});
const shown = (given) => kit.botNoticeDisplay(entry(given), 'Routine');

test('a short routine name stays, and a prompt sent in its place does not', () => {
  assert.deepEqual(shown({}), { badge: 'Nightly check', sender: '', asked: 'Check the build', jobTitle: 'Build check' });
  assert.equal(shown({ sourceLabel: 'Look at every open pull request and say which can go' }).badge, 'Routine');
  assert.equal(shown({ sourceLabel: 'Check\nthe build' }).badge, 'Routine');
  assert.equal(shown({ sourceLabel: '每天早上检查一遍构建' }).badge, '每天早上检查一遍构建');
  assert.equal(shown({ sourceLabel: '每天早上检查一遍所有还没合并的请求' }).badge, 'Routine');
  assert.equal(shown({ sourceKind: 'channel', sourceLabel: ' team \n more' }).badge, 'team');
});

test('nothing is said twice, and names take one line', () => {
  assert.equal(shown({ senderLabel: 'nightly CHECK' }).sender, '');
  assert.equal(shown({ senderLabel: 'Check the build' }).sender, '');
  assert.equal(shown({ senderLabel: 'Ana\nLee' }).sender, 'Ana');
  assert.equal(shown({ asked: 'Tidy', sourceLabel: 'Tidy', job: { title: 'Tidy', projectName: '' } }).asked, '');
  assert.equal(shown({ job: { title: ' ', projectName: 'my\napp' } }).jobTitle, 'my app');
});

test('the badge has a widest size, and cuts the rest off', () => {
  const { BotSourceBadge } = load('components/BotBadges.ets', {
    ...kit, scaledFont: (size) => size, botChannelToneStyle: () => ({}), botStrings: () => ({}),
  });
  const page = open(BotSourceBadge, { kind: 'channel', label: 'A very long channel name', palette: {}, widest: 120 });
  assert.match(String(textOn(page)), /A very long channel name/);
  const [text] = all(page, 'Text');
  assert.equal(text.constraintSize[0].maxWidth, 120);
  assert.equal(text.maxLines[0], 1);
  assert.ok(text.textOverflow);
});
