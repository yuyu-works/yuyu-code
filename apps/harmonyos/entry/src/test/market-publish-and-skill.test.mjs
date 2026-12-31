import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as yuyuCopy from '../main/ets/yuyu/YuyuUiCopy.ts';

const baseParts = {
  ...kit,
  ...market,
  ...yuyuCopy,
  ...load('theme/MarketplaceStrings.ets'),
  scaledFont: (size) => size,
  MONO_FONT_FAMILY: 'mono',
  DARK_PALETTE: {
    app: '#000',
    desk: '#111',
    card: '#222',
    subtle: '#333',
    control: '#444',
    controlTint: '#555',
    onFill: '#fff',
    disabled: '#666',
    ink: '#eee',
    ink2: '#ccc',
    ink3: '#aaa',
    faint: '#888',
    danger: '#f00',
    dangerTint: '#300',
    success: '#0f0',
    successTint: '#030',
    warning: '#ff0',
    warningTint: '#330',
    ok: '#0a0',
    lineSubtle: '#444',
    lineStrong: '#777',
    switchOn: '#09f',
  },
  BOTTOM_INSET_KEY: 'bottomInset',
};

const { MarketplacePublishSheet } = load('components/MarketplacePublishSheet.ets', baseParts);
const { MarketplaceSkillPage } = load('pages/MarketplaceSkillPage.ets', baseParts);
const { MarketplaceListingManagePage } = load('pages/MarketplaceListingManagePage.ets', baseParts);

function publishPlan(overrides = {}) {
  return {
    hasAsk: true,
    name: 'Demo Plugin',
    slug: 'demo-plugin',
    kind: 'plugin',
    rawKind: 'agent-plugin',
    description: 'Demo',
    listingId: null,
    version: '1.0.0',
    previous: null,
    visibility: 'private',
    notes: '',
    folder: '/tmp/claude-plugin',
    manifest: null,
    fileCount: 2,
    bytes: 512,
    addsGroups: [],
    problems: [],
    convertible: null,
    suggestedHandle: null,
    ...overrides,
  };
}

test('MarketplacePublishSheet.handleConvert checks the converted folder path returned by host', async () => {
  const convertedCalls = [];
  const checkedCalls = [];
  const publishedCalls = [];
  const toasts = [];
  const sheet = open(MarketplacePublishSheet, {
    hostId: 'h1',
    hostName: 'Mac',
    initialPath: '',
    existingHandle: 'alex',
    palette: baseParts.DARK_PALETTE,
    strings: { language: 'en' },
    verifyPublisher: async () => true,
    store: {
      convertFolderToPlugin: async (hostId, folder) => {
        convertedCalls.push([hostId, folder]);
        return {
          path: '/tmp/claude-plugin-kettu',
          name: 'claude-plugin',
          conversion: { from: 'claude-code', copied: [], dropped: [] },
        };
      },
      checkFolderForPublish: async (hostId, folder, draftId) => {
        checkedCalls.push([hostId, folder, draftId]);
        if (folder === '/tmp/claude-plugin') {
          return publishPlan({
            folder,
            hasAsk: false,
            convertible: 'claude-code',
            problems: [{ path: null, message: 'Convert first' }],
          });
        }
        return publishPlan({ folder, hasAsk: true, convertible: null, problems: [] });
      },
      publishFolderToMarket: async (hostId, folder, visibility) => {
        publishedCalls.push([hostId, folder, visibility]);
        return { id: 'abcdefgh23' };
      },
      showToast: (msg) => toasts.push(msg),
    },
  });

  sheet.folderPath = '/tmp/claude-plugin';
  await sheet.runCheckFolder(sheet.folderPath);
  assert.equal(sheet.step, 2);
  assert.equal(sheet.plan.convertible, 'claude-code');

  await sheet.handleConvert();
  assert.deepEqual(convertedCalls, [['h1', '/tmp/claude-plugin']]);
  assert.equal(sheet.folderPath, '/tmp/claude-plugin-kettu');
  assert.deepEqual(checkedCalls, [
    ['h1', '/tmp/claude-plugin', undefined],
    ['h1', '/tmp/claude-plugin-kettu', undefined],
  ]);
  assert.equal(sheet.plan.folder, '/tmp/claude-plugin-kettu');
  assert.deepEqual(sheet.plan.problems, []);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Converted/i);

  await sheet.handlePublish();
  assert.deepEqual(publishedCalls, [['h1', '/tmp/claude-plugin-kettu', 'private']]);
});

test('MarketplacePublishSheet.handleConvert reports error and skips toast when host returns invalid path', async () => {
  for (const lang of ['en', 'zh-CN']) {
    for (const badReply of [
      null,
      undefined,
      {},
      { path: '' },
      { path: '   ' },
      { path: 123 },
      { path: '/tmp/claude-plugin' },
      { path: '/tmp/bad\npath' },
    ]) {
      const checkedCalls = [];
      const toasts = [];
      const sheet = open(MarketplacePublishSheet, {
        hostId: 'h1',
        hostName: 'Mac',
        initialPath: '',
        existingHandle: 'alex',
        palette: baseParts.DARK_PALETTE,
        strings: { language: lang },
        verifyPublisher: async () => true,
        store: {
          convertFolderToPlugin: async () => badReply,
          checkFolderForPublish: async (_h, folder) => {
            checkedCalls.push(folder);
            return publishPlan({ folder });
          },
          showToast: (msg) => toasts.push(msg),
        },
      });
      sheet.folderPath = '/tmp/claude-plugin';
      sheet.step = 2;
      sheet.plan = publishPlan({
        folder: '/tmp/claude-plugin',
        hasAsk: false,
        convertible: 'claude-code',
        problems: [{ path: null, message: 'Convert first' }],
      });

      await sheet.handleConvert();
      assert.equal(sheet.folderPath, '/tmp/claude-plugin');
      assert.deepEqual(checkedCalls, []);
      assert.deepEqual(toasts, []);
      assert.ok(sheet.errorText.length > 0, `expected errorText for ${JSON.stringify(badReply)} (${lang})`);
      assert.doesNotMatch(sheet.errorText, /kettu/i);
    }
  }
});

test('MarketplacePublishSheet.handleConvert keeps new path and drops stale plan if re-check fails', async () => {
  const sheet = open(MarketplacePublishSheet, {
    hostId: 'h1',
    hostName: 'Mac',
    initialPath: '',
    existingHandle: 'alex',
    palette: baseParts.DARK_PALETTE,
    strings: { language: 'en' },
    verifyPublisher: async () => true,
    store: {
      convertFolderToPlugin: async () => ({ path: '/tmp/claude-plugin-kettu' }),
      checkFolderForPublish: async () => { throw new Error('network lost'); },
      showToast: () => {},
    },
  });
  sheet.folderPath = '/tmp/claude-plugin';
  sheet.step = 2;
  sheet.plan = publishPlan({
    folder: '/tmp/claude-plugin',
    hasAsk: false,
    convertible: 'claude-code',
    problems: [{ path: null, message: 'Convert first' }],
  });

  await sheet.handleConvert();
  assert.equal(sheet.folderPath, '/tmp/claude-plugin-kettu');
  assert.equal(sheet.step, 1);
  assert.equal(sheet.plan, null);
  assert.match(sheet.errorText, /network lost/);
});

function openSkillPage(skillOverrides, storeOverrides, lang = 'en') {
  const toasts = [];
  const page = new MarketplaceSkillPage.struct();
  Object.assign(page, {
    hostId: 'h1',
    hostName: 'Mac',
    skillId: skillOverrides.id ?? 'kettu:abcdefgh23',
    palette: baseParts.DARK_PALETTE,
    strings: { language: lang },
    loading: false,
    skill: {
      id: 'kettu:abcdefgh23',
      name: 'Weekly Report',
      description: 'Writes weekly summaries',
      source: 'kettu',
      origin: '@alex/weekly-report',
      version: '1.0.0',
      agents: 'all',
      on: true,
      ...skillOverrides,
    },
    store: {
      hostAgentsByHost: {},
      showToast: (msg, _s, _d, icon) => toasts.push({ msg, icon }),
      checkMarketSkillUpdates: async () => ({}),
      fetchCommunityListing: async () => {
        throw new Error('should not query communityListing');
      },
      ...storeOverrides,
    },
  });
  return { page, toasts };
}

test('MarketplaceSkillPage.handleCheckUpdates reports up to date without calling market.communityListing when host answered no update', async () => {
  const listingCalls = [];
  const { page, toasts } = openSkillPage({}, {
    checkMarketSkillUpdates: async () => ({
      'kettu:abcdefgh23': {
        id: 'kettu:abcdefgh23',
        current: '1.0.0',
        latest: '1.0.0',
        hasUpdate: false,
        error: null,
      },
    }),
    fetchCommunityListing: async (hostId, id) => {
      listingCalls.push([hostId, id]);
      throw new Error('id is not a listing of the Yuyu Code Marketplace');
    },
  });

  await page.handleCheckUpdates();
  assert.deepEqual(listingCalls, []);
  assert.equal(page.availableUpdateVersion, '');
  assert.deepEqual(toasts, [{ msg: 'Already up to date', icon: 'check' }]);
});

test('MarketplaceSkillPage.handleCheckUpdates reports failure when checkSkillUpdates returns an entry error', async () => {
  const listingCalls = [];
  const { page, toasts } = openSkillPage({}, {
    checkMarketSkillUpdates: async () => ({
      'kettu:abcdefgh23': {
        id: 'kettu:abcdefgh23',
        current: '1.0.0',
        latest: null,
        hasUpdate: false,
        error: 'timeout',
      },
    }),
    fetchCommunityListing: async (hostId, id) => {
      listingCalls.push([hostId, id]);
      return null;
    },
  });

  await page.handleCheckUpdates();
  assert.deepEqual(listingCalls, []);
  assert.deepEqual(toasts, [{ msg: 'Could not check for updates', icon: 'alert' }]);
});

test('MarketplaceSkillPage.handleCheckUpdates falls back using listing id stripped from kettu: prefix, never origin', async () => {
  const listingCalls = [];
  const { page, toasts } = openSkillPage({}, {
    checkMarketSkillUpdates: async () => ({}),
    fetchCommunityListing: async (hostId, id) => {
      listingCalls.push([hostId, id]);
      assert.match(id, /^[a-z2-7]{10}$/);
      return { state: 'listed', id, version: '1.2.0' };
    },
  });

  await page.handleCheckUpdates();
  assert.deepEqual(listingCalls, [['h1', 'abcdefgh23']]);
  assert.equal(page.availableUpdateVersion, '1.2.0');
  assert.deepEqual(toasts, [{ msg: 'Update available: v1.2.0', icon: 'sparkles' }]);
});

test('MarketplaceSkillPage.handleCheckUpdates skips communityListing when kettu skill id lacks a valid 10-char listing id', async () => {
  const listingCalls = [];
  const { page, toasts } = openSkillPage({ id: 'kettu:@alex/not-an-id' }, {
    checkMarketSkillUpdates: async () => ({}),
    fetchCommunityListing: async (hostId, id) => {
      listingCalls.push([hostId, id]);
      return null;
    },
  });

  await page.handleCheckUpdates();
  assert.deepEqual(listingCalls, []);
  assert.deepEqual(toasts, [{ msg: 'Already up to date', icon: 'check' }]);
});

function openManagePage(listingOverrides = {}, storeOverrides = {}, lang = 'en') {
  const listing = kit.parseMarketplacePublished({
    listings: [{
      id: 'abcdefgh23',
      kind: 'skill',
      name: 'Report',
      description: 'Original summary',
      about: 'Original about',
      handle: 'alex',
      slug: 'report',
      visibility: 'public',
      ...listingOverrides,
    }],
  }).items[0];
  const updates = [];
  const toasts = [];
  let verifyCalls = 0;
  let changedCalls = 0;
  const page = open(MarketplaceListingManagePage, {
    hostId: 'h1',
    hostName: 'Mac',
    listing,
    palette: baseParts.DARK_PALETTE,
    strings: { language: lang },
    verifyPublisher: async () => {
      verifyCalls++;
      return true;
    },
    onChanged: () => { changedCalls++; },
    store: {
      updateMarketListing: async (hostId, listingId, patch) => {
        updates.push({
          hostId,
          listingId,
          patch,
          wire: market.buildUpdateListingParams(listingId, patch),
        });
        return {};
      },
      showToast: (msg) => toasts.push(msg),
      ...storeOverrides,
    },
  });
  return { page, updates, toasts, getVerifyCalls: () => verifyCalls, getChangedCalls: () => changedCalls };
}

test('MarketplaceListingManagePage.saveDetails sends only changed fields so renaming leaves a legacy long description out', async () => {
  const legacyLongDesc = '中'.repeat(35);
  const { page, updates, getChangedCalls } = openManagePage({ description: legacyLongDesc });
  page.editSheetOpen = true;
  page.editName = 'Report v2';

  await page.saveDetails();
  assert.equal(page.editSheetOpen, false);
  assert.equal(getChangedCalls(), 1);
  assert.equal(updates.length, 1);
  assert.deepEqual(Object.keys(updates[0].patch), ['name']);
  assert.deepEqual(updates[0].wire, { id: 'abcdefgh23', change: { name: 'Report v2' } });
});

test('MarketplaceListingManagePage.saveDetails closes without sending when nothing changed', async () => {
  const { page, updates, toasts, getVerifyCalls } = openManagePage();
  page.editSheetOpen = true;
  page.editName = '  Report  ';
  page.editDesc = '  Original summary  ';

  await page.saveDetails();
  assert.equal(page.editSheetOpen, false);
  assert.equal(getVerifyCalls(), 0);
  assert.deepEqual(updates, []);
  assert.deepEqual(toasts, []);
});

test('MarketplaceListingManagePage.saveDetails sends only about when clearing about', async () => {
  const { page, updates } = openManagePage({ about: 'Detailed notes' });
  page.editSheetOpen = true;
  page.editAbout = '   ';

  await page.saveDetails();
  assert.equal(page.editSheetOpen, false);
  assert.deepEqual(updates[0].wire, { id: 'abcdefgh23', change: { about: '' } });
});

test('MarketplaceListingManagePage explains empty, multiline, or too-long description on page and refuses to send', async () => {
  const legacyLong = '写'.repeat(35);
  const cases = [
    { label: 'empty', desc: '', baseDesc: 'Original summary' },
    { label: 'blank', desc: '   ', baseDesc: 'Original summary' },
    { label: 'multiline LF', desc: 'Line one\nLine two', baseDesc: 'Original summary' },
    { label: 'multiline CRLF', desc: 'Line one\r\nLine two', baseDesc: 'Original summary' },
    { label: 'trailing LF', desc: 'Original summary\n', baseDesc: 'Original summary' },
    { label: 'too long ASCII', desc: 'a'.repeat(61), baseDesc: 'Original summary' },
    { label: 'too long CJK', desc: '写'.repeat(31), baseDesc: 'Original summary' },
    { label: 'too long emoji', desc: '\u{1F600}'.repeat(31), baseDesc: 'Original summary' },
    { label: 'edited legacy still too long', desc: '写'.repeat(34), baseDesc: legacyLong },
  ];
  for (const lang of ['en', 'zh-CN']) {
    for (const c of cases) {
      const { page, updates, getVerifyCalls } = openManagePage({ description: c.baseDesc }, {}, lang);
      page.editSheetOpen = true;
      page.editDesc = c.desc;

      const shown = textOn(page);
      const saveLabel = lang === 'zh-CN' ? '保存' : 'Save';
      assert.equal(
        controls(page).some((ctrl) => ctrl.label === saveLabel),
        false,
        `Save button must be disabled for ${c.label} (${lang})`,
      );
      assert.doesNotMatch(shown, /kettu/i);
      if (lang === 'zh-CN') {
        assert.match(shown, /简介|换行|60/, `expected zh explanation on page for ${c.label}: ${shown}`);
      } else {
        assert.match(shown, /description|one line|single line|60/i, `expected en explanation on page for ${c.label}: ${shown}`);
      }

      await page.saveDetails();
      assert.equal(page.editSheetOpen, true, `sheet must stay open for ${c.label}`);
      assert.equal(getVerifyCalls(), 0, `must not verify for ${c.label}`);
      assert.deepEqual(updates, [], `must not send updateMarketListing for ${c.label}`);
    }
  }
});

test('MarketplaceListingManagePage allows saving a newly shortened description at the 60-width limit', async () => {
  for (const validDesc of ['a'.repeat(60), '写'.repeat(30), '\u{1F600}'.repeat(30)]) {
    const { page, updates } = openManagePage({ description: '写'.repeat(35) });
    page.editSheetOpen = true;
    page.editDesc = validDesc;

    await page.saveDetails();
    assert.equal(page.editSheetOpen, false);
    assert.deepEqual(updates[0].wire, { id: 'abcdefgh23', change: { description: validDesc } });
  }
});

test('MarketplaceListingManagePage.saveDetails updates shown listing so reverting to original value sends a new request', async () => {
  const { page, updates } = openManagePage({
    name: 'Report',
    description: 'Original summary',
    about: 'Original about',
    updatedAt: '2026-12-30T10:00:00.000Z',
  }, {
    updateMarketListing: async (hostId, listingId, patch) => {
      updates.push({
        hostId,
        listingId,
        patch,
        wire: market.buildUpdateListingParams(listingId, patch),
      });
      return { id: listingId, updatedAt: '2026-12-30T10:05:00.000Z' };
    },
  });

  page.editSheetOpen = true;
  page.editName = 'Report v2';
  page.editDesc = 'Updated summary';
  await page.saveDetails();

  assert.equal(page.editSheetOpen, false);
  assert.equal(page.listing.name, 'Report v2');
  assert.equal(page.listing.description, 'Updated summary');
  const shown = textOn(page);
  assert.ok(shown.includes('Report v2'), `page should show updated title: ${shown}`);
  assert.ok(shown.includes('Updated summary'), `page should show updated description: ${shown}`);

  // Reopen edit sheet via the overflow menu and revert name back to "Report".
  const editItem = controls(page).find((ctrl) => ctrl.label === 'Edit details');
  assert.ok(editItem, 'Edit details menu item should exist');
  editItem.press();
  assert.equal(page.editSheetOpen, true);
  assert.equal(page.editName, 'Report v2');
  assert.equal(page.editDesc, 'Updated summary');

  page.editName = 'Report';
  await page.saveDetails();
  assert.equal(page.editSheetOpen, false);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[1].wire, { id: 'abcdefgh23', change: { name: 'Report' } });
  assert.equal(page.listing.name, 'Report');
  assert.equal(page.listing.description, 'Updated summary');
});

test('MarketplaceListingManagePage.saveDetails keeps sheet open and preserves typed fields on save failure', async () => {
  const { page, toasts } = openManagePage({
    name: 'Report',
    description: 'Original summary',
    about: 'Original about',
  }, {
    updateMarketListing: async () => {
      throw new Error('network failed');
    },
  });

  page.editSheetOpen = true;
  page.editName = 'Unsaved Title';
  page.editDesc = 'Unsaved summary';
  page.editAbout = 'Unsaved about';

  await page.saveDetails();
  assert.equal(page.editSheetOpen, true);
  assert.equal(page.editName, 'Unsaved Title');
  assert.equal(page.editDesc, 'Unsaved summary');
  assert.equal(page.editAbout, 'Unsaved about');
  assert.equal(page.listing.name, 'Report');
  assert.equal(page.listing.description, 'Original summary');
  assert.deepEqual(toasts, ['network failed']);
});

test('MarketplaceYouPage syncs selectedListing on reload without letting stale lists overwrite a just-saved edit', async () => {
  const { MarketplaceYouPage } = load('pages/MarketplaceYouPage.ets', {
    ...baseParts,
    MarketplaceListingManagePage,
    MarketplacePublishSheet,
  });
  const makePublished = (listings) => kit.parseMarketplacePublished({
    account: { name: 'Alex', email: 'alex@example.org', publishing: true },
    listings,
  });
  const initialList = makePublished([{
    id: 'abcdefgh23',
    kind: 'skill',
    name: 'Report',
    description: 'Old summary',
    about: 'Old about',
    handle: 'alex',
    slug: 'report',
    visibility: 'public',
    installs: { total: 5, week: 1 },
    updatedAt: '2026-12-30T10:00:00.000Z',
  }]);

  let replyPayload = { id: 'abcdefgh23', updatedAt: '2026-12-30T10:05:00.000Z' };
  const you = open(MarketplaceYouPage, {
    hostId: 'h1',
    hostName: 'Mac',
    publishedResult: initialList,
    publishingState: 'ready',
    palette: baseParts.DARK_PALETTE,
    strings: { language: 'en' },
    verifyPublisher: async () => true,
    onReload: async () => {},
    store: {
      updateMarketListing: async () => replyPayload,
      showToast: () => {},
    },
  });

  you.selectListing(initialList.items[0]);
  // Mount the real MarketplaceListingManagePage child and save through saveDetails().
  assert.ok(textOn(you).includes('Report'));
  const child = mountedComponent(you, MarketplaceListingManagePage);
  assert.ok(child, 'MarketplaceListingManagePage should be mounted');
  child.editSheetOpen = true;
  child.editName = 'Report v2';
  await child.saveDetails();
  assert.equal(you.selectedListing.name, 'Report v2');

  // Stale list with older updatedAt must NOT overwrite the just-saved name.
  you.publishedResult = makePublished([{
    id: 'abcdefgh23',
    kind: 'skill',
    name: 'Report',
    description: 'Old summary',
    about: 'Old about',
    handle: 'alex',
    slug: 'report',
    visibility: 'public',
    installs: { total: 5, week: 1 },
    updatedAt: '2026-12-30T10:00:00.000Z',
  }]);
  assert.ok(textOn(you).includes('Report v2'));
  assert.equal(you.selectedListing.name, 'Report v2');

  // Fresh list with matching updatedAt and matching value replaces selectedListing (picks up new installs).
  you.publishedResult = makePublished([{
    id: 'abcdefgh23',
    kind: 'skill',
    name: 'Report v2',
    description: 'Old summary',
    about: 'Old about',
    handle: 'alex',
    slug: 'report',
    visibility: 'public',
    installs: { total: 9, week: 3 },
    updatedAt: '2026-12-30T10:05:00.000Z',
  }]);
  assert.ok(textOn(you).includes('Report v2'));
  assert.equal(you.selectedListing.installsTotal, 9);

  // Without updatedAt from host: save via child.saveDetails(), then stale list must not overwrite.
  replyPayload = {};
  child.editSheetOpen = true;
  child.editDesc = 'New summary';
  await child.saveDetails();
  assert.equal(you.selectedListing.description, 'New summary');
  you.publishedResult = makePublished([{
    id: 'abcdefgh23',
    kind: 'skill',
    name: 'Report v2',
    description: 'Old summary',
    about: 'Old about',
    handle: 'alex',
    slug: 'report',
    visibility: 'public',
    installs: { total: 9, week: 3 },
  }]);
  assert.ok(textOn(you).includes('New summary'));
  assert.equal(you.selectedListing.description, 'New summary');

  you.publishedResult = makePublished([{
    id: 'abcdefgh23',
    kind: 'skill',
    name: 'Report v2',
    description: 'New summary',
    about: 'Old about',
    handle: 'alex',
    slug: 'report',
    visibility: 'public',
    installs: { total: 12, week: 4 },
  }]);
  assert.ok(textOn(you).includes('New summary'));
  assert.equal(you.selectedListing.installsTotal, 12);

  // If the listing is missing from the refreshed list, keep selectedListing open instead of jumping away.
  you.publishedResult = makePublished([]);
  assert.ok(textOn(you).includes('Report v2'));
  assert.equal(you.selectedListing?.id, 'abcdefgh23');
});

test('MarketplacePublishSheet disables Back on step 2 while converting, checking, or publishing', () => {
  const sheet = open(MarketplacePublishSheet, {
    hostId: 'h1',
    hostName: 'Mac',
    initialPath: '',
    existingHandle: 'alex',
    palette: baseParts.DARK_PALETTE,
    strings: { language: 'en' },
    verifyPublisher: async () => true,
    store: {},
  });
  sheet.step = 2;
  sheet.plan = publishPlan({ hasAsk: true, problems: [] });

  assert.equal(controls(sheet).some((ctrl) => ctrl.label === 'Back'), true);

  for (const field of ['converting', 'checking', 'publishing']) {
    sheet.converting = false;
    sheet.checking = false;
    sheet.publishing = false;
    sheet[field] = true;
    assert.equal(
      controls(sheet).some((ctrl) => ctrl.label === 'Back'),
      false,
      `Back must be disabled while ${field}`,
    );
  }

  sheet.converting = false;
  sheet.checking = false;
  sheet.publishing = false;
  const backBtn = controls(sheet).find((ctrl) => ctrl.label === 'Back');
  assert.ok(backBtn, 'Back should re-enable once idle');
  backBtn.press();
  assert.equal(sheet.step, 1);
});
