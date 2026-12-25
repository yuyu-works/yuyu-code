import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';
import {
  usageLimitsBalanceExpiry,
  usageLimitsBalanceLabel,
  usageLimitsBalanceSummary,
  usageLimitsBalanceUnit,
  usageLimitsHasBalanceExpiry,
  usageLimitsMoney,
} from '../main/ets/state/UsageLimitsFormat.ts';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const FUTURE = Date.UTC(2026, 11, 31, 18, 0, 0); // Dec 31, 2026 in UTC; Jan 1, 2027 in Asia/Shanghai
const PAST = Date.UTC(2026, 11, 1, 12, 0, 0);

test('usageLimitsBalanceExpiry formats active, expired, and absent expiry dates', () => {
  const active = { label: 'Add-on credits', amount: 500, currency: 'credits', expiresAt: FUTURE };
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'en', 'UTC'), 'Expires Dec 31, 2026');
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'zh-CN', 'UTC'), '2026年12月31日 到期');
  assert.equal(usageLimitsBalanceExpiry(active, NOW, 'zh-CN', 'Asia/Shanghai'), '2027年1月1日 到期');

  const expired = { label: 'Org resource pack', amount: 0, currency: 'credits', expiresAt: PAST };
  assert.equal(usageLimitsBalanceExpiry(expired, NOW, 'en', 'UTC'), 'Expired Dec 1, 2026');
  assert.equal(usageLimitsBalanceExpiry(expired, NOW, 'zh-CN', 'UTC'), '已于 2026年12月1日 过期');

  const exactNow = { label: 'Balance', amount: 10, currency: 'credits', expiresAt: NOW };
  assert.equal(usageLimitsBalanceExpiry(exactNow, NOW, 'en', 'UTC'), 'Expired Dec 25, 2026');

  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD' }, NOW, 'en', 'UTC'), null);
  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD', expiresAt: null }, NOW, 'zh-CN', 'UTC'), null);
  assert.equal(usageLimitsBalanceExpiry({ label: 'Balance', amount: 10, currency: 'USD', expiresAt: 0 }, NOW, 'en', 'UTC'), null);
});

test('usageLimitsBalanceLabel translates desktop BALANCE_LABELS and preserves unknown names', () => {
  const expected = [
    ['Balance', 'Balance', '余额'],
    ['Prepaid balance', 'Prepaid balance', '预付余额'],
    ['Extra usage', 'Extra usage', '额外用量'],
    ['Add-on credits', 'Add-on credits', '加购积分'],
    ['Org resource pack', 'Org resource pack', '组织资源包'],
    ['Dedicated credits', 'Dedicated credits', '专属积分'],
    ['Workspace AI Credits', 'Workspace AI Credits', 'Workspace AI 积分'],
    ['Recharge balance', 'Recharge balance', '充值余额'],
    ['Bonus balance', 'Bonus balance', '赠送余额'],
    ['Bonus credits', 'Bonus credits', '赠送积分'],
    ['Paid overage on', 'Paid overage on · charges so far', '已开启超额付费 · 目前费用'],
  ];
  for (const [raw, en, zh] of expected) {
    assert.equal(usageLimitsBalanceLabel(raw, 'zh-CN'), zh);
    assert.equal(usageLimitsBalanceLabel(raw, 'en'), en);
  }
  assert.equal(usageLimitsBalanceLabel('G1 credits', 'zh-CN'), 'G1 credits');
  assert.equal(usageLimitsBalanceLabel('G1 credits', 'en'), 'G1 credits');
});

test('usageLimitsMoney and usageLimitsBalanceUnit localize units and format numbers like planBalance', () => {
  assert.equal(usageLimitsBalanceUnit('credits', 'zh-CN'), '积分');
  assert.equal(usageLimitsBalanceUnit('credits', 'en'), 'credits');
  assert.equal(usageLimitsBalanceUnit('requests', 'zh-CN'), '高级请求');
  assert.equal(usageLimitsBalanceUnit('requests', 'en'), 'premium requests');
  assert.equal(usageLimitsBalanceUnit('tokens', 'zh-CN'), 'tokens');

  const addOn = { label: 'Add-on credits', amount: 500, currency: 'credits', expiresAt: FUTURE };
  assert.equal(usageLimitsBalanceLabel(addOn.label, 'zh-CN'), '加购积分');
  assert.equal(usageLimitsMoney(addOn, 'zh-CN'), '500 积分');
  assert.equal(usageLimitsBalanceLabel(addOn.label, 'en'), 'Add-on credits');
  assert.equal(usageLimitsMoney(addOn, 'en'), '500 credits');

  assert.equal(usageLimitsMoney({ label: 'Extra usage', amount: 1200, currency: 'requests' }, 'zh-CN'), '1,200 高级请求');
  assert.equal(usageLimitsMoney({ label: 'Extra usage', amount: 1200, currency: 'requests' }, 'en'), '1,200 premium requests');
  assert.equal(usageLimitsMoney({ label: 'Custom', amount: 12.5, currency: 'tokens' }, 'en'), '12.5 tokens');
  assert.equal(usageLimitsMoney({ label: 'Custom', amount: 500, currency: 'pts' }, 'zh-CN'), '500 pts');
});

test('usageLimitsBalanceSummary appends expiry note with localized unit', () => {
  const active = { label: 'Add-on credits', amount: 500, currency: 'credits', expiresAt: FUTURE };
  assert.equal(usageLimitsBalanceSummary(active, NOW, 'en', 'UTC'), '500 credits · Expires Dec 31, 2026');
  assert.equal(usageLimitsBalanceSummary(active, NOW, 'zh-CN', 'UTC'), '500 积分 · 2026年12月31日 到期');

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
              { label: 'Add-on credits', amount: 300, currency: 'credits', expiresAt: FUTURE },
              { label: 'Org resource pack', amount: 100, currency: 'credits', expiresAt: PAST },
              { label: 'Balance', amount: 50, currency: 'credits' },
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

test('HarmonyOS usage card and account page render localized balance labels and expiry notes', () => {
  const section = readFileSync(new URL('../main/ets/components/UsageLimitsSection.ets', import.meta.url), 'utf8');
  const account = readFileSync(new URL('../main/ets/components/UsageLimitsAccountPage.ets', import.meta.url), 'utf8');
  assert.match(section, /usageLimitsBalanceExpiry|usageLimitsBalanceSummary/);
  assert.match(section, /usageLimitsBalanceLabel/);
  assert.match(account, /usageLimitsBalanceExpiry/);
  assert.match(account, /usageLimitsBalanceLabel/);
});

test('mobile balance label tables match desktop BALANCE_LABELS and usage locales', () => {
  const repoRoot = new URL('../../../../../', import.meta.url);
  const formatTs = readFileSync(new URL('src/renderer/src/lib/format.ts', repoRoot), 'utf8');
  const enUsage = JSON.parse(readFileSync(new URL('src/shared/locales/en/usage.json', repoRoot), 'utf8'));
  const zhUsage = JSON.parse(readFileSync(new URL('src/shared/locales/zh-CN/usage.json', repoRoot), 'utf8'));

  const blockMatch = formatTs.match(/const BALANCE_LABELS = \{([\s\S]*?)\} as const/);
  assert.ok(blockMatch, 'BALANCE_LABELS should exist in src/renderer/src/lib/format.ts');
  const entries = [...blockMatch[1].matchAll(/(?:'([^']+)'|([A-Za-z]+))\s*:\s*'usage:limits\.([^']+)'/g)];
  assert.equal(entries.length, 11, 'expected 11 desktop BALANCE_LABELS entries');

  const iosTypes = readFileSync(new URL('apps/ios/Packages/YuyuKit/Sources/YuyuKit/UsageTypes.swift', repoRoot), 'utf8');
  const androidTypes = readFileSync(new URL('apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/model/UsageTypes.kt', repoRoot), 'utf8');

  for (const [, quoted, bare, key] of entries) {
    const label = quoted ?? bare;
    const expectedEn = enUsage.limits[key];
    const expectedZh = zhUsage.limits[key];
    assert.equal(typeof expectedEn, 'string', `desktop en usage.json missing limits.${key}`);
    assert.equal(typeof expectedZh, 'string', `desktop zh-CN usage.json missing limits.${key}`);
    assert.equal(usageLimitsBalanceLabel(label, 'en'), expectedEn);
    assert.equal(usageLimitsBalanceLabel(label, 'zh-CN'), expectedZh);
    assert.ok(iosTypes.includes(`"${label}": "${expectedZh}"`), `iOS missing zh ${label} -> ${expectedZh}`);
    assert.ok(androidTypes.includes(`"${label}" to "${expectedZh}"`), `Android missing zh ${label} -> ${expectedZh}`);
    if (expectedEn !== label) {
      assert.ok(iosTypes.includes(`"${label}": "${expectedEn}"`), `iOS missing en ${label} -> ${expectedEn}`);
      assert.ok(androidTypes.includes(`"${label}" to "${expectedEn}"`), `Android missing en ${label} -> ${expectedEn}`);
    }
  }
});
