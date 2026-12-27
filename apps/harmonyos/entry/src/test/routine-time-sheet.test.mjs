import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { all, controls, open, load, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const scope = {
  ...kit, ...model, ...cards, ...zone, ...load('theme/RoutineStrings.ets', kit),
  i18n: { getTimeZone: name => ({ getOffset: () => name === 'Asia/Tokyo' ? 32400000 : 0 }) },
  scaledFont: n => n, routineLargeText: index => index >= 5, MONO_FONT_FAMILY: 'mono',
};
const { YuyuRoutineTimeSheet, scheduleLine } = load('yuyu/parity/YuyuRoutineTimeSheet.ets', scope);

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

test('times stack at 320vp, large text or when the longest label cannot fit with 8vp either side', t => {
  let width = 82;
  const sheet = open(YuyuRoutineTimeSheet, {
    initial: { kind: 'every', minutes: 30, from: 0 }, hostZone: 'UTC', palette: {},
    getUIContext: () => ({ px2vp: n => n, getMeasureUtils: () => ({ measureTextSize: () => ({ width }) }) }),
  });
  t.after(() => sheet.aboutToDisappear());
  const resize = all(sheet, 'Column').find(c => c.onSizeChange).onSizeChange[0];
  resize({}, { width: String(320 - 24) });
  assert.equal(sheet.previewWidth, 296);
  assert.ok(sheet.stackPreview());
  resize({}, { width: 440 - 24 });
  assert.equal(sheet.stackPreview(), false);
  assert.equal(all(sheet, 'Column').filter(c => c.layoutWeight?.[0] === 1).length, 3);
  width = 120;
  assert.ok(sheet.stackPreview());
  width = 82;
  sheet.sizeIndex = 5;
  assert.ok(sheet.stackPreview());
  const cells = all(sheet, 'Text').filter(text => text.constraintSize?.[0].minHeight === 44);
  assert.equal(cells.length, 3);
  assert.ok(cells.every(c => c.width[0] === '100%' && c.padding[0].left === 8 && c.padding[0].right === 8));
});

test('the interval count uses the same short minute unit as the presets', t => {
  const sheet = open(YuyuRoutineTimeSheet, { palette: {}, initial: { kind: 'every', minutes: 30, from: 0 } });
  t.after(() => sheet.aboutToDisappear());
  assert.ok(textNodes(sheet).some(node => node.text === '30 min'));
  controls(sheet).find(c => c.label === '+').press();
  assert.ok(textNodes(sheet).some(node => node.text === '1 hour'));
  sheet.lang = 'zh-CN';
  controls(sheet).find(c => c.label === '+').press();
  assert.ok(textNodes(sheet).some(node => node.text === '2 小时'));
  sheet.minutes = 5;
  assert.equal(controls(sheet).some(c => c.label === '−'), false);
  sheet.minutes = 720;
  assert.equal(controls(sheet).some(c => c.label === '+'), false);
});

test('a repeated clock label survives a fall-back transition and later changes in both layouts', t => {
  const sheet = open(YuyuRoutineTimeSheet, { palette: {}, initial: { kind: 'every', minutes: 60, from: 0 } });
  t.after(() => sheet.aboutToDisappear());
  for (const size of [2, 5]) {
    sheet.sizeIndex = size;
    sheet.preview = ['01:30', '01:30', '02:30'];
    const times = () => textNodes(sheet).filter(node => node.set.constraintSize?.[0].minHeight === 44).map(node => node.text);
    assert.deepEqual(times(), sheet.preview);
    sheet.preview = ['01:30', '02:30', '03:30'];
    assert.deepEqual(times(), sheet.preview);
  }
});

test('a one-time date and its schedule line use the same weekday and the schedule zone for the year', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 24, 12) });
  const initial = { kind: 'once', at: '2026-12-25T09:00' };
  for (const [lang, label] of [['zh-CN', '12月25日 周五'], ['en', 'Fri, Dec 25']]) {
    const sheet = open(YuyuRoutineTimeSheet, { initial, lang, hostZone: 'UTC', palette: {} });
    t.after(() => sheet.aboutToDisappear());
    assert.ok(textNodes(sheet).some(node => node.text === label));
    assert.equal(scheduleLine(initial, lang, true, 'UTC'), label + ' 09:00');
    assert.equal(sheet.draft().at, initial.at);
  }
  t.mock.timers.setTime(Date.UTC(2026, 11, 31, 18));
  const next = { kind: 'once', at: '2027-01-01T16:00' };
  assert.equal(scheduleLine(next, 'zh-CN', true, 'UTC'), '2027年1月1日 周五 16:00');
  assert.equal(scheduleLine(next, 'en', false, 'UTC'), 'Fri, Jan 1, 2027 4:00 PM');
  assert.equal(scheduleLine({ ...next, timeZone: 'Asia/Tokyo' }, 'en', true, 'UTC'), 'Fri, Jan 1 16:00');
});

test('Chinese weekly summaries distinguish grouped days, individual days and daily runs', () => {
  const line = days => scheduleLine({ kind: 'weekly', days, time: '09:00' }, 'zh-CN', true);
  assert.equal(line([1, 2, 3, 4, 5]), '每个工作日 09:00');
  assert.equal(line([6, 0]), '每个周末 09:00');
  assert.equal(line([2]), '每周二 09:00');
  assert.equal(line([0, 1, 2, 3, 4, 5, 6]), '每天 09:00');
});
