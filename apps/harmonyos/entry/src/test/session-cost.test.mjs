import test from 'node:test';
import assert from 'node:assert/strict';
import {
  billedSessionCost,
  formatSessionCost,
  formatSessionCurrencyAmount,
  sessionCostAmounts,
} from '../../../yuyu_kit/src/main/ets/index.ts';
import { LiveSessions, mapSessionUsage } from '../main/ets/state/LiveSessions.ts';
import {
  formatSessionCostLabel,
  isSubscribedSessionAccount,
} from '../main/ets/state/SessionInfoModel.ts';

function decodeUsage(cost) {
  return mapSessionUsage({ used: 1, size: 2, cost });
}

test('mapSessionUsage decodes multi-currency others and custom flag', () => {
  const usage = decodeUsage({
    amount: 1.25,
    currency: 'CNY',
    others: [
      { currency: 'USD', amount: 0.5 },
      { currency: 'EUR', amount: -1 },
      { currency: '', amount: 2 },
    ],
    custom: true,
  });
  assert.ok(usage?.cost);
  assert.equal(usage.cost.amount, 1.25);
  assert.equal(usage.cost.currency, 'CNY');
  assert.deepEqual(usage.cost.others, [{ currency: 'USD', amount: 0.5 }]);
  assert.equal(usage.cost.custom, true);
  assert.deepEqual(sessionCostAmounts(usage.cost), [
    { currency: 'CNY', amount: 1.25 },
    { currency: 'USD', amount: 0.5 },
  ]);
});

test('mapSessionUsage preserves cost-only usage and rejects negative primary amounts', () => {
  const zeroPrimaryWithOther = mapSessionUsage({
    used: 0,
    size: 0,
    cost: { amount: 0, currency: 'USD', others: [{ currency: 'CNY', amount: 3.4 }] },
  });
  assert.ok(zeroPrimaryWithOther?.cost);
  assert.equal(zeroPrimaryWithOther.cost.amount, 0);
  assert.deepEqual(zeroPrimaryWithOther.cost.others, [{ currency: 'CNY', amount: 3.4 }]);

  const negativePrimary = mapSessionUsage({
    used: 10,
    size: 100,
    cost: { amount: -0.25, currency: 'USD' },
  });
  assert.ok(negativePrimary);
  assert.equal(negativePrimary.cost, undefined);
});

test('LiveSessions session.open preserves multi-currency cost and custom flag', () => {
  const wire = new LiveSessions('h1', 'Studio Mac');
  const reqs = wire.openSession('sess-cost');
  wire.receive({ type: 'response', id: reqs[0].id, result: null });
  const update = wire.receive({
    type: 'response',
    id: reqs[1].id,
    result: {
      session: {
        id: 'sess-cost',
        title: 'Multi-currency session',
        projectPath: '/repo',
        agentId: 'claude',
        usage: {
          used: 500,
          size: 200000,
          cost: {
            amount: 1.25,
            currency: 'CNY',
            others: [{ currency: 'USD', amount: 0.5 }],
            custom: true,
          },
          tokens: { input: 300, output: 200, total: 500 },
        },
      },
      entries: [],
      seq: 0,
    },
  });
  assert.ok(update?.thread?.usage?.cost);
  assert.equal(formatSessionCost(update.thread.usage.cost), '≈ ¥1.25 + $0.50');
  assert.equal(update.thread.usage.cost.custom, true);
});

test('lists every currency without adding them', () => {
  const usage = decodeUsage({
    amount: 1.25,
    currency: 'CNY',
    others: [{ currency: 'USD', amount: 0.5 }],
  });
  const billed = billedSessionCost(usage, false);
  assert.ok(billed);
  assert.equal(formatSessionCost(billed), '≈ ¥1.25 + $0.50');
});

test('a subscription sees only a provider own prices', () => {
  const custom = decodeUsage({ amount: 1.25, currency: 'CNY', custom: true });
  assert.equal(formatSessionCost(billedSessionCost(custom, true)), '≈ ¥1.25');

  const reported = decodeUsage({ amount: 1.25, currency: 'USD' });
  assert.equal(billedSessionCost(reported, true), undefined);
  assert.equal(formatSessionCost(billedSessionCost(reported, false)), '≈ $1.25');
});

test('formatSessionCurrencyAmount formats ISO currencies and custom units', () => {
  assert.equal(formatSessionCurrencyAmount(1234.5, 'USD'), '$1,234.50');
  assert.equal(formatSessionCurrencyAmount(9.5, 'cny'), '¥9.50');
  assert.equal(formatSessionCurrencyAmount(2.1, 'EUR'), '€2.10');
  assert.equal(formatSessionCurrencyAmount(1500, 'JPY'), 'JP¥1,500');
  assert.equal(formatSessionCurrencyAmount(42, 'HKD'), '42.00 HKD');
  assert.equal(formatSessionCurrencyAmount(12.5, 'credits'), '12.5 credits');
});

test('isSubscribedSessionAccount distinguishes subscription plans from pay-as-you-go accounts', () => {
  assert.equal(
    isSubscribedSessionAccount({
      id: 'claude',
      name: 'Claude',
      account: { kind: 'account', label: 'Claude Max', tier: '5x' },
      limits: [],
    }),
    true,
  );
  assert.equal(
    isSubscribedSessionAccount({
      id: 'codex',
      name: 'Codex',
      account: { kind: 'account', label: 'ChatGPT Plus' },
      limits: [],
    }),
    true,
  );
  assert.equal(
    isSubscribedSessionAccount({
      id: 'claude-api',
      name: 'Claude',
      account: { kind: 'api_key', label: 'API key' },
      limits: [],
    }),
    false,
  );
  assert.equal(
    isSubscribedSessionAccount({
      id: 'deepseek',
      name: 'DeepSeek',
      account: { kind: 'account', label: 'DeepSeek' },
      limits: [],
    }),
    false,
  );
  assert.equal(isSubscribedSessionAccount(undefined), false);
});

test('formatSessionCostLabel aligns ContextSheet header for subscription and pay-as-you-go accounts', () => {
  const customMulti = decodeUsage({
    amount: 1.25,
    currency: 'CNY',
    others: [{ currency: 'USD', amount: 0.5 }],
    custom: true,
  });
  assert.equal(formatSessionCostLabel(customMulti, true, 9.99, 'en'), '≈ ¥1.25 + $0.50');

  const agentReported = decodeUsage({ amount: 1.25, currency: 'USD' });
  assert.equal(formatSessionCostLabel(agentReported, true, 0.42, 'en'), '$0.42 at API prices');
  assert.equal(formatSessionCostLabel(agentReported, true, 0.42, 'zh-CN'), '$0.42（按 API 价格）');
  assert.equal(formatSessionCostLabel(agentReported, true, undefined, 'en'), '');
  assert.equal(formatSessionCostLabel(agentReported, false, 0.42, 'en'), '≈ $1.25');
});
