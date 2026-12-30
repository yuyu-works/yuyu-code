import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { routinePermissionModeLabel, yuyuRoutineText } from '../main/ets/yuyu/YuyuRoutineText.ts';
import { open, load, controls, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const { YuyuRoutineLevelSheet } = load('yuyu/parity/YuyuRoutineLevelSheet.ets', {
  ...protocol, ...cards, ...load('theme/RoutineStrings.ets', kit), routinePermissionModeLabel, yuyuRoutineText, scaledFont: n => n,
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

test('standalone preset opens selected, shows red full-access warning without asking copy, and switches cleanly', () => {
  const cases = [
    ['full-access', 'Full access', '完全访问'],
    ['auto', 'Auto', '自动'],
    ['accept-edits', 'Accept edits', '接受编辑'],
    ['ask', 'Ask each time', '每次询问'],
    ['custom-tier', 'custom-tier', 'custom-tier'],
  ];
  for (const [mode, enTitle, zhTitle] of cases) {
    const writes = [];
    const initial = { scope: { level: 'commands', web: false }, permissionMode: mode };
    const enSheet = open(YuyuRoutineLevelSheet, { palette: {}, initial, lang: 'en', onSave: v => writes.push(v) });
    assert.match(textOn(enSheet), new RegExp(enTitle));
    if (mode === 'full-access') {
      assert.match(textOn(enSheet), /Scheduled runs and Run now can use Full access/);
      assert.match(textOn(enSheet), /A run stops at its time limit/);
      assert.doesNotMatch(textOn(enSheet), /Anything else needs your approval/);
    } else {
      assert.doesNotMatch(textOn(enSheet), /Scheduled runs and Run now can use Full access/);
      assert.match(textOn(enSheet), /Anything else needs your approval/);
    }
    enSheet.save();
    assert.deepEqual(writes, ['preset']);

    // Picking a scope tier and tapping back to the preset returns to 'preset'; picking commands emits 'commands'.
    controls(enSheet).find(c => c.label.startsWith('Edit the project and run commands')).press();
    if (mode === 'full-access') {
      assert.doesNotMatch(textOn(enSheet), /Scheduled runs and Run now can use Full access/);
      assert.match(textOn(enSheet), /Anything else needs your approval/);
    }
    controls(enSheet).find(c => c.label === enTitle).press();
    enSheet.save();
    assert.deepEqual(writes, ['preset', 'preset']);
    controls(enSheet).find(c => c.label.startsWith('Edit the project and run commands')).press();
    enSheet.save();
    assert.deepEqual(writes, ['preset', 'preset', 'commands']);

    const zhSheet = open(YuyuRoutineLevelSheet, { palette: {}, initial, lang: 'zh-CN', onSave: () => {} });
    assert.match(textOn(zhSheet), new RegExp(zhTitle));
  }
});
