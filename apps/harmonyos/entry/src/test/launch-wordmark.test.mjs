import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { yuyuShownName } from '../../../yuyu_kit/src/main/ets/yuyu/YuyuBrand.ts';
import * as scene from '../main/ets/components/LaunchSplashScene.ts';

test('the five launch animation steps show the full localized app name', () => {
  const splash = readFileSync(new URL('../main/ets/components/LaunchSplash.ets', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../main/ets/pages/Index.ets', import.meta.url), 'utf8');
  assert.match(index, /LaunchSplash\(\{\s*wordmark: yuyuShownName\(this\.strings\(\)\.language === 'zh-CN'\)/);
  const steps = Array.from(splash.matchAll(/Text\(splashWordmarkPart\(this\.wordmark, (\d)\)\)/g), m => Number(m[1]));
  assert.deepEqual(steps, [0, 1, 2, 3, 4]);
  assert.match(splash, /\.accessibilityText\(this\.wordmark\)/);
  for (const locale of ['base', 'zh_CN']) {
    const resource = new URL(`../../../AppScope/resources/${locale}/element/string.json`, import.meta.url);
    const appName = JSON.parse(readFileSync(resource, 'utf8')).string.find(item => item.name === 'app_name').value;
    const wordmark = yuyuShownName(locale === 'zh_CN');
    assert.equal(steps.map(i => scene.splashWordmarkPart(wordmark, i)).join(''), appName);
  }
});
