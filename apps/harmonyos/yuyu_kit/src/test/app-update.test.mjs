import assert from 'node:assert/strict';
import { previewFiles } from '../../../tools/preview.mjs';
import test from 'node:test';

import {
  buildHarmonyUpdateUserAgent,
  checkHarmonyAppUpdate,
  compareSemVer,
  DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS,
  emptyHarmonyUpdateSnapshot,
  extractReleaseSummary,
  HARMONY_GITHUB_LATEST_RELEASE_API_URL,
  HARMONY_GITHUB_RELEASES_URL,
  HARMONY_UPDATE_MANIFEST_URL,
  isNewerVersion,
  isTrustedHarmonyUpdateUrl,
  isValidSemVer,
  parseHarmonyGitHubReleaseJson,
  parseHarmonyManifestJson,
  parseSemVer,
  resolveHarmonyUpdateSnapshot,
  shouldRunAutoUpdateCheck,
} from '@yuyu/kit';

const SAMPLE_SHA256 = 'a'.repeat(64);

test('SemVer parsing and comparison follow SemVer 2.0.0 rules accurately', () => {
  assert.equal(isValidSemVer('0.1.17'), true);
  assert.equal(isValidSemVer('v0.1.18'), true);
  assert.equal(isValidSemVer('1.2.3-beta.2+build.19'), true);
  assert.equal(isValidSemVer(''), false);
  assert.equal(isValidSemVer('0.1'), false);
  assert.equal(isValidSemVer('1.2.3.4'), false);
  assert.equal(isValidSemVer('not-a-version'), false);

  const parsed = parseSemVer('v1.2.10-rc.2+2026');
  assert.deepEqual(parsed, { major: 1, minor: 2, patch: 10, prerelease: ['rc', '2'] });

  // Numeric comparison (not lexicographical): 0.1.17 > 0.1.9.
  assert.ok(compareSemVer('0.1.17', '0.1.9') > 0);
  assert.ok(compareSemVer('0.2.0', '0.1.99') > 0);
  assert.ok(compareSemVer('1.0.0', '0.99.99') > 0);
  assert.equal(compareSemVer('v0.1.17', '0.1.17'), 0);
  assert.equal(compareSemVer('0.1.17+19', '0.1.17+20'), 0);

  // Pre-release precedence per SemVer 2.0.0 §11.
  assert.ok(compareSemVer('0.1.18', '0.1.18-rc.1') > 0);
  assert.ok(compareSemVer('0.1.18-rc.1', '0.1.18-beta.10') > 0);
  assert.ok(compareSemVer('0.1.18-beta.10', '0.1.18-beta.2') > 0);
  assert.ok(compareSemVer('0.1.18-alpha.1', '0.1.18-alpha') > 0);
  assert.ok(compareSemVer('0.1.18-alpha', '0.1.18-1') > 0);

  assert.equal(isNewerVersion('0.1.18', '0.1.17'), true);
  assert.equal(isNewerVersion('v0.1.18', '0.1.17'), true);
  assert.equal(isNewerVersion('0.1.17', '0.1.17'), false);
  assert.equal(isNewerVersion('0.1.16', '0.1.17'), false);
  assert.equal(isNewerVersion('0.1.18-beta.1', '0.1.18'), false);
  assert.equal(isNewerVersion('0.1.18', '0.1.18-beta.1'), true);
  assert.equal(isNewerVersion('invalid', '0.1.17'), false);
  assert.equal(isNewerVersion('0.1.18', 'invalid'), false);
});

test('isTrustedHarmonyUpdateUrl enforces HTTPS and trusted Yuyu Code HarmonyOS origins', () => {
  assert.equal(isTrustedHarmonyUpdateUrl('https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code-0.1.18.hap'), true);
  assert.equal(
    isTrustedHarmonyUpdateUrl('https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/Yuyu-Code-unsigned.hap'),
    true,
  );
  assert.equal(
    isTrustedHarmonyUpdateUrl('https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18'),
    true,
  );

  assert.equal(isTrustedHarmonyUpdateUrl('https://download.kettu.sh/harmonyos/old.hap'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('https://github.com/KettuAI/harmonyos/releases/latest'), false);

  // Reject non-HTTPS, untrusted origins, other GitHub repos, credentials, and whitespace.
  assert.equal(isTrustedHarmonyUpdateUrl('http://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code.hap'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('https://evil.example/harmonyos/Yuyu-Code.hap'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('https://github.com/evil/harmonyos/releases/tag/v0.1.18'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('https://user:pass@yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code.hap'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code 1.hap'), false);
  assert.equal(isTrustedHarmonyUpdateUrl('javascript:alert(1)'), false);

  assert.equal(isTrustedHarmonyUpdateUrl('https://mirror.example/Yuyu-Code.hap', true), true);
});

test('parseHarmonyManifestJson parses official manifest and rejects invalid or untrusted payloads', () => {
  const manifest = parseHarmonyManifestJson(JSON.stringify({
    version: 'v0.1.18',
    tag: 'v0.1.18',
    publishedAt: 1765700000000,
    url: 'https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code-0.1.18.hap',
    size: 18432000,
    sha256: SAMPLE_SHA256.toUpperCase(),
    notes: '## English\n- Added update check\n## 中文\n- 新增更新检查',
  }));
  assert.ok(manifest !== null);
  assert.equal(manifest.version, '0.1.18');
  assert.equal(manifest.tag, 'v0.1.18');
  assert.equal(manifest.publishedAtMs, 1765700000000);
  assert.equal(manifest.downloadUrl, 'https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code-0.1.18.hap');
  assert.equal(manifest.releaseUrl, `${HARMONY_GITHUB_RELEASES_URL}/tag/v0.1.18`);
  assert.equal(manifest.sizeBytes, 18432000);
  assert.equal(manifest.sha256, SAMPLE_SHA256);
  assert.equal(manifest.source, 'manifest');

  // Supports GitHub release URLs (as emitted by release.yml) and ISO publishedAt.
  const ghManifest = parseHarmonyManifestJson(JSON.stringify({
    version: '0.1.19',
    tag: 'v0.1.19',
    published_at: '2026-12-15T00:00:00Z',
    url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.19/Yuyu-Code-unsigned.hap',
    releaseUrl: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.19',
    size: 12345,
    sha256: `sha256:${SAMPLE_SHA256}`,
  }));
  assert.ok(ghManifest !== null);
  assert.equal(ghManifest.version, '0.1.19');
  assert.equal(ghManifest.sha256, SAMPLE_SHA256);
  assert.ok(ghManifest.publishedAtMs > 0);

  // Reject malformed JSON, untrusted URL, bad version, or corrupt sha256.
  assert.equal(parseHarmonyManifestJson('{bad json'), null);
  assert.equal(parseHarmonyManifestJson('[]'), null);
  assert.equal(parseHarmonyManifestJson(JSON.stringify({ version: 'bad', url: 'https://yuyu-code-download.anzhiyu.com/a.hap' })), null);
  assert.equal(parseHarmonyManifestJson(JSON.stringify({ version: '0.1.18', url: 'https://evil.example/a.hap' })), null);
  assert.equal(
    parseHarmonyManifestJson(JSON.stringify({
      version: '0.1.18',
      url: 'https://yuyu-code-download.anzhiyu.com/a.hap',
      sha256: 'not-64-hex',
    })),
    null,
  );
});

test('parseHarmonyGitHubReleaseJson extracts tag, notes, html_url, and preferred .hap asset', () => {
  const parsed = parseHarmonyGitHubReleaseJson(JSON.stringify({
    tag_name: 'v0.1.18',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18',
    published_at: '2026-12-15T01:02:03Z',
    body: 'Unsigned developer build. Sign locally for developer mode.\n\n## What\'s Changed\n- **Update** Real HarmonyOS update checks\n- Fix device name persistence',
    assets: [
      {
        name: 'sha256sums.txt',
        size: 86,
        browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/sha256sums.txt',
      },
      {
        name: 'Yuyu-Code-unsigned.hap',
        size: 20480000,
        digest: `sha256:${SAMPLE_SHA256}`,
        browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/Yuyu-Code-unsigned.hap',
      },
    ],
  }));
  assert.ok(parsed !== null);
  assert.equal(parsed.version, '0.1.18');
  assert.equal(parsed.tag, 'v0.1.18');
  assert.equal(parsed.source, 'github');
  assert.equal(
    parsed.downloadUrl,
    'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/Yuyu-Code-unsigned.hap',
  );
  assert.equal(parsed.releaseUrl, 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18');
  assert.equal(parsed.sizeBytes, 20480000);
  assert.equal(parsed.sha256, SAMPLE_SHA256);

  // Prefers signed .hap over unsigned when both exist.
  const signedPreferred = parseHarmonyGitHubReleaseJson(JSON.stringify({
    tag_name: 'v0.1.19',
    html_url: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.19',
    assets: [
      {
        name: 'Yuyu-Code-unsigned.hap',
        size: 100,
        browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.19/Yuyu-Code-unsigned.hap',
      },
      {
        name: 'Yuyu-Code-0.1.19.hap',
        size: 120,
        browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.19/Yuyu-Code-0.1.19.hap',
      },
    ],
  }));
  assert.ok(signedPreferred !== null);
  assert.equal(
    signedPreferred.downloadUrl,
    'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.19/Yuyu-Code-0.1.19.hap',
  );

  // Desktop-only releases in the shared repository must not prompt HarmonyOS users.
  const noAsset = parseHarmonyGitHubReleaseJson(JSON.stringify({
    tag_name: 'v0.1.20',
    html_url: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.20',
    assets: [],
  }));
  assert.equal(noAsset, null);

  // Rejects drafts, prereleases, and non-SemVer tags.
  assert.equal(parseHarmonyGitHubReleaseJson(JSON.stringify({ tag_name: 'v0.1.18', draft: true })), null);
  assert.equal(parseHarmonyGitHubReleaseJson(JSON.stringify({ tag_name: 'v0.1.18', prerelease: true })), null);
  assert.equal(parseHarmonyGitHubReleaseJson(JSON.stringify({ tag_name: 'nightly' })), null);
});

test('extractReleaseSummary extracts localized highlights and strips markdown noise', () => {
  const bilingual = [
    '## English',
    '- **Update** Real HarmonyOS update check (`latest.json`)',
    '- Fix device name persistence',
    '## 中文',
    '- **更新** 接入鸿蒙端真实版本检查',
    '- 修复修改设备名称不刷新与重启丢失',
    '**Full Changelog**: https://github.com/yuyu-works/yuyu-code/compare/v0.1.17...v0.1.18',
  ].join('\n');

  assert.deepEqual(extractReleaseSummary(bilingual, false, 3), [
    'Update Real HarmonyOS update check (latest.json)',
    'Fix device name persistence',
  ]);
  assert.deepEqual(extractReleaseSummary(bilingual, true, 3), [
    '更新 接入鸿蒙端真实版本检查',
    '修复修改设备名称不刷新与重启丢失',
  ]);

  const caveatNotes = [
    'Unsigned developer build. Sign locally for developer mode.',
    '',
    '## What\'s Changed',
    '* First real highlight',
    '* Second highlight',
  ].join('\n');
  assert.deepEqual(extractReleaseSummary(caveatNotes, false, 2), [
    'First real highlight',
    'Second highlight',
  ]);
});

test('checkHarmonyAppUpdate prefers manifest and gracefully falls back to GitHub Releases API', async () => {
  // 1. Primary manifest succeeds: never touches GitHub API.
  const calls1 = [];
  const manifestOk = await checkHarmonyAppUpdate(
    {
      async get(url, headers) {
        calls1.push({ url, ua: headers['User-Agent'] });
        return {
          status: 200,
          body: JSON.stringify({
            version: '0.1.18',
            tag: 'v0.1.18',
            url: 'https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code-0.1.18.hap',
          }),
        };
      },
    },
    '0.1.17',
    'arm64-v8a',
  );
  assert.equal(manifestOk.ok, true);
  assert.equal(manifestOk.release?.source, 'manifest');
  assert.equal(manifestOk.release?.version, '0.1.18');
  assert.equal(calls1.length, 1);
  assert.equal(calls1[0].url, HARMONY_UPDATE_MANIFEST_URL);
  assert.equal(calls1[0].ua, buildHarmonyUpdateUserAgent('0.1.17', 'arm64-v8a'));

  // 2. Primary manifest returns 404 -> falls back to GitHub Releases API.
  const calls2 = [];
  const fallbackOn404 = await checkHarmonyAppUpdate(
    {
      async get(url) {
        calls2.push(url);
        if (url === HARMONY_UPDATE_MANIFEST_URL) {
          return { status: 404, body: 'Not found' };
        }
        return {
          status: 200,
          body: JSON.stringify({
            tag_name: 'v0.1.18',
            html_url: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18',
            body: '- Real update notes',
            assets: [
              {
                name: 'Yuyu-Code-unsigned.hap',
                size: 999,
                browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/Yuyu-Code-unsigned.hap',
              },
            ],
          }),
        };
      },
    },
    '0.1.17',
  );
  assert.deepEqual(calls2, [HARMONY_UPDATE_MANIFEST_URL, HARMONY_GITHUB_LATEST_RELEASE_API_URL]);
  assert.equal(fallbackOn404.ok, true);
  assert.equal(fallbackOn404.release?.source, 'github');
  assert.equal(fallbackOn404.release?.version, '0.1.18');

  // 3. Primary manifest throws network error -> falls back to GitHub Releases API.
  const fallbackOnNetErr = await checkHarmonyAppUpdate(
    {
      async get(url) {
        if (url === HARMONY_UPDATE_MANIFEST_URL) {
          throw new Error('DNS lookup failed');
        }
        return {
          status: 200,
          body: JSON.stringify({
            tag_name: 'v0.1.17',
            html_url: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.17',
            assets: [{
              name: 'Yuyu-Code-unsigned.hap',
              browser_download_url: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.17/Yuyu-Code-unsigned.hap',
            }],
          }),
        };
      },
    },
    '0.1.17',
  );
  assert.equal(fallbackOnNetErr.ok, true);
  assert.equal(fallbackOnNetErr.release?.version, '0.1.17');

  // 4. Both fail -> surfaces explicit rate-limited / HTTP / network error (never false up-to-date).
  const rateLimited = await checkHarmonyAppUpdate(
    {
      async get(url) {
        if (url === HARMONY_UPDATE_MANIFEST_URL) return { status: 404, body: '' };
        return { status: 403, body: '{"message":"API rate limit exceeded"}' };
      },
    },
    '0.1.17',
  );
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.errorKind, 'rateLimited');
  assert.equal(rateLimited.errorDetail, 'HTTP 403');

  const bothOffline = await checkHarmonyAppUpdate(
    {
      async get() {
        throw new Error('offline');
      },
    },
    '0.1.17',
  );
  assert.equal(bothOffline.ok, false);
  assert.equal(bothOffline.errorKind, 'network');
});

test('cooldown gating and update snapshot state transitions behave safely', () => {
  assert.equal(shouldRunAutoUpdateCheck(0, 1_000_000), true);
  assert.equal(shouldRunAutoUpdateCheck(1_000_000, 1_000_000 + DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS - 1), false);
  assert.equal(shouldRunAutoUpdateCheck(1_000_000, 1_000_000 + DEFAULT_UPDATE_AUTO_CHECK_COOLDOWN_MS), true);
  assert.equal(shouldRunAutoUpdateCheck(2_000_000, 1_000_000), true);

  const initial = emptyHarmonyUpdateSnapshot('0.1.17');
  const release18 = {
    version: '0.1.18',
    tag: 'v0.1.18',
    publishedAtMs: 100,
    downloadUrl: 'https://yuyu-code-download.anzhiyu.com/harmonyos/Yuyu-Code-0.1.18.hap',
    releaseUrl: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18',
    sizeBytes: 100,
    sha256: SAMPLE_SHA256,
    notes: '- Fix',
    source: 'manifest',
  };

  // Newer release -> available.
  const available = resolveHarmonyUpdateSnapshot(
    '0.1.17',
    { ok: true, release: release18, errorKind: 'none', errorDetail: '' },
    false,
    5_000,
    initial,
    false,
  );
  assert.equal(available.status, 'available');
  assert.equal(available.release?.version, '0.1.18');
  assert.equal(available.checkedAtMs, 5_000);

  // Silent startup failure keeps previously known available update instead of clobbering it.
  const silentErrAfterAvail = resolveHarmonyUpdateSnapshot(
    '0.1.17',
    { ok: false, release: null, errorKind: 'network', errorDetail: 'offline' },
    false,
    6_000,
    available,
    false,
  );
  assert.equal(silentErrAfterAvail.status, 'available');
  assert.equal(silentErrAfterAvail.release?.version, '0.1.18');

  // Silent startup failure from idle stays idle.
  const silentErrFromIdle = resolveHarmonyUpdateSnapshot(
    '0.1.17',
    { ok: false, release: null, errorKind: 'network', errorDetail: 'offline' },
    false,
    6_000,
    initial,
    false,
  );
  assert.equal(silentErrFromIdle.status, 'idle');

  // Manual check failure surfaces explicit error state.
  const manualErr = resolveHarmonyUpdateSnapshot(
    '0.1.17',
    { ok: false, release: null, errorKind: 'http', errorDetail: 'HTTP 502' },
    true,
    7_000,
    initial,
    true,
  );
  assert.equal(manualErr.status, 'error');
  assert.equal(manualErr.errorKind, 'http');
  assert.equal(manualErr.errorDetail, 'HTTP 502');

  // Same or older version -> upToDate.
  const upToDate = resolveHarmonyUpdateSnapshot(
    '0.1.18',
    { ok: true, release: release18, errorKind: 'none', errorDetail: '' },
    true,
    8_000,
    manualErr,
    true,
  );
  assert.equal(upToDate.status, 'upToDate');
  assert.equal(upToDate.release, null);
});

test('the unsigned HarmonyOS preview matches the update manifest and checksum contract', () => {
  const bytes = Buffer.from('abc');
  const result = previewFiles('0.1.18', bytes, 'Preview notes', 1765700000000);
  const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(result.name, 'Yuyu-Code-0.1.18-harmonyos-unsigned.hap');
  assert.equal(result.sums, digest + '  ' + result.name + '\n');
  const release = parseHarmonyManifestJson(JSON.stringify(result.manifest));
  assert.deepEqual(release, {
    version: '0.1.18', tag: 'v0.1.18', publishedAtMs: 1765700000000,
    downloadUrl: 'https://github.com/yuyu-works/yuyu-code/releases/download/v0.1.18/' + result.name,
    releaseUrl: 'https://github.com/yuyu-works/yuyu-code/releases/tag/v0.1.18',
    sizeBytes: 3, sha256: digest, notes: 'Preview notes', source: 'manifest',
  });
  assert.throws(() => previewFiles('../bad', bytes, 'notes'));
  assert.throws(() => previewFiles('0.1.18', Buffer.alloc(0), 'notes'));
});
