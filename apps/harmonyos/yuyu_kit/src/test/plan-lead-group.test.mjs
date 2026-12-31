import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load, open, textOn } from './ets-page.mjs';
import * as limitsModel from '../../../entry/src/main/ets/state/UsageLimitsModel.ts';
import * as format from '../../../entry/src/main/ets/state/UsageLimitsFormat.ts';
import * as subscriptions from '../../../entry/src/main/ets/state/UsageSubscriptions.ts';
import * as subscriptionText from '../../../entry/src/main/ets/state/UsageSubscriptionText.ts';
import * as usageWords from '../../../entry/src/main/ets/yuyu/parity/YuyuUsageText.ts';
import { computerFigure, computerQuotas } from '../../../entry/src/main/ets/yuyu/parity/YuyuComputersModel.ts';
import { orderedQuota } from '../../../entry/src/main/ets/yuyu/parity/YuyuUsageModel.ts';
import { HomeUsage } from '../../../entry/src/main/ets/form/HomeUsage.ts';
import { homeSnapshot } from '../../../entry/src/main/ets/form/HomeSnapshot.ts';
import { homeData } from '../../../entry/src/main/ets/form/HomeData.ts';

// The same file as in Android yuyu-kit, so both apps keep one rule.
const fixture = JSON.parse(readFileSync(new URL('./vectors/plan-lead-group.json', import.meta.url), 'utf8'));
const limitsOf = name => fixture.cases.find(item => item.name === name).limits;
const now = fixture.now;

const place = {
  hostId: 'h1', hostName: 'Studio', connected: true, agentName: 'Agent', agentId: 'antigravity', harnessName: 'Antigravity',
};
const makeCard = (key, name, limits, extra = {}) => ({
  key, id: key, name, agentId: key, hostId: 'h1', provider: false, plan: null, tier: null, email: null,
  limits, balances: [], resets: null, state: 'ready', readAt: now, readOn: 'h1', places: [place], targets: [place],
  ...extra,
});

for (const item of fixture.cases) {
  test(`plan lead group: ${item.name}`, () => {
    const window = limitsModel.usageLimitsLeadTightest(item.limits, now);
    const actual = window && {
      window: window.limit.window,
      percent: window.percent,
      reached: window.reached,
    };
    assert.deepEqual(actual, item.expected);
  });
}

test('usageLimitsWindows marks untimed 100% as reached, ignores stale and extraUsage', () => {
  const windows = limitsModel.usageLimitsWindows([
    { window: 'seven_day_a', label: 'Weekly · A', usedPercent: 100, resetsAt: null, state: 'ok', observedAt: now },
    { window: 'seven_day_b', label: 'Weekly · B', usedPercent: 100, resetsAt: now - 1, state: 'reached', observedAt: now },
    { window: 'seven_day_c', label: 'Weekly · C', usedPercent: 100, resetsAt: now + 3600000, state: 'reached', observedAt: now, extraUsage: true },
  ], now);
  const byId = Object.fromEntries(windows.map(item => [item.limit.window, item]));
  assert.equal(byId.seven_day_a.reached, true);
  assert.equal(byId.seven_day_b.reached, false);
  assert.equal(byId.seven_day_b.percent, 0);
  assert.equal(byId.seven_day_c.reached, false);
});

test('usageLimitsFullest ranks accounts by their primary group only', () => {
  const antigravity = makeCard('ag', 'Antigravity', limitsOf('gemini primary while claude and gpt are used up'));
  const codex = makeCard('codex', 'Codex', [
    { window: 'seven_day', label: 'Weekly', usedPercent: 80, resetsAt: now + 432000000, state: 'ok', observedAt: now },
  ]);
  const fullest = limitsModel.usageLimitsFullest([antigravity, codex], now);
  assert.equal(fullest?.card.id, 'codex');
  assert.equal(fullest?.window.percent, 80);

  const single = limitsModel.usageLimitsFullest([antigravity], now);
  assert.equal(single?.window.limit.window, 'seven_day_gemini_models');
  assert.equal(single?.window.percent, 47);
  assert.equal(single?.window.reached, false);
});

test('computerFigure reports the primary group percentage rather than a used-up secondary pool', () => {
  const agent = { id: 'antigravity', name: 'Antigravity', state: 'ready', account: { kind: 'account', label: 'Pro' } };
  const summaryFor = limits => ({ quotas: computerQuotas('h1', [{ ...agent, limits }]) });
  const figure = computerFigure('h1', summaryFor(limitsOf('gemini primary while claude and gpt are used up')), agent, 'used', 'en', now);
  assert.equal(figure?.text, '61% used · 39% left');
  assert.equal(figure?.share, 0.61);

  const usedUp = computerFigure('h1', summaryFor(limitsOf('first group used up without reset time')), agent, 'used', 'en', now);
  assert.equal(usedUp?.text, '100% used · 0% left');
  assert.equal(usedUp?.share, 1);

  const expiredPrimary = summaryFor([
    { window: 'seven_day_gemini_models', label: 'Weekly · Gemini Models', usedPercent: 47, resetsAt: now - 1000, state: 'ok', observedAt: now },
    { window: 'seven_day_claude_and_gpt_models', label: 'Weekly · Claude and GPT models', usedPercent: 100, resetsAt: now + 3600000, state: 'reached', observedAt: now },
  ]);
  assert.equal(computerFigure('h1', expiredPrimary, agent, 'used', 'en', now), undefined);
});

test('orderedQuota sorts both risk and reset by the primary group', () => {
  const antigravity = makeCard('ag', 'Antigravity', limitsOf('gemini primary while claude and gpt are used up'));
  const other = makeCard('other', 'Other', [
    { window: 'five_hour', label: '5-hour', usedPercent: 80, resetsAt: now + 5400000, state: 'ok', observedAt: now },
  ]);
  const ids = new Map([['ag', 'ag'], ['other', 'other']]);
  assert.deepEqual(orderedQuota([antigravity, other], 'risk', ids, '', now).map(card => card.id), ['other', 'ag']);
  // Gemini resets in 2h while Claude and GPT resets in 1h; Other resets in 1.5h, so Other comes first.
  assert.deepEqual(orderedQuota([antigravity, other], 'reset', ids, '', now).map(card => card.id), ['other', 'ag']);
});

test('UsageLimitsSection priority follows primary group and untimed reached windows avoid empty reset text', () => {
  const parts = {
    ...limitsModel, ...format, ...subscriptions, ...subscriptionText, ...usageWords,
    i18n: { System: { is24HourClock: () => true } },
    scaledFont: size => size, usageLimitsColor: () => '',
  };
  Object.assign(parts, load('components/UsageSubscriptionRow.ets', parts));
  Object.assign(parts, load('components/UsageSubscriptionPanel.ets', parts));
  const { UsageLimitsSection } = load('components/UsageLimitsSection.ets', parts);

  const ag = makeCard('ag', 'Antigravity', limitsOf('gemini primary while claude and gpt are used up'));
  const untimedReached = makeCard('untimed', 'Untimed', limitsOf('first group used up without reset time'));
  const calm = makeCard('calm', 'Calm', limitsOf('single group not used up keeps existing result'));
  const section = open(UsageLimitsSection, {
    cards: [calm, ag, untimedReached], subscriptionDates: true, now, palette: {}, language: 'en',
  });
  const ordered = section.rows(false).map(card => card.id);
  assert.equal(ordered[0], 'untimed');
  assert.deepEqual(ordered.slice(1), ['calm', 'ag']);
  assert.equal(section.priority(ag), 4);
  assert.equal(section.priority(untimedReached), 3);
  const rendered = textOn(section);
  assert.doesNotMatch(rendered, /Resets\s*$/m);
  assert.doesNotMatch(rendered, /重置\s*$/m);
});

test('HomeUsage widget snapshot uses primary group and omits reset text for untimed reached windows', async () => {
  const usage = new HomeUsage();
  const agents = [
    {
      id: 'antigravity', name: 'Antigravity', state: 'ready',
      account: { kind: 'subscription', label: 'Antigravity' },
      limits: limitsOf('gemini primary while claude and gpt are used up'),
    },
    {
      id: 'codex', name: 'Codex', state: 'ready',
      account: { kind: 'subscription', label: 'Codex' },
      limits: [
        { window: 'seven_day', label: 'Weekly', usedPercent: 100, resetsAt: null, state: 'reached', observedAt: now },
      ],
    },
  ];
  await usage.read(['h1'], ['PlanLimits'], async () => agents, now);
  const snap = homeSnapshot();
  snap.ownerId = '0123456789abcdef';
  usage.fill(snap, new Set(['h1']), true);
  const shown = homeData('PlanLimits', snap, false, now);
  assert.equal(shown.rows[0].title, 'Codex');
  assert.equal(shown.rows[0].label, 'Used 100%');
  assert.equal(shown.rows[0].detail, '');
  assert.equal(shown.rows[0].attention, true);
  assert.equal(shown.rows[1].title, 'Antigravity');
  assert.equal(shown.rows[1].label, 'Used 61%');
  assert.equal(shown.rows[1].attention, false);
});
