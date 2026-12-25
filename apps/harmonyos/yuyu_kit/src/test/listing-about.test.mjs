// A listing's long description is shown in the reader's language, and English standing in for it is marked.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';

const english = 'Push notifications to your phone through ntfy.';
const shown = (given, language) => {
  const detail = kit.parseCommunityListingDetail({
    state: 'listed',
    listing: { id: '1', name: 'ntfy', kind: 'agent-plugin', description: 'Notify', about: english, ...given },
  });
  return kit.resolveMarketplaceAbout(detail.about, detail.aboutLocales, language);
};

test("a translated about is shown in the reader's language", () => {
  const locales = { 'zh-CN': { about: '通过 ntfy 推送。' }, zh: { about: '通用' }, en: { about: 'English' } };
  assert.deepEqual(shown({ locales }, 'zh-CN'), { text: '通过 ntfy 推送。', englishFallback: false });
  assert.deepEqual(shown({ locales }, 'zh_cn'), { text: '通过 ntfy 推送。', englishFallback: false });
  assert.deepEqual(shown({ locales }, 'zh-TW'), { text: '通用', englishFallback: false });
  assert.deepEqual(shown({ locales }, 'en'), { text: 'English', englishFallback: false });

  // A blank translation is none, and English under `locales` comes before the author's own text.
  const blank = { 'zh-CN': { about: '  ' }, en: { about: 'English' } };
  assert.deepEqual(shown({ locales: blank }, 'zh-CN'), { text: 'English', englishFallback: true });
});

test('a listing with only its short line translated marks its about as English', () => {
  const locales = { 'zh-CN': { description: '把提醒推送到手机' } };
  assert.deepEqual(shown({ locales }, 'zh-CN'), { text: english, englishFallback: true });
  assert.deepEqual(shown({ locales }, 'en'), { text: english, englishFallback: false });
});

test("an author's own Chinese is not marked English", () => {
  const chinese = '把 Kettu 的提醒推送到手机，支持 GitHub 和 Slack。';
  assert.deepEqual(shown({ about: chinese }, 'zh-CN'), { text: chinese, englishFallback: false });
  const hinted = 'Connects issues to your agents. Supports Chinese (中文) labels.';
  assert.equal(shown({ about: hinted }, 'zh-CN').englishFallback, true);
});

test('an untranslated about is marked English only outside English', () => {
  assert.deepEqual(shown({}, 'zh-CN'), { text: english, englishFallback: true });
  assert.deepEqual(shown({}, 'en-US'), { text: english, englishFallback: false });
  assert.equal(shown({ about: undefined }, 'zh-CN'), null);
});

test('a translated about alone leaves the names and lines the lists show as they were', () => {
  const locales = { 'zh-CN': { about: '长介绍' }, zh: { name: '通知' } };
  assert.equal(kit.resolveMarketplaceLocalizedText('ntfy', '', kit.parseMarketplaceLocales({ locales }), 'zh-CN').title, '通知');
});

test('a Chinese listing with only an English locale keeps its Chinese name and description in Chinese', () => {
  const locales = kit.parseMarketplaceLocales({
    locales: {
      en: {
        name: 'Release Notes',
        description: 'Summarize commits into release notes.',
      },
    },
  });
  assert.deepEqual(
    kit.resolveMarketplaceLocalizedText('发布说明', '按提交整理发版说明。', locales, 'zh-CN'),
    { title: '发布说明', description: '按提交整理发版说明。' },
  );
  assert.deepEqual(
    kit.resolveMarketplaceLocalizedText('发布说明', '按提交整理发版说明。', locales, 'en'),
    { title: 'Release Notes', description: 'Summarize commits into release notes.' },
  );
  assert.deepEqual(
    kit.resolveMarketplaceLocalizedText('发布说明', '按提交整理发版说明。', locales, 'en-US'),
    { title: 'Release Notes', description: 'Summarize commits into release notes.' },
  );
});
