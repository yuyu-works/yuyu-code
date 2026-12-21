import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sourceMatches } from '../../../../../tools/yuyu/check-leaks.mjs';
import { yuyuShownName } from '../../../yuyu_kit/src/main/ets/yuyu/YuyuBrand.ts';
import * as scene from '../main/ets/components/LaunchSplashScene.ts';

const emptyKeys = { swift: new Set(), kotlin: new Set() };

function leakErrors(file, text) {
  const errors = [];
  sourceMatches(file, text, emptyKeys, errors);
  return errors;
}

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

test('check-leaks catches split old wordmarks across arrays, native UI and JSX without false positives', async t => {
  const cases = [
    [
      'ArkTS single-letter styled nodes',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "Text('K')\n  .fontSize(36)\nText('e')\n  .fontSize(36)\nText('t')\nText('t')\nText('u')\n",
    ],
    [
      'ArkTS multiline modifier object',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "Text('K')\n  .translate({\n    x: 0,\n    y: 4,\n  })\nText('e')\nText('t')\nText('t')\nText('u')\n",
    ],
    [
      'ArkTS multi-letter groups',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "Text('Ke')\n  .fontSize(36)\nText('ttu')\n  .fontSize(36)\n",
    ],
    [
      'ArkTS all caps split',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "Text('K')\nText('E')\nText('T')\nText('T')\nText('U')\n",
    ],
    [
      'array literal of letters',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "const letters = ['K', 'e', 't', 't', 'u']\n",
    ],
    [
      'Kotlin listOf split',
      'apps/android/app/src/main/java/com/yuyu/Launch.kt',
      'val letters = listOf("K", "e", "t", "t", "u")\n',
    ],
    [
      'Compose Text with modifier argument',
      'apps/android/app/src/main/java/com/yuyu/Launch.kt',
      'Text("K", modifier = Modifier.alpha(a))\nText("e", modifier = Modifier.alpha(b))\nText("t", modifier = Modifier.alpha(c))\nText("t", modifier = Modifier.alpha(d))\nText("u", modifier = Modifier.alpha(e))\n',
    ],
    [
      'Compose named text parameter across lines',
      'apps/android/app/src/main/java/com/yuyu/Launch.kt',
      'Text(\n  text = "K",\n  fontSize = 36.sp,\n)\nText(\n  text = "e",\n  fontSize = 36.sp,\n)\nText(text = "t")\nText(text = "t")\nText(text = "u")\n',
    ],
    [
      'SwiftUI verbatim text and one-line concatenation',
      'apps/ios/YuyuCode/Views/Launch.swift',
      'Text(verbatim: "K") + Text(verbatim: "e") + Text(verbatim: "t") + Text(verbatim: "t") + Text(verbatim: "u")\n',
    ],
    [
      'JSX span split in renderer',
      'src/renderer/src/features/shell/launch-cover.tsx',
      'export const Word = () => <div><span>K</span><span>e</span><span>t</span><span>t</span><span>u</span></div>\n',
    ],
    [
      'JSX motion.span multi-letter split with expression children',
      'src/renderer/src/features/shell/launch-cover.tsx',
      "export const Word = () => (\n  <div>\n    <motion.span className=\"g\" style={{ opacity: 1 }}>{'Ke'}</motion.span>\n    <motion.span className=\"g\" style={{ opacity: 1 }}>{'ttu'}</motion.span>\n  </div>\n)\n",
    ],
  ];

  for (const [label, file, text] of cases) {
    await t.test(label, () => {
      const errors = leakErrors(file, text);
      assert.ok(errors.length > 0, `expected ${label} to be flagged`);
    });
  }

  const benign = [
    [
      'separate containers in ArkTS',
      'apps/harmonyos/entry/src/main/ets/components/RowSample.ets',
      "Row() { Text('K') }\nRow() { Text('e') }\nRow() { Text('t') }\nRow() { Text('t') }\nRow() { Text('u') }\n",
    ],
    [
      'normal word across spans',
      'src/renderer/src/features/shell/sample.tsx',
      'export const Word = () => <div><span>Mar</span><span>ket</span><span>tu</span><span>be</span></div>\n',
    ],
    [
      'comment mentioning split letters',
      'apps/harmonyos/entry/src/main/ets/components/LaunchSplash.ets',
      "// Text('K') Text('e') Text('t') Text('t') Text('u')\n/* ['K', 'e', 't', 't', 'u'] */\n",
    ],
    [
      'JSX apostrophe before normal spans',
      'src/renderer/src/features/shell/sample.tsx',
      "export const Note = () => <p>Don't panic<span>Y</span><span>u</span></p>\n",
    ],
  ];

  for (const [label, file, text] of benign) {
    await t.test(`allows ${label}`, () => {
      const errors = leakErrors(file, text);
      assert.deepEqual(errors, [], `expected ${label} to pass`);
    });
  }
});
