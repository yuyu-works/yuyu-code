// New routine on a phone in another time zone than the computer: its schedule reads, checks and
// previews on the computer's clock, which is the one the computer runs it by.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as routineText from '../main/ets/yuyu/YuyuRoutineText.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const HOUR = 3600000;
const OFFSETS = { 'Asia/Tokyo': 9 * HOUR, 'Asia/Kolkata': 5.5 * HOUR, 'America/New_York': -5 * HOUR };
// Wed Dec 30 12:10 in Tokyo, 08:40 in Kolkata, and still Tue Dec 29 22:10 in New York.
const NOW = Date.UTC(2026, 11, 30, 3, 10);

let picker;
const accountSession = { sessionGeneration: 1 };
const securityLock = { isLocked: false, lockCount: 0 };
const scope = {
  accountSession,
  securityLock,
  ...kit, ...model, ...cards, ...routineText, ...load('theme/RoutineStrings.ets', kit), ...load('theme/Strings.ets'),
  i18n: { getTimeZone: name => ({ getOffset: () => OFFSETS[name] }) },
  scaledFont: n => n, routineLargeText: () => false, MONO_FONT_FAMILY: 'mono',
  TimePickerDialog: { show: options => { picker = options; } },
  CalendarPickerDialog: { show: options => { picker = options; } },
  friendlyErrorWords,
};
Object.assign(scope, load('components/ComposerParts.ets', scope));
Object.assign(scope, load('components/RoutineForm.ets', scope));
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
      hostAgentsByHost: { tokyo: [{ id: 'codex' }], york: [{ id: 'codex' }], new: [{ id: 'codex' }] },
      selectedHostId: 'tokyo', isHostConnected: () => true,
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

const ops = {
  hostId: 'tokyo', id: 'bot-1', name: 'Ops', agentId: 'claude-code',
  model: 'claude-sonnet-4-6', effort: 'high',
};

function copyForm({ bot = ops, duplicateFrom = baseBotRoutine() } = {}) {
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
  const store = {
    bots: bot ? [bot] : [],
    hosts: [
      { id: 'tokyo', name: 'Tokyo', signal: 'connected' },
      { id: 'york', name: 'York', signal: 'connected' },
    ],
    hostAgentsByHost: { tokyo: agents, york: [{ id: 'codex', name: 'Codex' }] },
    hostProjectsByHost: { tokyo: [{ name: 'Build', path: '/build' }] },
    agentOptionsByHost: { tokyo: agentOptions, york: agentOptions },
    selectedHostId: 'tokyo',
    isHostConnected: () => true,
    hasCurrentBotList: () => false,
    botById: (hostId, botId) => store.bots.find(b => b.hostId === hostId && b.id === botId),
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

function button(page, pattern) {
  const choices = controls(page);
  const match = choices.find(c => pattern.test(c.label));
  assert.ok(match, `Missing ${pattern} in ${choices.map(c => c.label).join(', ')}`);
  return match;
}

function assertFollowing(page, name) {
  const shown = textOn(page);
  assert.ok(shown.includes(`Agent ${name} chevron-down`), shown);
  assert.doesNotMatch(shown, /Codex|Claude|GPT-5|Model|Effort/);
}

test('renaming a copy shows only the Bot and keeps inheritance', async () => {
  const { page, drafts } = copyForm();
  assertFollowing(page, 'Ops');
  page.name = 'Daily renamed';
  await page.submit();
  const [, draft] = drafts[0];
  assert.equal(draft.name, 'Daily renamed');
  assert.equal(draft.botId, 'bot-1');
  assert.equal(draft.inheritBotAgent, true);
});

test('a missing Bot still follows and its name updates on the same page', async () => {
  const { page, store, drafts } = copyForm({ bot: null });
  assertFollowing(page, 'Bot');
  await page.submit();
  assert.equal(drafts[0][1].botId, 'bot-1');
  assert.equal(drafts[0][1].inheritBotAgent, true);
  page.saving = false;
  store.bots = [ops];
  assertFollowing(page, 'Ops');
  store.bots = [{ ...ops, name: 'Build team', agentId: 'codex' }];
  assertFollowing(page, 'Build team');
  store.bots = [{ ...ops, name: '  ' }];
  assertFollowing(page, 'Bot');
});

test('a confirmed deletion switches the copy to the selected agent, a paused Bot stays linked', async () => {
  const { page, store, drafts } = copyForm({ bot: null });
  assertFollowing(page, 'Bot');
  store.hasCurrentBotList = () => true;
  store.bots = [{ ...ops, paused: true, status: 'paused' }];
  assertFollowing(page, 'Ops');
  await page.submit();
  assert.equal(drafts[0][1].botId, 'bot-1');
  assert.equal(drafts[0][1].inheritBotAgent, true);
  page.saving = false;
  store.bots = [];
  assert.match(textOn(page), /Agent Codex.*Bot was deleted/);
  button(page, /Agent /).press();
  button(page, /^Claude Code$/).press();
  await page.submit();
  assert.equal(drafts[1][1].agentId, 'claude-code');
  assert.equal(drafts[1][1].botId, undefined);
});

test('picking Claude Code and a model fixes the runner while retaining the Bot', async () => {
  const { page, drafts, store } = copyForm();
  button(page, /Agent /).press();
  button(page, /^Claude Code$/).press();
  assert.match(textOn(page), /Agent Claude Code.*Model Claude Sonnet 4.6.*Effort High/);
  button(page, /Model /).press();
  button(page, /^Claude Opus 4\.6$/).press();
  store.bots = [{ ...ops, name: 'Changed', agentId: 'codex' }];
  assert.match(textOn(page), /Agent Claude Code.*Model Claude Opus 4\.6/);
  await page.submit();
  const [, draft] = drafts[0];
  assert.equal(draft.botId, 'bot-1');
  assert.equal(draft.inheritBotAgent, undefined);
  assert.equal(draft.agentId, 'claude-code');
  assert.deepEqual(draft.options, [{ id: 'model', value: 'claude-opus-4-6' }]);
});

test('neither agent is checked and picking the stored Codex also stops following', async () => {
  const { page, drafts } = copyForm();
  button(page, /Agent /).press();
  button(page, /^Claude Code$/);
  button(page, /^Codex$/).press();
  assert.match(textOn(page), /Agent Codex.*Model Default/);
  await page.submit();
  const [, draft] = drafts[0];
  assert.equal(draft.botId, 'bot-1');
  assert.equal(draft.inheritBotAgent, undefined);
  assert.equal(draft.agentId, 'codex');
  assert.deepEqual(draft.options, []);
});

test('changing only the project with copied options keeps inheritance', async () => {
  const { page, drafts } = copyForm({ bot: null });
  button(page, /Project /).press();
  const pick = button(page, /^Build$/);
  const where = mountedComponent(page, scope.RoutineWhereRows);
  // The test renderer passes references, while ArkUI copies @Prop arrays.
  where.options = structuredClone(page.options);
  const original = page.options;
  pick.press();
  assert.notEqual(page.options, original);
  assert.deepEqual(page.options, original);
  assertFollowing(page, 'Bot');
  await page.submit();
  assert.equal(drafts[0][1].projectPath, '/build');
  assert.equal(drafts[0][1].inheritBotAgent, true);
  assert.equal(drafts[0][1].botId, 'bot-1');
});

test('tapping the selected computer only closes the picker', async () => {
  const { page, drafts } = copyForm({ duplicateFrom: baseBotRoutine({ projectPath: '/build' }) });
  button(page, /Computer /).press();
  button(page, /^Tokyo check$/).press();
  assert.match(textOn(page), /Computer Tokyo chevron-down.*Project Build/);
  assertFollowing(page, 'Ops');
  await page.submit();
  const [, draft] = drafts[0];
  assert.equal(draft.agentId, 'codex');
  assert.deepEqual(draft.options, [{ id: 'model', value: 'gpt-5' }]);
  assert.equal(draft.projectPath, '/build');
  assert.equal(draft.inheritBotAgent, true);
});

test('creating on another computer drops the original Bot', async () => {
  const { page, drafts } = copyForm();
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  await page.submit();
  const [host, draft] = drafts[0];
  assert.equal(host, 'york');
  assert.equal(draft.botId, undefined);
  assert.equal(draft.inheritBotAgent, undefined);
  assert.equal(draft.agentId, 'codex');
});

test('switching computers keeps the followed agent even when it comes second and clears options', async () => {
  const { page, store, drafts } = copyForm({
    bot: { ...ops, agentId: 'codex' }, duplicateFrom: baseBotRoutine({ agentId: 'claude-code' }),
  });
  assertFollowing(page, 'Ops');
  store.hostAgentsByHost.york = store.hostAgentsByHost.tokyo;
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  assert.match(textOn(page), /Agent Codex/);
  await page.submit();
  assert.equal(drafts[0][1].agentId, 'codex');
  assert.deepEqual(drafts[0][1].options, []);
});

test('a copy waits for the target computer’s first agent and submits the one shown', async () => {
  const { page, store, drafts } = copyForm();
  delete store.hostAgentsByHost.york;
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  assert.equal(page.canSubmit(), false);
  assert.ok(!controls(page).some(entry => entry.label === 'Create'));
  await page.submit();
  assert.deepEqual(drafts, []);
  store.hostAgentsByHost = { ...store.hostAgentsByHost, york: store.hostAgentsByHost.tokyo };
  assert.match(textOn(page), /Agent Claude Code/);
  assert.equal(page.canSubmit(), true);
  button(page, /^Create$/).press();
  assert.equal(drafts[0][1].agentId, 'claude-code');
});

test('switching computers keeps a matching second choice even when the list arrives late', async () => {
  const { page, store, drafts } = copyForm({ bot: { ...ops, agentId: 'codex' } });
  delete store.hostAgentsByHost.york;
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  assert.equal(page.canSubmit(), false);
  assert.doesNotMatch(textOn(page), /No agents/);
  store.hostAgentsByHost.york = store.hostAgentsByHost.tokyo;
  assert.match(textOn(page), /Agent Codex/);
  await page.submit();
  assert.equal(drafts[0][1].agentId, 'codex');
  assert.deepEqual(drafts[0][1].options, []);
});

test('a fixed copy replaces an unlisted agent on the original computer', async () => {
  const { page, drafts } = copyForm({ duplicateFrom: baseBotRoutine({ agentId: 'hidden', botId: undefined }) });
  await page.submit();
  assert.equal(drafts[0][1].agentId, 'claude-code');
  assert.deepEqual(drafts[0][1].options, []);
});

test('after Bot deletion a missing agent falls back to the first choice without its old model', async () => {
  const { page, store, drafts } = copyForm({ bot: null });
  store.hostAgentsByHost.tokyo = [store.hostAgentsByHost.tokyo[0], { id: 'pi', name: 'Pi' }];
  assertFollowing(page, 'Bot');
  store.hasCurrentBotList = () => true;
  assert.match(textOn(page), /Agent Claude Code.*Bot was deleted.*Model Default/);
  button(page, /^Create$/).press();
  const [, draft] = drafts[0];
  assert.equal(draft.agentId, 'claude-code');
  assert.deepEqual(draft.options, []);
  assert.equal(draft.botId, undefined);
  assert.equal(draft.inheritBotAgent, undefined);
});

test('an empty agent list blocks Create and explains why only when the copy needs an agent', async () => {
  const { page, store, drafts } = copyForm();
  store.hasCurrentBotList = () => true;
  store.hostAgentsByHost.tokyo = [];
  assertFollowing(page, 'Ops');
  assert.equal(page.canSubmit(), true);
  assert.doesNotMatch(textOn(page), /No agents/);
  store.bots = [];
  assert.equal(page.canSubmit(), false);
  assert.ok(!controls(page).some(c => c.label === 'Create'));
  await page.submit();
  assert.deepEqual(drafts, []);
  assert.match(textOn(page), /No agents are available on this computer\./);
  assert.doesNotMatch(textOn(page), /Codex|Model GPT-5/);
  page.lang = 'zh-CN';
  assert.match(textOn(page), /这台电脑上没有可用的智能体。/);
  page.lang = 'en';
  store.hostAgentsByHost.york = [{ id: 'pi', name: 'Pi' }, { id: 'codex', name: 'Codex' }];
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  assert.match(textOn(page), /Agent Codex/);
  assert.equal(page.canSubmit(), true);
});

test('a copy waits for the agent list without discarding the saved agent and model', async () => {
  const { page, store, drafts } = copyForm({ bot: null });
  store.hasCurrentBotList = () => true;
  const agents = store.hostAgentsByHost.tokyo;
  delete store.hostAgentsByHost.tokyo;
  assert.match(textOn(page), /Agent Codex.*Model GPT-5/);
  assert.doesNotMatch(textOn(page), /No agents/);
  await page.submit();
  assert.deepEqual(drafts, []);
  store.hostAgentsByHost.tokyo = agents;
  button(page, /^Create$/).press();
  assert.equal(drafts[0][1].agentId, 'codex');
  assert.deepEqual(drafts[0][1].options, [{ id: 'model', value: 'gpt-5' }]);
});

test('an offline computer cannot replace a manual pick until it reconnects', async () => {
  const { page, store, drafts } = copyForm();
  button(page, /Agent /).press();
  button(page, /^Codex$/).press();
  store.hosts[0].signal = 'offline';
  store.isHostConnected = id => id === 'york';
  store.hostAgentsByHost.tokyo = [store.hostAgentsByHost.tokyo[0]];
  assert.match(textOn(page), /Agent Codex/);
  await page.submit();
  assert.deepEqual(drafts, []);
  store.hostAgentsByHost.tokyo = [];
  assert.doesNotMatch(textOn(page), /No agents/);
  store.hosts[0].signal = 'connected';
  store.isHostConnected = () => true;
  store.hostAgentsByHost.tokyo = [{ id: 'claude-code', name: 'Claude Code' }];
  assert.match(textOn(page), /Agent Claude Code/);
  await page.submit();
  assert.equal(drafts[0][1].agentId, 'claude-code');
  assert.equal(drafts[0][1].inheritBotAgent, undefined);
});

test('returning to the original computer resumes following even after picking on another computer', async () => {
  for (const pick of [null, /Model /, /Effort /]) {
    const { page, drafts, store } = copyForm();
    store.hostAgentsByHost.york = [store.hostAgentsByHost.tokyo[0]];
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    assert.match(textOn(page), /Agent Claude Code/);
    if (pick) {
      button(page, pick).press();
      button(page, /^Default check$/).press();
    }
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assertFollowing(page, 'Ops');
    await page.submit();
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].inheritBotAgent, true);
  }
});

test('fixed copies keep their own runner with or without a Bot', async () => {
  for (const botId of ['bot-1', undefined]) {
    const { page, drafts } = copyForm({ duplicateFrom: baseBotRoutine({ botId, inheritBotAgent: false }) });
    assert.match(textOn(page), /Agent Codex.*Model GPT-5/);
    await page.submit();
    const [, draft] = drafts[0];
    assert.equal(draft.botId, botId);
    assert.equal(draft.inheritBotAgent, undefined);
    assert.equal(draft.agentId, 'codex');
    assert.deepEqual(draft.options, [{ id: 'model', value: 'gpt-5' }]);
  }
});

test('a manually reselected Bot agent previews inherited settings without writing overrides', async () => {
  const { page, drafts } = copyForm({ bot: { ...ops, model: 'claude-opus-4-6' } });
  button(page, /Agent /).press();
  button(page, /^Claude Code$/).press();
  assert.match(textOn(page), /Model Claude Opus 4.6.*Effort High/);
  button(page, /Model /).press();
  button(page, /^Claude Sonnet 4.6$/).press();
  assert.match(textOn(page), /Model Claude Sonnet 4.6.*Effort Default/);
  button(page, /Model /).press();
  button(page, /Default.*check$|^Default/).press();
  assert.match(textOn(page), /Model Claude Opus 4.6.*Effort High/);
  await page.submit();
  assert.deepEqual(drafts[0][1].options, []);
});

test('switching computers keeps the selected runner and only compatible choices', async () => {
  const { page, store, drafts } = copyForm({ duplicateFrom: baseBotRoutine({ botId: undefined,
    inheritBotAgent: false, projectPath: '/build', options: [{ id: 'model', value: 'gpt-5-mini' }, { id: 'old', value: true }] }) });
  store.hostAgentsByHost.york = store.hostAgentsByHost.tokyo;
  store.hostProjectsByHost.york = [{ name: 'Build', path: '/build' }];
  for (const name of [/^York$/, /^Tokyo$/]) {
    button(page, /Computer /).press();
    button(page, name).press();
    assert.match(textOn(page), /Project Build.*Agent Codex.*Model GPT-5 mini/);
    assert.deepEqual(page.options, [{ id: 'model', value: 'gpt-5-mini' }]);
  }
  await page.submit();
  assert.equal(drafts[0][1].agentId, 'codex');
});

test('an offline original computer still offers the only online destination', async () => {
  const { page, store, drafts } = copyForm();
  store.hosts[0].signal = 'offline';
  store.isHostConnected = id => id === 'york';
  assert.equal(page.canSubmit(), false);
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  await page.submit();
  assert.equal(drafts[0][0], 'york');
  assert.equal(drafts[0][1].botId, undefined);
});

test('switching away from a fixed Claude routine to a Codex-only computer and back restores agent, project and model', async () => {
  const { page, drafts } = copyForm({
    duplicateFrom: baseBotRoutine({
      botId: undefined,
      inheritBotAgent: false,
      projectPath: '/build',
      agentId: 'claude-code',
      options: [{ id: 'model', value: 'claude-opus-4-6' }],
    }),
  });
  assert.match(textOn(page), /Project Build.*Agent Claude Code.*Model Claude Opus 4.6/);
  button(page, /Computer /).press();
  button(page, /^York$/).press();
  assert.match(textOn(page), /Project No project.*Agent Codex/);
  button(page, /Computer /).press();
  button(page, /^Tokyo$/).press();
  assert.match(textOn(page), /Project Build.*Agent Claude Code.*Model Claude Opus 4.6/);
  await page.submit();
  const [host, draft] = drafts[0];
  assert.equal(host, 'tokyo');
  assert.equal(draft.projectPath, '/build');
  assert.equal(draft.agentId, 'claude-code');
  assert.deepEqual(draft.options, [{ id: 'model', value: 'claude-opus-4-6' }]);
});

test('picking an agent on another computer keeps Bot following on the original computer, while editing on the original stays edited', async () => {
  // 1. Follow Bot on Tokyo -> switch to York -> pick agent on York -> return to Tokyo: still follows Bot Ops.
  {
    const { page, store, drafts } = copyForm();
    store.hostAgentsByHost.york = store.hostAgentsByHost.tokyo;
    assertFollowing(page, 'Ops');
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    button(page, /Agent /).press();
    button(page, /^Codex$/).press();
    assert.match(textOn(page), /Agent Codex/);
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assertFollowing(page, 'Ops');
    await page.submit();
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].inheritBotAgent, true);
  }

  // 2. Edit agent on Tokyo -> switch to York -> return to Tokyo: stays edited (not following Bot).
  {
    const { page, drafts } = copyForm();
    button(page, /Agent /).press();
    button(page, /^Claude Code$/).press();
    button(page, /Model /).press();
    button(page, /^Claude Opus 4.6$/).press();
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assert.match(textOn(page), /Agent Claude Code.*Model Claude Opus 4.6/);
    await page.submit();
    assert.equal(drafts[0][1].botId, 'bot-1');
    assert.equal(drafts[0][1].inheritBotAgent, undefined);
    assert.equal(drafts[0][1].agentId, 'claude-code');
    assert.deepEqual(drafts[0][1].options, [{ id: 'model', value: 'claude-opus-4-6' }]);
  }
});

test('returning to a computer whose saved agent or project was removed falls back to default, while unloaded lists preserve saved choices', async () => {
  // Removed agent and project fall back to default.
  {
    const { page, store, drafts } = copyForm({
      duplicateFrom: baseBotRoutine({
        botId: undefined,
        inheritBotAgent: false,
        projectPath: '/build',
        agentId: 'claude-code',
        options: [{ id: 'model', value: 'claude-opus-4-6' }],
      }),
    });
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    store.hostAgentsByHost.tokyo = [{ id: 'codex', name: 'Codex' }];
    store.hostProjectsByHost.tokyo = [];
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assert.match(textOn(page), /Project No project.*Agent Codex/);
    await page.submit();
    assert.equal(drafts[0][1].projectPath, null);
    assert.equal(drafts[0][1].agentId, 'codex');
    assert.deepEqual(drafts[0][1].options, []);
  }

  // Unloaded lists preserve saved agent, project and model until loaded.
  {
    const { page, store } = copyForm({
      duplicateFrom: baseBotRoutine({
        botId: undefined,
        inheritBotAgent: false,
        projectPath: '/build',
        agentId: 'claude-code',
        options: [{ id: 'model', value: 'claude-opus-4-6' }],
      }),
    });
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    delete store.hostAgentsByHost.tokyo;
    delete store.hostProjectsByHost.tokyo;
    delete store.agentOptionsByHost.tokyo;
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assert.equal(page.projectPath, '/build');
    assert.equal(page.agentId, 'claude-code');
    assert.deepEqual(page.options, [{ id: 'model', value: 'claude-opus-4-6' }]);
  }
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function retryForm(availableAgents, overrides = {}) {
  const drafts = [];
  const store = {
    bots: [],
    hosts: [
      { id: 'tokyo', name: 'Tokyo', signal: 'connected' },
      { id: 'york', name: 'York', signal: 'connected' },
    ],
    hostAgentsByHost: { york: [{ id: 'codex', name: 'Codex' }] },
    hostProjectsByHost: {},
    agentOptionsByHost: {},
    selectedHostId: 'tokyo',
    isHostConnected: id => store.hosts.some(h => h.id === id && h.signal === 'connected'),
    hasCurrentBotList: () => false,
    botById: () => undefined,
    agentDisplayName: (_hostId, agentId) => ({ 'claude-code': 'Claude Code', codex: 'Codex' }[agentId] ?? agentId),
    selectableModelChoices: () => [],
    selectableEffortOption: () => undefined,
    modelWordsFor: (_h, _a, raw) => kit.modelNameOnly(raw),
    formatEffortChoiceLabel: (_h, _a, _m, raw) => raw,
    routineZoneByHost: { tokyo: 'Asia/Tokyo', york: 'America/New_York' },
    availableAgents,
    createRoutine: async (hostId, draft) => { drafts.push([hostId, draft]); return { id: 'made' }; },
    ...overrides,
  };
  const page = open(NewRoutinePage, { store, palette: {}, lang: 'en' });
  return { page, store, drafts };
}

test('first agent-list failure shows error and Retry, disables Create, and retrying loads agents without clearing fields', async () => {
  const calls = [];
  const first = deferred();
  const second = deferred();
  const { page, store, drafts } = retryForm(hostId => {
    calls.push(hostId);
    return calls.length === 1 ? first.promise : second.promise;
  });

  // Still loading on initial connect: not treated as failed yet.
  page.name = 'Morning digest';
  page.prompt = 'Check nightly runs';
  page.schedule = { kind: 'weekly', days: [1, 3, 5], time: '08:30' };
  assert.deepEqual(calls, ['tokyo']);
  assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
  assert.equal(page.canSubmit(), false);

  // First load fails -> shows message and Retry in EN and ZH, Create stays disabled.
  first.reject(new Error('timeout'));
  await flush();
  assert.match(textOn(page), /Couldn’t read agents.*Retry/);
  assert.equal(page.canSubmit(), false);
  assert.ok(!controls(page).some(c => c.label === 'Create'));
  page.lang = 'zh-CN';
  assert.match(textOn(page), /没读到智能体.*重试/);
  page.lang = 'en';

  // Tap Retry -> switches to loading state and cannot double-tap.
  button(page, /^Retry$/).press();
  assert.deepEqual(calls, ['tokyo', 'tokyo']);
  assert.ok(!controls(page).some(c => c.label === 'Retry'));
  assert.ok(all(page, 'TurnDots').length > 0);
  page.retryAgents?.();
  assert.deepEqual(calls, ['tokyo', 'tokyo']);

  // Retry succeeds -> error disappears, first agent shown, Create enabled, filled fields intact.
  const loaded = [{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }];
  store.hostAgentsByHost = { ...store.hostAgentsByHost, tokyo: loaded };
  second.resolve(loaded);
  await flush();
  assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
  assert.match(textOn(page), /Agent Claude Code/);
  assert.equal(page.canSubmit(), true);
  assert.equal(page.name, 'Morning digest');
  assert.equal(page.prompt, 'Check nightly runs');
  assert.deepEqual(page.schedule, { kind: 'weekly', days: [1, 3, 5], time: '08:30' });
  button(page, /^Create$/).press();
  assert.equal(drafts[0][0], 'tokyo');
  assert.equal(drafts[0][1].agentId, 'claude-code');
  assert.equal(drafts[0][1].name, 'Morning digest');
  assert.equal(drafts[0][1].prompt, 'Check nightly runs');
  assert.deepEqual(drafts[0][1].schedule, { kind: 'weekly', days: [1, 3, 5], time: '08:30' });
});

test('switching computers clears previous failure, ignores late in-flight failure, and deduplicates concurrent reads', async () => {
  // 1. After failure on Tokyo, switching to York does not show Tokyo’s failure.
  {
    const first = deferred();
    const { page } = retryForm(() => first.promise);
    page.prompt = 'Check';
    first.reject(new Error('boom'));
    await flush();
    assert.match(textOn(page), /Couldn’t read agents.*Retry/);
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
    assert.match(textOn(page), /Agent Codex/);
    assert.equal(page.canSubmit(), true);
  }

  // 2. Switching away mid-flight ignores a late failure on the old computer.
  {
    const pending = deferred();
    const { page } = retryForm(() => pending.promise);
    page.prompt = 'Check';
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    pending.reject(new Error('late'));
    await flush();
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
    assert.equal(page.canSubmit(), true);
  }

  // 3. Returning while the same computer’s read is still in flight reuses it and still surfaces its failure.
  {
    const calls = [];
    const pending = deferred();
    const { page } = retryForm(hostId => {
      calls.push(hostId);
      return pending.promise;
    });
    button(page, /Computer /).press();
    button(page, /^York$/).press();
    button(page, /Computer /).press();
    button(page, /^Tokyo$/).press();
    assert.deepEqual(calls, ['tokyo']);
    pending.reject(new Error('still failed'));
    await flush();
    assert.match(textOn(page), /Couldn’t read agents.*Retry/);
  }

  // 4. Closing the page discards a late failure.
  {
    const pending = deferred();
    const { page } = retryForm(() => pending.promise);
    page.aboutToDisappear?.();
    pending.reject(new Error('closed'));
    await flush();
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
  }
});

test('reconnect auto-retries once after failure and a late host list clears the failure', async () => {
  // 1. Agents arriving on their own clear a prior failure.
  {
    const first = deferred();
    const { page, store } = retryForm(() => first.promise);
    page.prompt = 'Check';
    first.reject(new Error('fail'));
    await flush();
    assert.match(textOn(page), /Couldn’t read agents.*Retry/);
    store.hostAgentsByHost = { ...store.hostAgentsByHost, tokyo: [{ id: 'codex', name: 'Codex' }] };
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
    assert.match(textOn(page), /Agent Codex/);
    assert.equal(page.canSubmit(), true);
  }

  // 2. Disconnecting and reconnecting triggers one automatic retry.
  {
    const calls = [];
    const first = deferred();
    const second = deferred();
    const { page, store } = retryForm(hostId => {
      calls.push(hostId);
      return calls.length === 1 ? first.promise : second.promise;
    });
    page.prompt = 'Check';
    first.reject(new Error('first fail'));
    await flush();
    assert.match(textOn(page), /Couldn’t read agents.*Retry/);

    // Disconnect Tokyo.
    store.hosts = [
      { id: 'tokyo', name: 'Tokyo', signal: 'offline' },
      { id: 'york', name: 'York', signal: 'connected' },
    ];
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);

    // Reconnect Tokyo -> auto-retries once, not failed while in flight.
    store.hosts = [
      { id: 'tokyo', name: 'Tokyo', signal: 'connected' },
      { id: 'york', name: 'York', signal: 'connected' },
    ];
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
    assert.deepEqual(calls, ['tokyo', 'tokyo']);

    const loaded = [{ id: 'claude-code', name: 'Claude Code' }];
    store.hostAgentsByHost = { ...store.hostAgentsByHost, tokyo: loaded };
    second.resolve(loaded);
    await flush();
    assert.doesNotMatch(textOn(page), /Couldn’t read agents|Retry/);
    assert.match(textOn(page), /Agent Claude Code/);
    assert.equal(page.canSubmit(), true);
  }
});


test('closing NewRoutinePage mid-submit skips onCreated on success and toasts without writing errorText on failure', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });

  // 1. In-flight submit resolves after page disappears: routine is still created, onCreated is not called.
  {
    const pending = deferred();
    const createdCalls = [];
    const toasts = [];
    const routines = [];
    const store = {
      hosts: [{ id: 'tokyo', signal: 'connected' }],
      hostAgentsByHost: { tokyo: [{ id: 'codex' }] },
      selectedHostId: 'tokyo',
      isHostConnected: () => true,
      routineZoneByHost: { tokyo: 'Asia/Tokyo' },
      showToast: (...args) => toasts.push(args),
      createRoutine: async (hostId, draft) => {
        const result = await pending.promise;
        routines.push({ hostId, draft, id: result.id });
        return result;
      },
    };
    const page = open(NewRoutinePage, {
      store, palette: {}, lang: 'en', onCreated: r => createdCalls.push(r),
    });
    page.prompt = 'Nightly check';
    const submitting = page.submit();
    page.aboutToDisappear();
    pending.resolve({ id: 'r-new', hostId: 'tokyo' });
    await submitting;
    assert.equal(routines.length, 1);
    assert.deepEqual(createdCalls, []);
    assert.equal(page.errorText, '');
    assert.deepEqual(toasts, []);
  }

  // 2. In-flight submit fails after page disappears: errorText stays empty and a failure toast is shown.
  for (const lang of ['en', 'zh-CN']) {
    const pending = deferred();
    const createdCalls = [];
    const toasts = [];
    const store = {
      hosts: [{ id: 'tokyo', signal: 'connected' }],
      hostAgentsByHost: { tokyo: [{ id: 'codex' }] },
      selectedHostId: 'tokyo',
      isHostConnected: () => true,
      routineZoneByHost: { tokyo: 'Asia/Tokyo' },
      showToast: (...args) => toasts.push(args),
      createRoutine: () => pending.promise,
    };
    const page = open(NewRoutinePage, {
      store, palette: {}, lang, onCreated: r => createdCalls.push(r),
    });
    page.prompt = 'Nightly check';
    const submitting = page.submit();
    page.aboutToDisappear();
    const err = new Error('Host is offline');
    pending.reject(err);
    await submitting;
    assert.deepEqual(createdCalls, []);
    assert.equal(page.errorText, '');
    assert.deepEqual(toasts, [[friendlyErrorWords(err, lang), '', undefined, 'alert']]);
  }

  // 3. Submit fails while page is still open: errorText is written, saving resets, no toast.
  {
    const pending = deferred();
    const toasts = [];
    const store = {
      hosts: [{ id: 'tokyo', signal: 'connected' }],
      hostAgentsByHost: { tokyo: [{ id: 'codex' }] },
      selectedHostId: 'tokyo',
      isHostConnected: () => true,
      routineZoneByHost: { tokyo: 'Asia/Tokyo' },
      showToast: (...args) => toasts.push(args),
      createRoutine: () => pending.promise,
    };
    const page = open(NewRoutinePage, { store, palette: {}, lang: 'zh-CN' });
    page.prompt = 'Nightly check';
    const submitting = page.submit();
    const err = new Error('Host is offline');
    pending.reject(err);
    await submitting;
    assert.equal(page.errorText, friendlyErrorWords(err, 'zh-CN'));
    assert.equal(page.saving, false);
    assert.deepEqual(toasts, []);
  }
});



test('RoutineWhereRows agents load failure row has 48vp Retry target, scaled fonts, and retrying screen-reader label', () => {
  const typography = load('theme/Typography.ets');
  const { RoutineWhereRows: RealRoutineWhereRows } = load('components/RoutineForm.ets', {
    ...scope,
    scaledFont: typography.scaledFont,
  });

  const make = (lang, agentsLoadStatus, textSizeIndex) => {
    const store = {
      hosts: [{ id: 'tokyo', name: 'Tokyo', signal: 'connected' }],
      hostAgentsByHost: {},
      hostProjectsByHost: {},
      agentOptionsByHost: {},
      textSizeIndex,
      isHostConnected: () => true,
      agentDisplayName: (_h, id) => id,
    };
    return open(RealRoutineWhereRows, {
      store,
      hostId: 'tokyo',
      allowHostChange: false,
      projectPath: null,
      agentId: '',
      noAgents: false,
      agentsLoadStatus,
      onRetryAgents: () => {},
      options: [],
      palette: {},
      lang,
    });
  };

  // 1. Failed state: Retry hit target height >= 48 and fonts scale with store.textSizeIndex.
  const normal = make('en', 'failed', 2);
  const large = make('en', 'failed', 6);
  const retryNormal = textNodes(normal).find(t => t.text === 'Retry');
  const retryLarge = textNodes(large).find(t => t.text === 'Retry');
  const msgNormal = textNodes(normal).find(t => t.text === routineText.yuyuRoutineText('en').agentsLoadFailed);
  const msgLarge = textNodes(large).find(t => t.text === routineText.yuyuRoutineText('en').agentsLoadFailed);
  assert.ok(retryNormal && retryLarge && msgNormal && msgLarge);
  assert.ok((retryNormal.set.constraintSize?.[0]?.minHeight ?? 0) >= 48, 'Retry minHeight should be >= 48');
  assert.ok((retryNormal.set.constraintSize?.[0]?.minWidth ?? 0) >= 48, 'Retry minWidth should be >= 48');
  assert.equal(msgNormal.set.fontSize?.[0], typography.scaledFont(13, 2));
  assert.equal(msgLarge.set.fontSize?.[0], typography.scaledFont(13, 6));
  assert.ok(msgLarge.set.fontSize[0] > msgNormal.set.fontSize[0]);
  assert.equal(retryNormal.set.fontSize?.[0], typography.scaledFont(13.5, 2));
  assert.equal(retryLarge.set.fontSize?.[0], typography.scaledFont(13.5, 6));
  assert.ok(retryLarge.set.fontSize[0] > retryNormal.set.fontSize[0]);

  // 2. Retrying state: screen reader announces retrying in EN and ZH.
  for (const [lang, expected] of [['en', /retrying/i], ['zh-CN', /正在重试|重试中/]]) {
    const retrying = make(lang, 'retrying', 2);
    const spokenRow = all(retrying, 'Row').find(r => typeof r.accessibilityText?.[0] === 'string' && r.accessibilityText[0].length > 0);
    assert.ok(spokenRow, `retrying row should have accessibilityText in ${lang}`);
    assert.equal(spokenRow.accessibilityGroup?.[0], true);
    assert.match(spokenRow.accessibilityText[0], expected);
  }
});


test('NewRoutinePage suppresses late toast and callbacks after account switch, owner change, or lock', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });

  const makeCase = ({ lang = 'zh-CN' } = {}) => {
    accountSession.sessionGeneration = 1;
    securityLock.isLocked = false;
    securityLock.lockCount = 0;
    let owner = '["official","acct-a"]';
    const pending = deferred();
    const createdCalls = [];
    const toasts = [];
    const listeners = new Set();
    const store = {
      hosts: [{ id: 'tokyo', signal: 'connected' }],
      hostAgentsByHost: { tokyo: [{ id: 'codex' }] },
      selectedHostId: 'tokyo',
      isHostConnected: () => true,
      routineZoneByHost: { tokyo: 'Asia/Tokyo' },
      workflowOwner: () => owner,
      showToast: (...args) => toasts.push(args),
      onHostConnectionChange: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      createRoutine: () => pending.promise,
    };
    const page = open(NewRoutinePage, {
      store, palette: {}, lang, onCreated: r => createdCalls.push(r),
    });
    page.prompt = 'Nightly check';
    const unlock = () => {
      securityLock.isLocked = false;
      for (const fn of [...listeners]) fn('');
    };
    return {
      page, store, pending, createdCalls, toasts, listeners, unlock,
      setOwner: (next) => { owner = next; },
    };
  };

  // 1. Account switch or owner change suppresses callbacks, errorText, and toasts on both open and closed pages, and always resets saving.
  for (const kind of ['owner', 'session']) {
    for (const closed of [true, false]) {
      for (const outcome of ['reject', 'resolve']) {
        const c = makeCase();
        const submitting = c.page.submit();
        if (closed) c.page.aboutToDisappear();
        if (kind === 'owner') c.setOwner('["official","acct-b"]');
        if (kind === 'session') accountSession.sessionGeneration += 1;
        if (outcome === 'reject') c.pending.reject(new Error('Host is offline'));
        else c.pending.resolve({ id: 'r-new', hostId: 'tokyo' });
        await submitting;

        assert.equal(c.page.saving, false, `${kind}/${closed}/${outcome}: saving must reset`);
        assert.deepEqual(c.createdCalls, [], `${kind}/${closed}/${outcome}: onCreated must not fire`);
        assert.deepEqual(c.toasts, [], `${kind}/${closed}/${outcome}: late toast must not show`);
        assert.equal(c.page.errorText, '', `${kind}/${closed}/${outcome}: errorText must stay empty`);
      }
    }
  }

  // 2. Open page: locking and unlocking before the response arrives still finishes normally and resets saving.
  for (const outcome of ['resolve', 'reject']) {
    const c = makeCase({ lang: 'en' });
    const submitting = c.page.submit();
    assert.equal(c.page.saving, true);
    securityLock.isLocked = true;
    securityLock.lockCount += 1;
    securityLock.isLocked = false;
    if (outcome === 'resolve') c.pending.resolve({ id: 'r-unlocked', hostId: 'tokyo' });
    else c.pending.reject(new Error('Host is offline'));
    await submitting;

    assert.equal(c.page.saving, false, `open relocked ${outcome}: saving must reset`);
    if (outcome === 'resolve') {
      assert.equal(c.createdCalls.length, 1);
      assert.equal(c.createdCalls[0].id, 'r-unlocked');
      assert.equal(c.page.errorText, '');
    } else {
      assert.deepEqual(c.createdCalls, []);
      assert.ok(c.page.errorText.length > 0, 'open relocked reject: errorText should be shown');
    }
    assert.deepEqual(c.toasts, []);
  }

  // 3. Response arrives while still locked: silent while locked (saving still resets), then delivers on unlock (or stays silent if account changed while locked).
  for (const [closed, outcome] of [[false, 'resolve'], [false, 'reject'], [true, 'reject'], [true, 'resolve']]) {
    const c = makeCase({ lang: 'zh-CN' });
    const submitting = c.page.submit();
    if (closed) c.page.aboutToDisappear();
    securityLock.isLocked = true;
    securityLock.lockCount += 1;
    if (outcome === 'resolve') c.pending.resolve({ id: 'r-deferred', hostId: 'tokyo' });
    else c.pending.reject(new Error('Host is offline'));
    await submitting;

    assert.equal(c.page.saving, false, `locked ${closed}/${outcome}: saving must reset`);
    assert.deepEqual(c.createdCalls, [], `locked ${closed}/${outcome}: silent while locked`);
    assert.deepEqual(c.toasts, [], `locked ${closed}/${outcome}: no toast while locked`);
    assert.equal(c.page.errorText, '', `locked ${closed}/${outcome}: no errorText while locked`);

    c.unlock();
    if (outcome === 'resolve') {
      assert.equal(c.createdCalls.length, closed ? 0 : 1);
      assert.deepEqual(c.toasts, []);
    } else if (closed) {
      assert.equal(c.toasts.length, 1, 'closed failure toast delivers after unlock');
      assert.equal(c.toasts[0][3], 'alert');
    } else {
      assert.ok(c.page.errorText.length > 0, 'open failure errorText delivers after unlock');
      assert.deepEqual(c.toasts, []);
    }
    assert.equal(c.listeners.size, 0, 'unlock listener must unsubscribe after delivery');
  }

  // 4. Closed failure arriving while locked is dropped if account switches before unlock.
  {
    const c = makeCase({ lang: 'zh-CN' });
    const submitting = c.page.submit();
    c.page.aboutToDisappear();
    securityLock.isLocked = true;
    securityLock.lockCount += 1;
    c.pending.reject(new Error('Host is offline'));
    await submitting;
    accountSession.sessionGeneration += 1;
    c.unlock();
    assert.deepEqual(c.toasts, []);
    assert.equal(c.listeners.size, 0);
  }

  accountSession.sessionGeneration = 1;
  securityLock.isLocked = false;
  securityLock.lockCount = 0;
});
