import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const parts = { ...kit, scaledFont: (n, step) => n * (step === 6 ? 1.32 : 1), agentMarkMedia: () => null };
const cards = load('yuyu/parity/YuyuHomeCards.ets', parts);
const palette = {};

test('a reused card keeps the current copy, agent, stack and separate disclosure action', () => {
  const seen = [];
  const card = open(cards.YuyuHomeCard, {
    palette, data: { title: 'Old', subtitle: 'Done', agentId: 'codex' },
    onTap: () => seen.push('row'), onToggle: () => seen.push('toggle'), onLongPress: () => seen.push('menu'),
  });
  assert.match(textOn(card), /Old Done/);
  card.data = { title: 'All chats', subtitle: '2 more running', marks: ['aa', 'bb', 'aa', 'cc'],
    stacked: true, toggleLabel: 'Show fewer' };
  assert.match(textOn(card), /A B A C All chats 2 more running/);
  const actions = controls(card);
  actions.find(action => action.label.includes('All chats')).press();
  actions.find(action => action.label === 'chevron-up').press();
  actions.find(action => action.label.includes('All chats')).hold();
  assert.deepEqual(seen, ['row', 'toggle', 'menu']);
  card.data = { title: 'Work', subtitle: 'Running', tag: '4 sub-sessions', ring: ['run', 'wait'] };
  assert.equal(all(card, 'Canvas').length, 1);
  assert.match(textOn(card), /4 sub-sessions/);
});
