import assert from 'node:assert/strict';
import test from 'node:test';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const { HostReportPage } = load('pages/HostReportPage.ets', {
  ...load('theme/HostAdminStrings.ets'),
  ...load('theme/ProvidersThemesStrings.ets'),
  scaledFont: size => size,
  attachmentName: uri => uri.split('/').pop(),
});

function report(hostId) {
  return open(HostReportPage, {
    hostId, store: { hosts: [], cloudEnabledByHost: {} }, palette: {},
    strings: { language: 'en' }, description: '  Screen went blank.  ',
  });
}

test('the report form offers no screenshot attachments', () => {
  const page = report('host');
  assert.doesNotMatch(textOn(page), /Screenshots|\/ 4 attached/);
  page.strings = { language: 'zh-CN' };
  assert.doesNotMatch(textOn(page), /截图附件|已添加 .*张/);
});

test('the report request keeps the description free of local filenames', async () => {
  const page = report('host');
  page.screenshotUris = ['file:///photos/private.png'];
  let request;
  page.store.buildHostProblemReport = async (...args) => {
    request = args;
    return { ref: 'bundle' };
  };
  await page.buildBundle();
  assert.deepEqual(request, ['host', 'Screen went blank.', { kind: 'hour' },
    { titles: true, messages: false, verbose: true, dumps: true }]);
});

test('a phone-only summary never claims screenshots were attached', async () => {
  const page = report('');
  let summary;
  page.copyText = text => { summary = text; };
  await page.buildBundle();
  assert.equal(summary, [
    'Yuyu Code HarmonyOS Problem Report', 'Description: Screen went blank.', 'Range: hour', 'Computer: none',
  ].join('\n'));
});
