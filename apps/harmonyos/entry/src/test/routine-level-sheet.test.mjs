import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { yuyuRoutineText } from '../main/ets/yuyu/YuyuRoutineText.ts';
import { open, load, controls, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const { YuyuRoutineLevelSheet } = load('yuyu/parity/YuyuRoutineLevelSheet.ets', {
  ...protocol, ...cards, ...load('theme/RoutineStrings.ets', kit), yuyuRoutineText, scaledFont: n => n,
});

test('full access stays a draft until confirmed and disappears without host support', () => {
  const writes = [];
  const initial = { botId: 'bot', scope: { level: 'commands', web: false } };
  const sheet = open(YuyuRoutineLevelSheet, { palette: {}, initial, showFull: true, onSave: s => writes.push(s) });
  controls(sheet).find(c => c.label.startsWith('Full access')).press();
  sheet.onCancel();
  assert.deepEqual(writes, []);
  assert.match(textOn(sheet), /Scheduled runs/);
  sheet.showFull = false;
  sheet.save();
  assert.deepEqual(writes, []);
  assert.doesNotMatch(textOn(sheet), /Full access/);
  sheet.showFull = true;
  sheet.save();
  assert.deepEqual(writes, ['full']);
  assert.equal(initial.botFullAccess, undefined);
});

test('an unknown access level cannot silently turn into the fallback permission', () => {
  const writes = [];
  const initial = { scope: { level: 'read', web: false }, unknownScope: true };
  const sheet = open(YuyuRoutineLevelSheet, { palette: {}, initial, onSave: value => writes.push(value) });
  sheet.save();
  assert.deepEqual(writes, []);
  controls(sheet).find(c => c.label.startsWith('Read only')).press();
  sheet.save();
  assert.deepEqual(writes, ['read']);
});
