// What the computer sends to tell apart states and answers is shown in the app's own words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseBotWorkRequestEntry } from '../main/ets/state/BotProtocol.ts';

function load(file, name) {
  const source = stripTypeScriptTypes(readFileSync(new URL(`../main/ets/${file}`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  return new Function(...Object.keys(kit), `${source}\nreturn ${name};`)(...Object.values(kit));
}
const permissionOptionLabel = load('theme/RequestStrings.ets', 'permissionOptionLabel');
const needsYouWords = load('theme/ProjectStrings.ets', 'needsYouWords');

const option = (kind, label = 'raw') => ({ optionId: kind, label, kind, tone: 'secondary' });
const KINDS = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];

test('the four answers have four names of the app in both languages', () => {
  const names = (lang) => KINDS.map((kind) => permissionOptionLabel(option(kind), lang));
  assert.deepEqual(names('en'), ['Allow once', 'Always allow', 'Deny', 'Always deny']);
  assert.deepEqual(names('zh-CN'), ['仅允许一次', '始终允许', '拒绝', '始终拒绝']);
  assert.equal(permissionOptionLabel(option('other', 'Custom'), 'en'), 'Custom');
});

test('a waiting session says what it waits for, never its raw state', () => {
  assert.equal(needsYouWords('awaiting_permission', 'en'), 'Waiting for your answer');
  assert.equal(needsYouWords('awaiting_permission', 'zh-CN'), '等待你的答复');
  assert.equal(needsYouWords('something_new', 'en'), 'Waiting for you');
  assert.equal(needsYouWords('something_new', 'zh-CN'), '等待你处理');
  const states = ['starting', 'auth_required', 'ready', 'running', 'awaiting_permission', 'failed', 'closed',
    'plan_approval', 'awaiting_question'];
  for (const state of states) {
    for (const lang of ['en', 'zh-CN']) {
      const words = needsYouWords(state, lang);
      assert.ok(words.length > 0 && !words.includes(state), `${state} in ${lang}: ${words}`);
    }
  }
  for (const file of ['components/HomeTreeRows', 'pages/HomeSessionsTab']) {
    const source = readFileSync(new URL(`../main/ets/${file}.ets`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /Text\([^()]*(\(\))?\.?[^()]*needsYouReason!?\)/, file);
  }
});

test("a work session's question and plan keep their own answers, a permission does not", () => {
  const own = (extra) => parseBotWorkRequestEntry({
    id: 'e1', workSessionId: 'w1', toolTitle: 'Ask', toolKind: 'other',
    permission: { requestId: 'p1', options: [{ id: 'a', name: 'Blue', kind: 'allow_once' }], ...extra },
  }).permission.ownAnswers;
  assert.equal(own({}), undefined);
  assert.equal(own({ questions: [{ id: 'q1' }] }), true);
  assert.equal(own({ plan: { markdown: '# Plan', previous: null } }), true);
  assert.equal(own({ elicitation: { kind: 'url' } }), true);
});
