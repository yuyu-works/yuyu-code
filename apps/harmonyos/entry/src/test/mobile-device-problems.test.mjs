import test from 'node:test';
import assert from 'node:assert/strict';
import { KNOWN_MOBILE_DEVICE_PROBLEMS } from '../../../yuyu_kit/src/main/ets/index.ts';

const { deviceProblemLines } = await import('../main/ets/state/MobileDeviceProblems.ts');

test('every device problem a computer can send is told in words', () => {
  for (const language of ['en', 'zh-CN']) {
    const [unknown] = deviceProblemLines(['brand-new-problem'], language);
    const codes = [...KNOWN_MOBILE_DEVICE_PROBLEMS];
    const lines = deviceProblemLines(codes, language);
    assert.equal(lines.length, codes.length);
    for (const line of lines) assert.notEqual(line, unknown);
    for (const code of codes.concat('brand-new-problem')) {
      assert.ok(!deviceProblemLines([code], language)[0].includes(code) || code === 'offline', code);
    }
  }
  assert.match(deviceProblemLines(['android-sdk-missing'], 'en')[0], /^Install the Android SDK/);
});

test('problems this app does not know share one line', () => {
  assert.equal(deviceProblemLines(['new-one', 'new-two'], 'en').length, 1);
  assert.equal(deviceProblemLines(['new-one', 'offline'], 'en').length, 2);
  assert.deepEqual(deviceProblemLines([], 'en'), []);
});
