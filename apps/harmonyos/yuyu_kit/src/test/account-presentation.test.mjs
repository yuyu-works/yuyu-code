import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_ORIGIN,
  AccountService,
  accountDisplayName,
  accountHasDistinctName,
  accountInitialLetter,
  accountLimitTone,
  accountManageUrl,
  computeAccountLimits,
  formatClientKettuLine,
  formatClientLastSeen,
  formatDevicePlatformName,
  formatStorageInPlanUnit,
  isTabletClient,
  parseListedClient,
  resolveAccountAvatarUrl,
} from '../main/ets/index.ts';

test('resolveAccountAvatarUrl resolves relative paths and rejects unsafe schemes', () => {
  assert.equal(resolveAccountAvatarUrl('/api/v1/avatars/a.webp'), `${ACCOUNT_ORIGIN}/api/v1/avatars/a.webp`);
  assert.equal(resolveAccountAvatarUrl('https://cdn.example.com/u.png'), 'https://cdn.example.com/u.png');
  assert.equal(resolveAccountAvatarUrl('  '), null);
  assert.equal(resolveAccountAvatarUrl('javascript:alert(1)'), null);
  assert.equal(resolveAccountAvatarUrl(null), null);
});

test('AccountService.me preserves resolved avatarUrl and normalizes empty name', async () => {
  const service = new AccountService({
    async request() {
      return {
        status: 200,
        body: JSON.stringify({
          account: { id: 'u1', email: 'zzzfraternity@gmail.com', name: 'z z z', avatarUrl: '/api/v1/avatars/z.webp' },
          subscription: { status: 'active' },
          plan: { id: 'free', name: 'Free', maxDevices: 10, storageBytes: 1024 * 1024 * 1024 },
          usage: { devices: 8, storageBytes: 107374182 },
        }),
      };
    },
  });
  const reading = await service.me('tok', 'zh-CN');
  assert.equal(reading.account.avatarUrl, `${ACCOUNT_ORIGIN}/api/v1/avatars/z.webp`);
  assert.equal(accountDisplayName(reading.account), 'z z z');
  assert.equal(accountHasDistinctName(reading.account), true);
  assert.equal(accountInitialLetter(accountDisplayName(reading.account)), 'Z');

  const unlimitedService = new AccountService({
    async request() {
      return {
        status: 200,
        body: JSON.stringify({
          account: { id: 'u3', email: 'inf@example.com', name: 'Inf', avatarUrl: null },
          subscription: { status: 'none' },
          plan: { id: 'free', name: 'Free', maxDevices: null, storageBytes: 1024 * 1024 * 1024 },
          usage: { devices: 12, storageBytes: 0 },
        }),
      };
    },
  });
  const unlimitedReading = await unlimitedService.me('tok', 'zh-CN');
  assert.equal(unlimitedReading.plan?.maxDevices, null);

  const emptyNameService = new AccountService({
    async request() {
      return {
        status: 200,
        body: JSON.stringify({
          account: { id: 'u2', email: 'ada@example.com', name: '', avatarUrl: null },
          subscription: { status: 'none' },
        }),
      };
    },
  });
  const fallback = await emptyNameService.me('tok', 'en');
  assert.equal(fallback.account.name, null);
  assert.equal(fallback.account.avatarUrl, null);
  assert.equal(accountDisplayName(fallback.account), 'ada@example.com');
  assert.equal(accountHasDistinctName(fallback.account), false);
});

test('computeAccountLimits formats Devices and Cloud storage matching iOS screenshots', () => {
  const plan = { id: 'free', name: 'Free', maxDevices: 10, storageBytes: 1024 * 1024 * 1024 };
  const usage = { devices: 8, storageBytes: Math.round(0.1 * 1024 * 1024 * 1024) };

  const zh = computeAccountLimits(plan, usage, true);
  assert.ok(zh !== null);
  assert.equal(zh.devicesCount, '8 / 10');
  assert.equal(zh.devicesFraction, 0.8);
  assert.equal(zh.devicesTone, 'ok');
  assert.equal(zh.storageText, '0.1 / 1 GB');
  assert.equal(zh.storageTone, 'ok');

  const en = computeAccountLimits(plan, usage, false);
  assert.ok(en !== null);
  assert.equal(en.devicesCount, '8 of 10');
  assert.equal(en.storageText, '0.1 of 1 GB');

  assert.equal(formatStorageInPlanUnit(256 * 1024 * 1024, 512 * 1024 * 1024, true), '256 / 512 MB');
  assert.equal(formatStorageInPlanUnit(1.5 * 1024 ** 4, 2 * 1024 ** 4, false), '1.5 of 2 TB');
  assert.equal(accountLimitTone(0.89), 'ok');
  assert.equal(accountLimitTone(0.9), 'warn');
  assert.equal(accountLimitTone(1.0), 'bad');
  assert.equal(computeAccountLimits(null, usage, true), null);

  const unlimitedPlan = { id: 'free', name: 'Free', maxDevices: null, storageBytes: 1024 * 1024 * 1024 };
  const zhUnlimited = computeAccountLimits(unlimitedPlan, usage, true);
  assert.ok(zhUnlimited !== null);
  assert.equal(zhUnlimited.devicesCount, '8 / ∞');
  assert.equal(zhUnlimited.devicesTone, 'ok');
  const enUnlimited = computeAccountLimits(unlimitedPlan, usage, false);
  assert.ok(enUnlimited !== null);
  assert.equal(enUnlimited.devicesCount, '8 of ∞');
});

test('parseListedClient accepts android kind and formats Yuyu Code lines & platform names', () => {
  const android = parseListedClient({
    id: 'c1', kind: 'android', name: 'NCO-AL00', os: 'android 15', version: '0.0.15', lastUsedAt: null, current: false,
  });
  assert.ok(android !== null);
  assert.equal(android.kind, 'android');
  assert.equal(formatClientKettuLine(android, true), '鱼鱼 Code 0.0.15 · Android 15');

  const desktop = parseListedClient({
    id: 'c2', kind: 'desktop', name: 'DESKTOP-CAT6HGQ', os: 'Windows 11 (26200)', version: '0.1.58', lastUsedAt: null, current: false,
  });
  assert.equal(formatClientKettuLine(desktop, true), '鱼鱼 Code 0.1.58 · Windows 11 (26200)');

  const web = parseListedClient({
    id: 'c3', kind: 'web', name: 'Chrome · Windows', os: 'Windows', version: null, lastUsedAt: null, current: false,
  });
  assert.equal(formatClientKettuLine(web, true), '网页版 鱼鱼 Code · Windows');
  assert.equal(formatClientKettuLine(web, false), 'Yuyu Code on the web · Windows');

  const daemon = parseListedClient({
    id: 'c4', kind: 'daemon', name: 'vm-uaqsqdspxihk9guv', os: 'Ubuntu 26.04 LTS', version: '0.1.48', lastUsedAt: null, current: false,
  });
  assert.equal(formatClientKettuLine(daemon, true), '鱼鱼 Code daemon 0.1.48 · Ubuntu 26.04 LTS');

  const ipad = parseListedClient({
    id: 'c5', kind: 'ios', name: 'My iPad', os: 'ipados 26.1', version: '0.0.10', lastUsedAt: null, current: false,
  });
  assert.equal(isTabletClient(ipad), true);
  assert.equal(formatDevicePlatformName('iPhone OS 27.3'), 'iOS 27.3');
  assert.equal(formatDevicePlatformName('darwin 25.0'), 'macOS 25.0');
  assert.equal(formatDevicePlatformName('harmonyos OpenHarmony-7.0.0'), 'HarmonyOS OpenHarmony-7.0.0');
});

test('formatClientLastSeen formats Now, same-day HH:mm, Yesterday, and month/day', () => {
  const now = new Date(2026, 11, 8, 13, 42, 0).getTime(); // 2026-12-08 13:42
  assert.equal(formatClientLastSeen(now - 60 * 1000, now, true), '刚刚');
  assert.equal(formatClientLastSeen(now - 60 * 1000, now, false), 'Now');

  const earlierToday = new Date(2026, 11, 8, 11, 18, 0).getTime();
  assert.equal(formatClientLastSeen(earlierToday, now, true), '11:18');
  assert.equal(formatClientLastSeen(earlierToday, now, false), '11:18');

  const yesterday = new Date(2026, 11, 7, 20, 0, 0).getTime();
  assert.equal(formatClientLastSeen(yesterday, now, true), '昨天');
  assert.equal(formatClientLastSeen(yesterday, now, false), 'Yesterday');

  const dec6 = new Date(2026, 11, 6, 9, 0, 0).getTime();
  assert.equal(formatClientLastSeen(dec6, now, true), '12月6日');
  assert.equal(formatClientLastSeen(dec6, now, false), 'Dec 6');

  const nov30 = new Date(2026, 10, 30, 9, 0, 0).getTime();
  assert.equal(formatClientLastSeen(nov30, now, true), '11月30日');
  assert.equal(formatClientLastSeen(nov30, now, false), 'Nov 30');

  assert.equal(accountManageUrl(true), `${ACCOUNT_ORIGIN}/account/`);
  assert.equal(accountManageUrl(false), `${ACCOUNT_ORIGIN}/en/account/`);
});
