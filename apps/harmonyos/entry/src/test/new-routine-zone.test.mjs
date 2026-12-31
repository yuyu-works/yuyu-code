// New routine on a phone in another time zone than the computer: its schedule reads, checks and
// previews on the computer's clock, which is the one the computer runs it by.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as routineText from '../main/ets/yuyu/YuyuRoutineText.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const HOUR = 3600000;
const OFFSETS = { 'Asia/Tokyo': 9 * HOUR, 'Asia/Kolkata': 5.5 * HOUR, 'America/New_York': -5 * HOUR };
// Wed Dec 30 12:10 in Tokyo, 08:40 in Kolkata, and still Tue Dec 29 22:10 in New York.
const NOW = Date.UTC(2026, 11, 30, 3, 10);

let picker;
const scope = {
  ...kit, ...model, ...cards, ...routineText, ...load('theme/RoutineStrings.ets', kit),
  i18n: { getTimeZone: name => ({ getOffset: () => OFFSETS[name] }) },
  LengthMetrics: { vp: n => n }, scaledFont: n => n, routineLargeText: () => false, MONO_FONT_FAMILY: 'mono',
  TimePickerDialog: { show: options => { picker = options; } },
  CalendarPickerDialog: { show: options => { picker = options; } },
  friendlyErrorWords: error => String(error),
};
Object.assign(scope, load('components/ComposerParts.ets', scope));
Object.assign(scope, load('components/RoutineForm.ets', scope));
Object.assign(scope, load('yuyu/parity/YuyuRoutineTimeSheet.ets', scope));
Object.assign(scope, load('yuyu/parity/YuyuRoutineSettings.ets', scope));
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
      hostAgentsByHost: {}, hostProjectsByHost: {}, agentOptionsByHost: {}, selectedHostId: 'tokyo',
      isHostConnected: () => true,
      botById: () => undefined,
      agentDisplayName: (_h, id) => id,
      selectableModelChoices: () => [],
      selectableEffortOption: () => undefined,
      modelWordsFor: (_h, _a, raw) => kit.modelNameOnly(raw),
      formatModelChoiceLabel: (_h, _a, raw) => raw,
      formatEffortChoiceLabel: (_h, _a, _m, raw) => raw,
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


function copyForm({ bot, duplicateFrom } = {}) {
  const drafts = [];
  const agents = [
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
  ];
  const agentOptions = [
    {
      agentId: 'claude-code',
      config: [
        {
          id: 'model', name: 'Model', category: 'model', type: 'select', value: 'claude-sonnet-4-6',
          choices: [
            { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
            { value: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
          ],
        },
        {
          id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', value: 'medium',
          choices: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    },
    {
      agentId: 'codex',
      config: [
        {
          id: 'model', name: 'Model', category: 'model', type: 'select', value: 'gpt-5',
          choices: [
            { value: 'gpt-5', name: 'GPT-5' },
            { value: 'gpt-5-mini', name: 'GPT-5 mini' },
          ],
        },
      ],
    },
  ];
  const bots = bot ? [bot] : [];
  const store = {
    hosts: [
      { id: 'tokyo', name: 'Tokyo', signal: 'connected' },
      { id: 'york', name: 'York', signal: 'connected' },
    ],
    hostAgentsByHost: { tokyo: agents, york: [{ id: 'codex', name: 'Codex' }] },
    hostProjectsByHost: {},
    agentOptionsByHost: { tokyo: agentOptions, york: agentOptions },
    selectedHostId: 'tokyo',
    isHostConnected: () => true,
    botById: (hostId, botId) => bots.find(b => b.hostId === hostId && b.id === botId),
    agentDisplayName: (_hostId, agentId) => ({ 'claude-code': 'Claude Code', codex: 'Codex' }[agentId] ?? agentId),
    selectableModelChoices: (hostId, agentId) => {
      const entry = (store.agentOptionsByHost[hostId] ?? []).find(e => e.agentId === agentId);
      const cfg = entry?.config.find(c => c.category === 'model');
      return cfg?.choices ?? [];
    },
    selectableEffortOption: (hostId, agentId) => {
      const entry = (store.agentOptionsByHost[hostId] ?? []).find(e => e.agentId === agentId);
      return entry?.config.find(c => c.category === 'thought_level');
    },
    modelWordsFor: (hostId, agentId, raw) => {
      const choices = store.selectableModelChoices(hostId, agentId);
      const found = choices.find(c => c.value === raw);
      return kit.modelNameOnly(found ? found.name : raw);
    },
    formatModelChoiceLabel: (hostId, agentId, raw) => {
      const choices = store.selectableModelChoices(hostId, agentId);
      const found = choices.find(c => c.value === raw);
      return found ? found.name : raw;
    },
    formatEffortChoiceLabel: (hostId, agentId, _model, raw) => {
      const eff = store.selectableEffortOption(hostId, agentId);
      const found = eff?.choices.find(c => c.value === raw);
      return found ? found.name : raw;
    },
    routineZoneByHost: { tokyo: 'Asia/Tokyo', york: 'America/New_York' },
    createRoutine: async (hostId, draft) => { drafts.push([hostId, draft]); return { id: 'made' }; },
  };
  const page = open(NewRoutinePage, { store, duplicateFrom, palette: {}, lang: 'en' });
  return { page, store, drafts };
}

function baseBotRoutine(overrides = {}) {
  return {
    id: 'r-copy',
    name: 'Daily',
    prompt: 'Check build',
    hostId: 'tokyo',
    agentId: 'codex',
    botId: 'bot-1',
    inheritBotAgent: true,
    options: [{ id: 'model', value: 'gpt-5' }],
    projectPath: null,
    scope: { level: 'commands', web: false },
    timeLimitMinutes: 30,
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    ...overrides,
  };
}

test('copying a Bot-following routine shows Bot agent and model, keeps inheritBotAgent on direct submit, and detaches on edits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const bot = {
    hostId: 'tokyo', id: 'bot-1', name: 'Ops', agentId: 'claude-code',
    model: 'claude-sonnet-4-6', effort: 'high',
  };

  // 1. Direct submit after only renaming keeps inheritBotAgent: true and submits Claude Code + Bot model.
  {
    const { page, drafts } = copyForm({ bot, duplicateFrom: baseBotRoutine() });
    const shown = textOn(page);
    assert.match(shown, /Claude Code/);
    assert.match(shown, /Claude Sonnet 4\.6/);
    assert.doesNotMatch(shown, /GPT-5/);
    page.name = 'Daily renamed';
    await page.submit();
    assert.equal(drafts[0][1].inheritBotAgent, true);
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].agentId, 'claude-code');
    assert.deepEqual(drafts[0][1].options, [
      { id: 'model', value: 'claude-sonnet-4-6' },
      { id: 'effort', value: 'high' },
    ]);
  }

  // 2. Changing only model detaches from Bot and submits Claude Code + new model.
  {
    const { page, drafts } = copyForm({ bot, duplicateFrom: baseBotRoutine() });
    textOn(page);
    const where = mountedComponent(page, scope.RoutineWhereRows);
    where.onChange({
      hostId: page.hostId,
      projectPath: page.projectPath,
      agentId: page.agentId,
      options: [{ id: 'model', value: 'claude-opus-4-6' }],
    });
    await page.submit();
    assert.equal(drafts[0][1].inheritBotAgent, undefined);
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].agentId, 'claude-code');
    assert.deepEqual(drafts[0][1].options, [{ id: 'model', value: 'claude-opus-4-6' }]);
  }

  // 3. Manually switching to Codex detaches from Bot and submits Codex.
  {
    const { page, drafts } = copyForm({ bot, duplicateFrom: baseBotRoutine() });
    textOn(page);
    const where = mountedComponent(page, scope.RoutineWhereRows);
    where.onChange({
      hostId: page.hostId,
      projectPath: page.projectPath,
      agentId: 'codex',
      options: [],
    });
    await page.submit();
    assert.equal(drafts[0][1].inheritBotAgent, undefined);
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].agentId, 'codex');
    assert.deepEqual(drafts[0][1].options, []);
  }

  // 4. Bot routine with its own agent (inheritBotAgent: false) stays on Codex + GPT-5.
  {
    const { page, drafts } = copyForm({ bot, duplicateFrom: baseBotRoutine({ inheritBotAgent: false }) });
    const shown = textOn(page);
    assert.match(shown, /Codex/);
    assert.match(shown, /GPT-5/);
    await page.submit();
    assert.equal(drafts[0][1].inheritBotAgent, undefined);
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].agentId, 'codex');
    assert.deepEqual(drafts[0][1].options, [{ id: 'model', value: 'gpt-5' }]);
  }

  // 5. Routine without a Bot stays unchanged.
  {
    const { page, drafts } = copyForm({
      bot,
      duplicateFrom: baseBotRoutine({ botId: undefined, inheritBotAgent: undefined }),
    });
    const shown = textOn(page);
    assert.match(shown, /Codex/);
    assert.match(shown, /GPT-5/);
    await page.submit();
    assert.equal(drafts[0][1].botId, undefined);
    assert.equal(drafts[0][1].inheritBotAgent, undefined);
    assert.equal(drafts[0][1].agentId, 'codex');
  }

  // 6. Bot not loaded yet: shows Bot without old agent/model/effort; direct submit keeps inheritBotAgent: true;
  // switching host drops Bot binding and submits the visible agent.
  {
    const { page, drafts } = copyForm({ bot: undefined, duplicateFrom: baseBotRoutine() });
    const shown = textOn(page);
    assert.match(shown, /\bBot\b/);
    assert.doesNotMatch(shown, /Codex/);
    assert.doesNotMatch(shown, /GPT-5/);
    assert.doesNotMatch(shown, /\bModel\b/);
    assert.doesNotMatch(shown, /\bEffort\b/);
    await page.submit();
    assert.equal(drafts[0][1].inheritBotAgent, true);
    assert.equal(drafts[0][1].botId, 'bot-1');

    // Switching to another computer drops Bot following and submits what is shown on that host.
    page.saving = false;
    const where = mountedComponent(page, scope.RoutineWhereRows);
    where.onChange({
      hostId: 'york',
      projectPath: null,
      agentId: 'codex',
      options: [],
    });
    const afterSwitch = textOn(page);
    assert.match(afterSwitch, /Codex/);
    await page.submit();
    assert.equal(drafts[1][0], 'york');
    assert.equal(drafts[1][1].botId, undefined);
    assert.equal(drafts[1][1].inheritBotAgent, undefined);
    assert.equal(drafts[1][1].agentId, 'codex');
  }
});
