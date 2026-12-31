// New routine on a phone in another time zone than the computer: its schedule reads, checks and
// previews on the computer's clock, which is the one the computer runs it by.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const HOUR = 3600000;
const OFFSETS = { 'Asia/Tokyo': 9 * HOUR, 'Asia/Kolkata': 5.5 * HOUR, 'America/New_York': -5 * HOUR };
// Wed Dec 30 12:10 in Tokyo, 08:40 in Kolkata, and still Tue Dec 29 22:10 in New York.
const NOW = Date.UTC(2026, 11, 30, 3, 10);

let picker;
const scope = {
  ...kit, ...model, ...cards, ...load('theme/RoutineStrings.ets', kit),
  i18n: { getTimeZone: name => ({ getOffset: () => OFFSETS[name] }) },
  scaledFont: n => n, routineLargeText: () => false, MONO_FONT_FAMILY: 'mono',
  TimePickerDialog: { show: options => { picker = options; } },
  CalendarPickerDialog: { show: options => { picker = options; } },
  friendlyErrorWords: error => String(error),
};
Object.assign(scope, load('yuyu/parity/YuyuRoutineTimeSheet.ets', scope));
const { ScheduleEditor } = load('components/ScheduleEditor.ets', scope);
const { NewRoutinePage } = load('pages/NewRoutinePage.ets', { ...scope, ScheduleEditor });

function editor(t, schedule, zone, lang = 'en') {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const sent = [];
  const page = open(ScheduleEditor, { schedule, zone, lang, palette: {}, onChange: next => sent.push(next) });
  return { page, sent, press: label => controls(page).find(control => control.label === label).press() };
}

test('a one-time run is past or coming by the computer’s clock', t => {
  const at = '2026-12-30T12:00';
  const { page } = editor(t, { kind: 'once', at }, 'Asia/Tokyo');
  assert.match(textOn(page), /Choose a date and time in the future\./);
  page.zone = 'America/New_York';
  assert.doesNotMatch(textOn(page), /in the future/);
  assert.match(textOn(page), /Tomorrow 12:00 · in 14h/);
  // The time that was picked stays; only what it means moves with the computer.
  assert.equal(page.onceAt, at);
});

test('a one-time run is picked as the computer writes it', t => {
  const { page, sent, press } = editor(t, { kind: 'weekly', days: [1], time: '09:00' }, 'Asia/Kolkata');
  press('Once');
  assert.deepEqual(sent.pop(), { kind: 'once', at: '2026-12-30T09:00' });
  page.openTimePicker();
  assert.deepEqual([picker.selected.getHours(), picker.selected.getMinutes()], [9, 0]);
  picker.onAccept({ hour: 8, minute: 5 });
  assert.deepEqual(sent.pop(), { kind: 'once', at: '2026-12-30T08:05' });
  page.openDatePicker();
  assert.deepEqual([picker.selected.getFullYear(), picker.selected.getMonth(), picker.selected.getDate()], [2026, 11, 30]);
  picker.onAccept(new Date(2027, 0, 2));
  assert.deepEqual(sent.pop(), { kind: 'once', at: '2027-01-02T08:05' });
  assert.match(textOn(page), /2027-01-02/);
});

test('an interval starts at the computer’s next full hour and is counted from its clock', t => {
  const { page, sent, press } = editor(t, { kind: 'weekly', days: [1], time: '09:00' }, 'Asia/Kolkata');
  press('Every…');
  assert.deepEqual(sent.pop(), { kind: 'every', minutes: 60, from: Date.UTC(2026, 11, 30, 3, 30) });
  assert.match(textOn(page), /Counted from[^]*09:00/);
  page.openTimePicker();
  assert.deepEqual([picker.selected.getHours(), picker.selected.getMinutes()], [9, 0]);
  picker.onAccept({ hour: 9, minute: 15 });
  assert.deepEqual(sent.pop(), { kind: 'every', minutes: 60, from: Date.UTC(2026, 11, 30, 3, 45) });
  // The same moment on another computer's clock.
  page.zone = 'Asia/Tokyo';
  assert.match(textOn(page), /Counted from[^]*12:45/);
});

test('the next three runs are written on the computer’s clock', t => {
  const { page } = editor(t, { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '12:30' }, 'Asia/Tokyo');
  assert.deepEqual(page.previewRuns(), ['Today 12:30 · in 20m', 'Tomorrow 12:30 · in 24h', '2027-01-01 12:30 · in 2d']);
  page.zone = 'America/New_York';
  assert.deepEqual(page.previewRuns(), ['Tomorrow 12:30 · in 14h', '12/31 12:30 · in 2d', '2027-01-01 12:30 · in 3d']);
  page.lang = 'zh-CN';
  assert.deepEqual(page.previewRuns(), ['明天 12:30 · 14 小时后', '12月31日 12:30 · 2 天后', '2027-01-01 12:30 · 3 天后']);
});

test('without a zone the phone’s own clock is used, as before', t => {
  const next = new Date(NOW);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  const { sent, press } = editor(t, { kind: 'weekly', days: [1], time: '09:00' }, '');
  press('Every…');
  assert.equal(sent.pop().from, next.getTime());
  press('Once');
  assert.equal(new Date(sent.pop().at).getTime(), next.getTime());
});

function form(t, props = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const drafts = [];
  const page = open(NewRoutinePage, {
    store: {
      hosts: [{ id: 'tokyo', signal: 'connected' }, { id: 'york', signal: 'connected' }, { id: 'new', signal: 'connected' }],
      hostAgentsByHost: {}, selectedHostId: 'tokyo', isHostConnected: () => true,
      routineZoneByHost: { tokyo: 'Asia/Tokyo', york: 'America/New_York' },
      createRoutine: async (hostId, draft) => { drafts.push([hostId, draft]); return { id: 'made' }; },
    },
    palette: {}, lang: 'en', ...props,
  });
  page.prompt = 'Check the build';
  return { page, drafts };
}

test('a new routine can be created by the clock of the computer it is for', async t => {
  const { page, drafts } = form(t);
  page.schedule = { kind: 'once', at: '2026-12-30T12:00' };
  assert.equal(page.canSubmit(), false);
  page.hostId = 'york';
  assert.equal(page.canSubmit(), true);
  await page.submit();
  // The computer reads a time without a zone on its own clock, so none is sent.
  assert.deepEqual(drafts[0][1].schedule, { kind: 'once', at: '2026-12-30T12:00' });
  page.saving = false;
  page.schedule = { kind: 'once', at: '2026-12-30T12:30' };
  page.hostId = 'tokyo';
  assert.equal(page.canSubmit(), true);
});

test('a computer whose zone is not known yet goes by the phone’s clock', t => {
  const { page } = form(t, { initialHostId: 'new' });
  assert.equal(page.zone(), '');
  const local = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  page.schedule = { kind: 'once', at: local(NOW + HOUR) };
  assert.equal(page.canSubmit(), true);
  page.schedule = { kind: 'once', at: local(NOW - HOUR) };
  assert.equal(page.canSubmit(), false);
});

test('a copy that keeps its own zone is checked in that zone', t => {
  const { page } = form(t, { duplicateFrom: {
    id: 'r', name: 'Daily', prompt: 'Check', hostId: 'tokyo', agentId: 'codex', options: [], projectPath: null,
    scope: { level: 'read', web: false }, timeLimitMinutes: 30,
    trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-30T12:00', timeZone: 'America/New_York' } },
  } });
  assert.equal(page.zone(), 'America/New_York');
  assert.equal(page.canSubmit(), true);
  // The editor writes times without a zone; the copy still runs in the one it came with.
  page.schedule = { kind: 'once', at: '2026-12-29T22:00' };
  assert.equal(page.canSubmit(), false);
  page.schedule = { kind: 'every', minutes: 30, from: NOW };
  assert.equal(page.zone(), 'Asia/Tokyo');
});
