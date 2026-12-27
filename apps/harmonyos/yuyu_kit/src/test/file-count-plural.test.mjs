import test from 'node:test';
import assert from 'node:assert/strict';
import { load, open, textOn } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import * as yuyuCopy from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';

const baseParts = {
  ...kit,
  ...yuyuCopy,
  scaledFont: (size) => size,
  MONO_FONT_FAMILY: 'mono',
  DARK_PALETTE: {},
  askLinkConfirmation: () => {},
  ...load('theme/GitFilesStrings.ets'),
  ...load('theme/MarketplaceStrings.ets'),
};

const { ChangesPage } = load('components/ChangesPage.ets', baseParts);
const { CommitSheet } = load('components/GitSheets.ets', baseParts);
const { MarketplacePublishSheet } = load('components/MarketplacePublishSheet.ets', baseParts);

const repoStatus = {
  projectPath: '/repo',
  repo: { root: '/repo', name: 'repo' },
  head: { branch: 'dev', oid: 'abc1234', detached: false, unborn: false },
  upstream: { name: 'origin/dev', ahead: 0, behind: 0 },
  base: null,
  changes: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0, insertions: 3, deletions: 1 },
  operation: null,
  commits: [],
  remote: null,
  defaultBranch: 'dev',
  push: null,
  lastFetchedAt: null,
  updatedAt: 0,
  stale: false,
};

const sampleFiles = (n) =>
  Array.from({ length: n }, (_, i) => ({
    path: `src/file-${i + 1}.ts`,
    status: 'modified',
    insertions: 1,
    deletions: 0,
  }));

test('ChangesPage uses singular "1 file" and plural "N files" in English, keeping Chinese unchanged', () => {
  const render = (count, language) => {
    const page = open(ChangesPage, {
      store: {
        gitFullStatus: async () => null,
        gitTools: async () => null,
        hostOnline: () => true,
        gitCurrentPullRequest: async () => null,
        gitChangesDetailed: async () => [],
        gitPullRequestStatus: async () => null,
        gitDiffFiles: async () => [],
      },
      hostId: 'mac',
      projectPath: '/repo',
      palette: {},
      language,
    });
    page.loading = false;
    page.status = { ...repoStatus, changes: { count, insertions: count, deletions: 0 } };
    page.files = sampleFiles(count);
    return textOn(page);
  };

  const enOne = render(1, 'en');
  assert.ok(enOne.includes('1 file'), enOne);
  assert.ok(!enOne.includes('1 files'), enOne);

  const enTwo = render(2, 'en');
  assert.ok(enTwo.includes('2 files'), enTwo);

  assert.ok(render(1, 'zh-CN').includes('1 个文件'));
  assert.ok(render(2, 'zh-CN').includes('2 个文件'));
});

test('MarketplacePublishSheet uses singular "1 file" and plural "N files" in English and localized Chinese', () => {
  const render = (fileCount, kind, language) => {
    const page = open(MarketplacePublishSheet, {
      store: {},
      hostId: 'mac',
      hostName: 'Mac',
      palette: {},
      strings: { language },
    });
    page.step = 2;
    page.plan = {
      hasAsk: true,
      name: 'Demo',
      slug: 'demo',
      kind,
      version: '1.0.0',
      fileCount,
      description: '',
      addsGroups: [],
      problems: [],
      convertible: null,
      notes: '',
      visibility: 'public',
      suggestedHandle: null,
    };
    return textOn(page);
  };

  const enOne = render(1, 'skill', 'en');
  assert.ok(enOne.includes('Skill · v1.0.0 · 1 file'), enOne);
  assert.ok(!enOne.includes('1 files'), enOne);

  const enThree = render(3, 'skill', 'en');
  assert.ok(enThree.includes('Skill · v1.0.0 · 3 files'), enThree);

  const zhOne = render(1, 'plugin', 'zh-CN');
  assert.ok(zhOne.includes('插件 · v1.0.0 · 1 个文件'), zhOne);
  assert.ok(!zhOne.includes('files'), zhOne);

  const zhThree = render(3, 'plugin', 'zh-CN');
  assert.ok(zhThree.includes('插件 · v1.0.0 · 3 个文件'), zhThree);
});

test('CommitSheet uses singular "file" when only one file is listed in English', () => {
  const render = (count, language) => {
    const files = sampleFiles(count);
    const page = open(CommitSheet, {
      store: {},
      hostId: 'mac',
      projectPath: '/repo',
      status: repoStatus,
      files,
      initialSelectedPaths: [files[0].path],
      palette: {},
      language,
    });
    return textOn(page);
  };

  const enOne = render(1, 'en');
  assert.ok(enOne.includes('1 of 1 file'), enOne);
  assert.ok(!enOne.includes('1 of 1 files'), enOne);

  const enTwo = render(2, 'en');
  assert.ok(enTwo.includes('1 of 2 files'), enTwo);

  assert.ok(render(1, 'zh-CN').includes('已选 1 / 1 个文件'));
});
