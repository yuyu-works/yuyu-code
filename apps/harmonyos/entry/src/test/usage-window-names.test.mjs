import assert from 'node:assert/strict';
import test from 'node:test';
import { usageLimitsLength } from '../main/ets/state/UsageLimitsModel.ts';
import { usageLimitsWindowName, usageLimitsWindowTitle } from '../main/ets/state/UsageLimitsFormat.ts';
import { rateLimitWindowNameText } from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';

function limit(window, label) {
  return { window, label, usedPercent: 40, resetsAt: null, state: 'ok', observedAt: 1 };
}

test('usageLimitsLength recognizes daily as one day without changing provider-prefixed pool detection', () => {
  assert.equal(usageLimitsLength('daily'), 86400000);
  assert.equal(usageLimitsLength('1_day'), 86400000);
  assert.equal(usageLimitsLength('24_hour'), 86400000);
  assert.equal(usageLimitsLength('3_hour'), 10800000);
  assert.equal(usageLimitsLength('30_minute'), 1800000);
  assert.equal(usageLimitsLength('3_day'), 259200000);
  assert.equal(usageLimitsLength('credits'), null);
});

test('usageLimitsWindowName and usageLimitsWindowTitle localize duration-based windows in English and Chinese', () => {
  const cases = [
    ['24_hour', '24-hour', '24-hour', '24 小时'],
    ['3_hour', '3-hour', '3-hour', '3 小时'],
    ['1_hour', '1-hour', '1-hour', '1 小时'],
    ['30_minute', '30-minute', '30-minute', '30 分钟'],
    ['1_minute', '1-minute', '1-minute', '1 分钟'],
    ['3_day', '3-day', '3-day', '3 天'],
    ['daily', 'Daily', 'Daily', '每日'],
    ['1_day', 'Daily', 'Daily', '每日'],
    ['openrouter:24_hour', 'OpenRouter · 24-hour', 'OpenRouter · 24-hour', 'OpenRouter · 24 小时'],
    ['openrouter:daily', 'OpenRouter · Daily', 'OpenRouter · Daily', 'OpenRouter · 每日'],
    ['openrouter:24_hour', '24-hour', '24-hour', '24 小时'],
    ['credits', 'Credits', 'Credits', 'Credits'],
    ['openrouter:credits', 'OpenRouter · Credits', 'OpenRouter · Credits', 'OpenRouter · Credits'],
    ['0_hour', 'Custom', 'Custom', 'Custom'],
  ];

  for (const [window, label, expectedEn, expectedZh] of cases) {
    const item = limit(window, label);
    assert.equal(usageLimitsWindowName(item, 'en'), expectedEn, `windowName en ${window}`);
    assert.equal(usageLimitsWindowName(item, 'zh-CN'), expectedZh, `windowName zh ${window}`);
    assert.deepEqual(usageLimitsWindowTitle(item, 'en'), { name: expectedEn, model: null }, `windowTitle en ${window}`);
    assert.deepEqual(usageLimitsWindowTitle(item, 'zh-CN'), { name: expectedZh, model: null }, `windowTitle zh ${window}`);
  }
});

test('usageLimitsWindowName and usageLimitsWindowTitle preserve existing named and scoped windows', () => {
  assert.equal(usageLimitsWindowName(limit('five_hour', '5-hour'), 'en'), '5 hours');
  assert.equal(usageLimitsWindowName(limit('five_hour', '5-hour'), 'zh-CN'), '5 小时');
  assert.deepEqual(usageLimitsWindowTitle(limit('five_hour', '5-hour'), 'en'), { name: '5-hour', model: null });
  assert.deepEqual(usageLimitsWindowTitle(limit('five_hour', '5-hour'), 'zh-CN'), { name: '5 小时', model: null });

  assert.equal(usageLimitsWindowName(limit('seven_day', 'Weekly'), 'en'), 'Weekly');
  assert.equal(usageLimitsWindowName(limit('seven_day', 'Weekly'), 'zh-CN'), '每周');
  assert.deepEqual(usageLimitsWindowTitle(limit('seven_day', 'Weekly'), 'en'), { name: '7-day', model: null });
  assert.deepEqual(usageLimitsWindowTitle(limit('seven_day', 'Weekly'), 'zh-CN'), { name: '7 天', model: null });

  assert.equal(usageLimitsWindowName(limit('monthly', 'Monthly'), 'en'), 'Monthly');
  assert.equal(usageLimitsWindowName(limit('monthly', 'Monthly'), 'zh-CN'), '每月');
  assert.deepEqual(usageLimitsWindowTitle(limit('monthly', 'Monthly'), 'en'), { name: 'Monthly', model: null });
  assert.deepEqual(usageLimitsWindowTitle(limit('monthly', 'Monthly'), 'zh-CN'), { name: '每月', model: null });

  assert.equal(usageLimitsWindowName(limit('annual', 'Annual'), 'en'), 'Annual');
  assert.equal(usageLimitsWindowName(limit('annual', 'Annual'), 'zh-CN'), '每年');
  assert.deepEqual(usageLimitsWindowTitle(limit('annual', 'Annual'), 'en'), { name: 'Annual', model: null });
  assert.deepEqual(usageLimitsWindowTitle(limit('annual', 'Annual'), 'zh-CN'), { name: '每年', model: null });

  const opus = limit('seven_day_opus', 'Weekly · Opus');
  assert.equal(usageLimitsWindowName(opus, 'en'), '7d · Opus');
  assert.equal(usageLimitsWindowName(opus, 'zh-CN'), '7天 · Opus');
  assert.deepEqual(usageLimitsWindowTitle(opus, 'en'), { name: '7-day', model: 'Opus' });
  assert.deepEqual(usageLimitsWindowTitle(opus, 'zh-CN'), { name: '7 天', model: 'Opus' });

  const gemini = limit('five_hour_gemini_models', '5-hour · Gemini Models');
  assert.equal(usageLimitsWindowName(gemini, 'en'), '5h · Gemini');
  assert.equal(usageLimitsWindowName(gemini, 'zh-CN'), '5小时 · Gemini');
  assert.deepEqual(usageLimitsWindowTitle(gemini, 'en'), { name: '5-hour', model: 'Gemini' });
  assert.deepEqual(usageLimitsWindowTitle(gemini, 'zh-CN'), { name: '5 小时', model: 'Gemini' });
});

test('rateLimitWindowNameText localizes duration-based windows while keeping existing names unchanged', () => {
  assert.equal(rateLimitWindowNameText('en', 'five_hour', '5-hour'), '5-hour');
  assert.equal(rateLimitWindowNameText('zh-CN', 'five_hour', '5-hour'), '5 小时');
  assert.equal(rateLimitWindowNameText('en', 'seven_day', 'Weekly'), 'Weekly');
  assert.equal(rateLimitWindowNameText('zh-CN', 'seven_day', 'Weekly'), '每周');
  assert.equal(rateLimitWindowNameText('en', 'monthly', 'Monthly'), 'Monthly');
  assert.equal(rateLimitWindowNameText('zh-CN', 'monthly', 'Monthly'), '每月');
  assert.equal(rateLimitWindowNameText('en', 'quota', 'Usage'), 'Usage');
  assert.equal(rateLimitWindowNameText('zh-CN', 'quota', 'Usage'), '用量');

  assert.equal(rateLimitWindowNameText('en', '24_hour', '24-hour'), '24-hour');
  assert.equal(rateLimitWindowNameText('zh-CN', '24_hour', '24-hour'), '24 小时');
  assert.equal(rateLimitWindowNameText('en', '3_hour', '3-hour'), '3-hour');
  assert.equal(rateLimitWindowNameText('zh-CN', '3_hour', '3-hour'), '3 小时');
  assert.equal(rateLimitWindowNameText('en', '1_hour', '1-hour'), '1-hour');
  assert.equal(rateLimitWindowNameText('zh-CN', '1_hour', '1-hour'), '1 小时');
  assert.equal(rateLimitWindowNameText('en', '30_minute', '30-minute'), '30-minute');
  assert.equal(rateLimitWindowNameText('zh-CN', '30_minute', '30-minute'), '30 分钟');
  assert.equal(rateLimitWindowNameText('en', '3_day', '3-day'), '3-day');
  assert.equal(rateLimitWindowNameText('zh-CN', '3_day', '3-day'), '3 天');
  assert.equal(rateLimitWindowNameText('en', 'daily', 'Daily'), 'Daily');
  assert.equal(rateLimitWindowNameText('zh-CN', 'daily', 'Daily'), '每日');
  assert.equal(rateLimitWindowNameText('en', '1_day', 'Daily'), 'Daily');
  assert.equal(rateLimitWindowNameText('zh-CN', '1_day', 'Daily'), '每日');
  assert.equal(rateLimitWindowNameText('en', 'openrouter:24_hour', 'OpenRouter · 24-hour'), 'OpenRouter · 24-hour');
  assert.equal(rateLimitWindowNameText('zh-CN', 'openrouter:24_hour', 'OpenRouter · 24-hour'), 'OpenRouter · 24 小时');
  assert.equal(rateLimitWindowNameText('en', 'credits', 'Credits'), 'Credits');
  assert.equal(rateLimitWindowNameText('zh-CN', 'credits', 'Credits'), 'Credits');
});
