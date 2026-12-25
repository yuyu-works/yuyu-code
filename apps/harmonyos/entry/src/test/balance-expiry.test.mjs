import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';
import {
  usageLimitsBalanceExpiry,
  usageLimitsBalanceSummary,
  usageLimitsHasBalanceExpiry,
} from '../main/ets/state/UsageLimitsFormat.ts';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const FUTURE = Date.UTC(2026, 11, 31, 18, 0, 0); // Dec 31, 2026 in UTC; Jan 1, 2027 in Asia/Shanghai
const PAST = Date.UTC(2026, 11, 1, 12, 0, 0);

test('usageLimitsBalanceExpiry formats active, expired, and absent expiry dates', () => {
  const active = { label: '加油包', amount: 500, currency: 'credits', expiresAt: FUTURE };
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'en', 'UTC'), 'Expires Dec 31, 2026');
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'zh-CN', 'UTC'), '2026年12月31日 到期');
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'zh-CN', 'Asia/Shanghai'), '2027年1月1日 到期');

  const expired = { label: '组织资源包', amount: 0, currency: 'credits', expiresAt: PAST };
  assert.equal(usageLimitsBalanceExpiry(expired, NOW, 'en', 'UTC'), 'Expired Dec 1, 2026');
  assert.equal(usageLimitsBalanceExpiry(expired, NOW, 'zh-CN', 'UTC'), '已于 2026年12月1日 过期');

  const exactNow = { label: 'Boundary', amount: 10, currency: 'credits', expiresAt: NOW };
  assert.equal(usageLimitsBalanceExpiry(exactNow, NOW, 'en', 'UTC'), 'Expired Dec 25, 2026');

  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD' }, NOW, 'en', 'UTC'), null);
  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD', expiresAt: null }, NOW, 'zh-CN', 'UTC'), null);
  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD', expiresAt: 0 }, NOW, 'en', 'UTC'), null);
});

test('usageLimitsBalanceSummary appends expiry note only when expiresAt is set', () => {
  const active = { label: 'Add-on', amount: 500, currency: 'credits', expiresAt: FUTURE };
  assert.equal(usageLimitsBalanceSummary(active, NOW, 'en', 'UTC'), '500 credits · Expires Dec 31, 2026');
  assert.equal(usageLimitsBalanceSummary(active, NOW, 'zh-CN', 'UTC'), '500 credits · 2026年12月31日 到期');

  const plain = { label: 'Balance', amount: 12.5, currency: 'USD' };
  assert.equal(usageLimitsBalanceSummary(plain, NOW, 'en', 'UTC'), '$12.50');
  assert.equal(usageLimitsHasBalanceExpiry([plain]), false);
  assert.equal(usageLimitsHasBalanceExpiry([plain, active]), true);
});

test('UsageLimitsFeed preserves balance expiresAt from host agent status', async () => {
  let latest = null;
  const feed = new UsageLimitsFeed(
    async (_hostId, method) => {
      if (method === 'agents.list') {
        return [
          {
            id: 'qoder',
            name: 'Qoder',
            harnessId: 'qoder',
            state: 'ready',
            limits: [],
            balances: [
              { label: '加油包', amount: 300, currency: 'credits', expiresAt: FUTURE },
              { label: '组织资源包', amount: 100, currency: 'credits', expiresAt: PAST },
              { label: '永久余额', amount: 50, currency: 'credits' },
            ],
          },
        ];
      }
      return null;
    },
    (state) => { latest = state; },
    () => NOW,
  );
  feed.open([{ id: 'h1', name: 'Mac', online: true }], ['h1']);
  await feed.refresh();
  feed.close();

  const card = latest?.limits?.cards?.find((c) => c.agentId === 'qoder');
  assert.ok(card, 'Qoder balance card should be present');
  assert.equal(card.balances.length, 3);
  assert.equal(card.balances[0].expiresAt, FUTURE);
  assert.equal(card.balances[1].expiresAt, PAST);
  assert.equal(card.balances[2].expiresAt, null);
});

test('HarmonyOS usage card and account page render balance expiry notes', () => {
  const section = readFileSync(new URL('../main/ets/components/UsageLimitsSection.ets', import.meta.url), 'utf8');
  const account = readFileSync(new URL('../main/ets/components/UsageLimitsAccountPage.ets', import.meta.url), 'utf8');
  assert.match(section, /usageLimitsBalanceExpiry|usageLimitsBalanceSummary/);
  assert.match(account, /usageLimitsBalanceExpiry/);
});
