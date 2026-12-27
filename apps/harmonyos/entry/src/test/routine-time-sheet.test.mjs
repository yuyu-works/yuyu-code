import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { all, controls, open, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const scope = {
  ...kit, ...model, ...cards, ...zone, ...load('theme/RoutineStrings.ets', kit),
  i18n: { getTimeZone: name => ({ getOffset: () => name === 'Asia/Tokyo' ? 32400000 : 0 }) },
  scaledFont: n => n, routineLargeText: () => false, MONO_FONT_FAMILY: 'mono',
};
const { YuyuRoutineTimeSheet } = load('yuyu/parity/YuyuRoutineTimeSheet.ets', scope);

test('only the checkmark saves, and last weekday cannot be cleared', t => {
  const writes = [];
  const initial = { kind: 'weekly', time: '09:00', days: [2], timeZone: 'Asia/Tokyo' };
  const sheet = open(YuyuRoutineTimeSheet, { initial, hostZone: 'UTC', palette: {}, onSave: s => writes.push(s) });
  t.after(() => sheet.aboutToDisappear());
  sheet.toggleDay(2);
  assert.match(textOn(sheet), /Tokyo/);
  assert.deepEqual(sheet.days, [2]);
  all(sheet, 'TimePicker')[0].onChange[0]({ hour: 10, minute: 20 });
  sheet.onCancel();
  assert.deepEqual(writes, []);
  assert.equal(initial.time, '09:00');
  sheet.save();
  assert.deepEqual(writes, [{ ...initial, time: '10:20' }]);
  controls(sheet).find(c => c.label === 'Cron').press();
  all(sheet, 'TextInput')[0].onChange[0]('* * * * *');
  sheet.save();
  assert.equal(writes.length, 1);
  assert.match(textOn(sheet), /5 min/);
  all(sheet, 'TextInput')[0].onChange[0]('30 9 * * *');
  sheet.save();
  assert.deepEqual(writes[1], { kind: 'cron', expression: '30 9 * * *', timeZone: 'Asia/Tokyo' });
});

test('back or dismissal after changing any mode has no write path', () => {
  for (const mode of ['once', 'daily', 'weekly', 'every', 'cron']) {
    const sheet = open(YuyuRoutineTimeSheet, { palette: {}, initial: { kind: 'every', minutes: 30, from: 0 },
      hostName: 'Office', hostZone: 'UTC', onSave: () => assert.fail('unexpected save') });
    try {
      sheet.mode = mode;
      sheet.update();
      assert.match(textOn(sheet), /Office/);
      sheet.onCancel();
    } finally {
      sheet.aboutToDisappear();
    }
  }
});

test('a zone change updates the preview without resetting draft fields or an existing absolute start', t => {
  const sheet = open(YuyuRoutineTimeSheet, { initial: { kind: 'every', minutes: 30, from: 0 },
    hostZone: 'UTC', hostName: 'Office', palette: {} });
  t.after(() => sheet.aboutToDisappear());
  textOn(sheet);
  sheet.minutes = 73;
  sheet.update();
  const before = sheet.preview;
  sheet.hostZone = 'Asia/Tokyo';
  textOn(sheet);
  assert.notDeepEqual(sheet.preview, before);
  assert.equal(sheet.from, 0);
  assert.equal(sheet.minutes, 73);
  sheet.mode = 'weekly';
  sheet.days = [4];
  sheet.time = '18:25';
  sheet.hostZone = 'UTC';
  textOn(sheet);
  assert.equal(sheet.time, '18:25');
  assert.deepEqual(sheet.days, [4]);
});
