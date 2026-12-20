import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applicableThemeAssetPaths,
  applyThemeOptions,
  buildBeforeYouInstallFacts,
  buildDiscoverSections,
  buildInstalledSummary,
  classifyMarketplaceInstallMode,
  classifyThemeAsset,
  computeDiscoverSearchCounts,
  decodeBase64,
  encodeBase64,
  formatThemeFileError,
  formatThemeLoadFailure,
  gradientFallbackColor,
  ignoredDesktopPartsOfTheme,
  isHarmonyPlayableAudio,
  isHarmonyRegisterableFont,
  isSupportedBackgroundImage,
  KETTU_THEME_BUILTIN_ID,
  MARKETPLACE_CATEGORIES,
  marketThemePinnedMode,
  marketThemePreviewColors,
  marketThemeTotalContrastIssues,
  parseCommunityListingDetail,
  parseHostSoundScenario,
  parseMarketplaceCommunityDirectory,
  parseMarketThemeSummary,
  parseThemeColorOrGradientFallback,
  parseThemeManifestText,
  parseThemeOptionsMap,
  parseThemeSelection,
  parseThemeSnapshotJson,
  resolvedColorModeIsDark,
  resolveTheme,
  resolveThemeBackgroundAlignment,
  resolveThemeColorModePolicy,
  resolveThemeLocalizedText,
  resolveThemeOptionSwatch,
  resolveThemeOptionValues,
  resolveThemeSyntaxPalette,
  resolveThemeTerminalPalette,
  resolveTurnEventSoundScenario,
  resolveWaitingItemSoundScenario,
  rgbaToArkHex,
  safeThemePackagePath,
  serializeThemeOptionsMap,
  serializeThemeSelection,
  serializeThemeSnapshot,
  THEME_FORMAT,
  THEME_MAX_OPTIONS,
  THEME_VALUE_TOKEN_SPECS,
  themeOptionIsDesktopOnly,
  themeOptionRangeBounds,
  themePinnedMode,
  utf8Encode,
  validateThemePackageFiles,
  validThemeAssetMagic,
  visibleMobileThemeOptions,
} from '../main/ets/index.ts';

import {
  addCustomThemeJson,
  addCustomThemeZip,
  fetchHostThemes,
  fetchThemeAsset,
  installMarketplaceTheme,
  parseHostThemes,
  parseThemeAssetPayload,
  parseThemeInstallResponse,
  parseThemesChangedEvent,
  removeInstalledTheme,
  replaceConflictTheme,
} from '../../../entry/src/main/ets/state/ThemesProtocol.ts';

const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const TTF_HEADER = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80]);
const OTF_HEADER = new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 0x00, 0x10, 0x00, 0x80]);
const WOFF2_HEADER = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00]);
const WAV_HEADER = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
const MP4_HEADER = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

test('Format 1 and Format 2 manifest parsing, JSONC comments, and validation failures', () => {
  // Format 1 with JSONC comments succeeds when both light and dark exist.
  const v1Text = `{
    // Comment before kettuTheme
    "kettuTheme": 1,
    "name": "Nord Paper",
    "author": "Nordic Lab",
    "light": {
      "colors": {
        "bg-app": "#ECEFF4",
        "control-on": "#5E81AC"
      }
    },
    /* block comment */
    "dark": {
      "colors": {
        "bg-app": "#2E3440",
        "control-on": "#88C0D0"
      }
    },
    "unknownFutureField": { "nested": true }
  }`;
  const v1 = parseThemeManifestText(v1Text);
  assert.equal(v1.ok, true);
  assert.equal(v1.theme.format, 1);
  assert.equal(v1.theme.name, 'Nord Paper');
  assert.equal(v1.theme.light?.colors['bg-app'], '#ECEFF4');
  assert.equal(v1.theme.dark?.colors['bg-app'], '#2E3440');
  assert.ok(v1.ignored.includes('unknownFutureField'));

  // Format 1 rejects single-mode (missing dark variant).
  const v1Single = parseThemeManifestText(JSON.stringify({
    kettuTheme: 1,
    name: 'Light Only V1',
    light: { colors: { 'bg-app': '#FFFFFF' } },
  }));
  assert.equal(v1Single.ok, false);
  assert.equal(v1Single.error.code, 'missing-variant');

  // Format 2 accepts single-mode (dark only) and optional format 2 sections.
  const v2Single = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Midnight Ink',
    version: '1.2.0',
    dark: {
      colors: {
        'bg-app': 'linear-gradient(180deg, #0D1117, #161B22)',
        'bg-surface': '#161B22',
        'control-on': '#58A6FF',
      },
    },
    tokens: {
      'radius-md': 40, // clamped to max 18
      'spacing-scale': 0.1, // clamped to min 0.75
    },
    fonts: {
      faces: [
        { family: 'Custom Sans', src: 'assets/fonts/sans.ttf' },
        { family: 'Web Mono', src: 'assets/fonts/mono.woff2' },
      ],
      ui: 'Custom Sans',
      code: 'Web Mono',
    },
    backgrounds: {
      window: {
        src: 'assets/bg/stars.png',
        fit: 'cover',
        opacity: 0.4,
        blur: 6,
        overlay: 'rgba(10, 14, 22, 0.55)',
      },
      thread: {
        src: 'assets/bg/loop.mp4',
        fit: 'cover',
        opacity: 0.3,
      },
    },
    sounds: {
      approval: 'assets/sounds/chime.wav',
    },
    window: {
      material: 'vibrancy',
      opacity: 0.85,
    },
    icons: {
      files: { ts: 'assets/icons/ts.svg' },
    },
  }));
  assert.equal(v2Single.ok, true);
  assert.equal(v2Single.theme.format, 2);
  assert.equal(v2Single.theme.light, undefined);
  assert.equal(v2Single.theme.dark?.colors['bg-surface'], '#161B22');
  assert.equal(v2Single.theme.tokens?.['radius-md'], 18);
  assert.equal(v2Single.theme.tokens?.['spacing-scale'], 0.75);

  // Reserved name 'Kettu' is rejected.
  const reserved = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: '  Kettu  ',
    dark: { colors: { 'bg-app': '#111111' } },
  }));
  assert.equal(reserved.ok, false);
  assert.equal(reserved.error.code, 'reserved-name');

  // Future format number triggers newer-format error.
  const future = parseThemeManifestText(JSON.stringify({
    kettuTheme: THEME_FORMAT + 1,
    name: 'Future Theme',
    dark: { colors: { 'bg-app': '#111111' } },
  }));
  assert.equal(future.ok, false);
  assert.equal(future.error.code, 'newer-format');
  assert.ok(formatThemeFileError(future.error).includes('newer version'));
});

test('Format 2 package validation enforces safe paths, magic bytes, asset kinds, and allows theme.css', () => {
  assert.equal(safeThemePackagePath('assets/bg/hero.png'), true);
  assert.equal(safeThemePackagePath('../escape.png'), false);
  assert.equal(safeThemePackagePath('/etc/passwd'), false);
  assert.equal(safeThemePackagePath('assets\\sub\\font.ttf'), false);

  assert.equal(classifyThemeAsset('assets/bg/hero.png').kind, 'image');
  assert.equal(classifyThemeAsset('assets/fonts/ui.ttf').kind, 'font');
  assert.equal(classifyThemeAsset('assets/fonts/ui.otf').kind, 'font');
  assert.equal(classifyThemeAsset('assets/fonts/ui.woff2').kind, 'font');
  assert.equal(classifyThemeAsset('assets/sounds/ping.wav').kind, 'audio');
  assert.equal(classifyThemeAsset('assets/bg/clip.mp4').kind, 'video');
  assert.equal(classifyThemeAsset('assets/bg/bad.exe').ok, false);

  assert.equal(isHarmonyRegisterableFont('assets/fonts/ui.ttf'), true);
  assert.equal(isHarmonyRegisterableFont('assets/fonts/ui.otf'), true);
  assert.equal(isHarmonyRegisterableFont('assets/fonts/ui.woff2'), false);
  assert.equal(isSupportedBackgroundImage('assets/bg/hero.png'), true);
  assert.equal(isSupportedBackgroundImage('assets/bg/vector.svg'), false);
  assert.equal(isHarmonyPlayableAudio('assets/sounds/ping.wav'), true);

  assert.equal(validThemeAssetMagic('image', '.png', PNG_HEADER), true);
  assert.equal(validThemeAssetMagic('image', '.png', TTF_HEADER), false);
  assert.equal(validThemeAssetMagic('font', '.ttf', TTF_HEADER), true);
  assert.equal(validThemeAssetMagic('font', '.otf', OTF_HEADER), true);
  assert.equal(validThemeAssetMagic('font', '.woff2', WOFF2_HEADER), true);
  assert.equal(validThemeAssetMagic('audio', '.wav', WAV_HEADER), true);
  assert.equal(validThemeAssetMagic('video', '.mp4', MP4_HEADER), true);

  const manifestJson = JSON.stringify({
    kettuTheme: 2,
    name: 'Starlight Pack',
    dark: { colors: { 'bg-app': '#0F131A', 'control-on': '#58A6FF' } },
    fonts: {
      faces: [{ family: 'Star Sans', src: 'assets/fonts/ui.ttf' }],
      ui: 'Star Sans',
    },
    backgrounds: { window: { src: 'assets/bg/hero.png', fit: 'cover', opacity: 0.35 } },
    sounds: { approval: 'assets/sounds/ping.wav' },
  });

  // Valid format 2 package with theme.css (desktop-only CSS does not fail install!).
  const validPkg = validateThemePackageFiles([
    { path: 'theme.json', data: utf8Encode(manifestJson) },
    { path: 'theme.css', data: utf8Encode('body { opacity: 1; }') },
    { path: 'assets/fonts/ui.ttf', data: TTF_HEADER },
    { path: 'assets/bg/hero.png', data: PNG_HEADER },
    { path: 'assets/sounds/ping.wav', data: WAV_HEADER },
  ]);
  assert.equal(validPkg.ok, true);
  assert.equal(validPkg.pkg.cssText, 'body { opacity: 1; }');
  assert.equal(validPkg.pkg.assets['assets/bg/hero.png'], 'image');
  assert.equal(validPkg.pkg.assets['assets/fonts/ui.ttf'], 'font');
  assert.equal(validPkg.pkg.assets['assets/sounds/ping.wav'], 'audio');

  // Format 1 forbids extra files like theme.css.
  const v1Manifest = JSON.stringify({
    kettuTheme: 1,
    name: 'Legacy Theme',
    light: { colors: { 'bg-app': '#FFFFFF' } },
    dark: { colors: { 'bg-app': '#111111' } },
  });
  const v1WithCss = validateThemePackageFiles([
    { path: 'theme.json', data: utf8Encode(v1Manifest) },
    { path: 'theme.css', data: utf8Encode('body {}') },
  ]);
  assert.equal(v1WithCss.ok, false);
  assert.equal(v1WithCss.error.code, 'disallowed-file');

  // Case-insensitive path collision fails validation.
  const collision = validateThemePackageFiles([
    { path: 'theme.json', data: utf8Encode(manifestJson) },
    { path: 'assets/bg/Hero.png', data: PNG_HEADER },
    { path: 'assets/bg/hero.png', data: PNG_HEADER },
  ]);
  assert.equal(collision.ok, false);
  assert.equal(collision.error.code, 'unsafe-path');

  // Missing referenced asset fails validation.
  const missingAsset = validateThemePackageFiles([
    { path: 'theme.json', data: utf8Encode(manifestJson) },
    { path: 'assets/bg/hero.png', data: PNG_HEADER },
  ]);
  assert.equal(missingAsset.ok, false);
  assert.equal(missingAsset.error.code, 'missing-asset');

  // Spoofed magic bytes fail validation.
  const badMagic = validateThemePackageFiles([
    { path: 'theme.json', data: utf8Encode(manifestJson) },
    { path: 'assets/fonts/ui.ttf', data: PNG_HEADER },
    { path: 'assets/bg/hero.png', data: PNG_HEADER },
    { path: 'assets/sounds/ping.wav', data: WAV_HEADER },
  ]);
  assert.equal(badMagic.ok, false);
  assert.equal(badMagic.error.code, 'invalid-font');
});

test('Resolution maps colors, gradient fallbacks, clamped radii, fonts, backgrounds, sounds, and ignores desktop-only parts', () => {
  // CSS gradient falls back cleanly to first valid stop color.
  const stop = gradientFallbackColor('linear-gradient(135deg, #1E293B 0%, #0F172A 100%)');
  assert.equal(rgbaToArkHex(stop), '#1E293B');
  assert.equal(rgbaToArkHex(parseThemeColorOrGradientFallback('radial-gradient(circle, rgb(12, 34, 56), #000)')), '#0C2238');

  const parsed = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Midnight Pack',
    dark: {
      colors: {
        'bg-app': 'linear-gradient(180deg, #0D1117, #161B22)',
        'bg-surface': '#161B22',
        'control-on': '#58A6FF',
        'syntax-keyword': '#FF7B72',
        'terminal-background': '#0B0E14',
        'ansi-red': '#F85149',
      },
    },
    tokens: {
      radius: 9,
      'message-user-radius': 32,
      'code-block-radius': 18,
    },
    fonts: {
      faces: [
        { family: 'My Sans', src: 'assets/fonts/sans.ttf' },
        { family: 'Woff Mono', src: 'assets/fonts/mono.woff2' },
      ],
      ui: 'My Sans',
      code: 'Woff Mono',
      prose: 'source-serif-4',
    },
    backgrounds: {
      window: { src: 'assets/bg/hero.png', fit: 'cover', opacity: 0.5, blur: 8, overlay: '#00000080' },
      thread: { src: 'assets/bg/motion.mp4', opacity: 0.4 },
      composer: { src: 'assets/bg/vector.svg', opacity: 0.5 },
    },
    sounds: {
      approval: 'assets/sounds/chime.wav',
    },
    window: { material: 'acrylic' },
    icons: { files: { ts: 'assets/icons/ts.svg' } },
  }));
  assert.equal(parsed.ok, true);
  const manifest = parsed.theme;

  // Only HarmonyOS-applicable assets are downloaded (no .woff2, no .mp4, no .svg).
  const needed = applicableThemeAssetPaths(manifest);
  assert.deepEqual(needed, [
    'assets/fonts/sans.ttf',
    'assets/bg/hero.png',
    'assets/sounds/chime.wav',
  ]);

  const installed = {
    id: 'midnight-pack',
    name: manifest.name,
    source: 'user',
    builtin: false,
    hasCss: true,
    assets: ['assets/fonts/sans.ttf', 'assets/bg/hero.png', 'assets/bg/motion.mp4', 'assets/sounds/chime.wav'],
    theme: {
      id: 'midnight-pack',
      name: manifest.name,
      format: 2,
      light: {},
      dark: manifest.dark.colors,
      darkVariant: manifest.dark,
      hasLight: false,
      hasDark: true,
    },
    manifest,
  };

  // Desktop-only parts are surfaced cleanly as ignored notices.
  const ignored = ignoredDesktopPartsOfTheme(installed);
  assert.ok(ignored.includes('css'));
  assert.ok(ignored.includes('window'));
  assert.ok(ignored.includes('icons'));
  assert.ok(ignored.includes('video-background'));

  const resolved = resolveTheme(installed, 'light', false, false);
  assert.equal(resolved.pinnedMode, 'dark');
  assert.equal(rgbaToArkHex(resolved.colors['bg-app']), '#0D1117');
  assert.equal(rgbaToArkHex(resolved.colors['control-on']), '#58A6FF');
  assert.equal(resolved.radii.hasCustomRadius, true);
  assert.equal(resolved.radii.codeBlock, 18);
  assert.equal(resolved.radii.messageUser, 32);
  assert.ok(resolved.radii.card > 16 && resolved.radii.card <= 28);

  const syntax = resolveThemeSyntaxPalette(resolved.colors, true);
  assert.equal(syntax.keyword, '#FF7B72');
  const term = resolveThemeTerminalPalette(resolved.colors);
  assert.equal(term.background, '#0B0E14');
  assert.equal(term.ansi[1], '#F85149');

  // Fonts: .ttf registered, .woff2 silently dropped to builtin, bundled serif resolved.
  assert.equal(resolved.fonts.ui.kind, 'custom');
  assert.deepEqual(resolved.fonts.ui.assetPaths, ['assets/fonts/sans.ttf']);
  assert.equal(resolved.fonts.code.kind, 'builtin');
  assert.equal(resolved.fonts.prose.kind, 'bundled');
  assert.equal(resolved.fonts.prose.familyName, 'Frost UI Serif');

  // Backgrounds: PNG window resolves, MP4 video & SVG vector cleanly ignored!
  assert.equal(resolved.backgrounds.window?.assetPath, 'assets/bg/hero.png');
  assert.equal(resolved.backgrounds.window?.blur, 8);
  assert.equal(resolved.backgrounds.thread, undefined);
  assert.equal(resolved.backgrounds.composer, undefined);

  // Reduced transparency disables image backgrounds cleanly.
  const reduced = resolveTheme(installed, 'dark', true, true);
  assert.equal(reduced.backgrounds.window, undefined);

  // Reduced motion flags staticOnly while keeping image background.
  const reducedMotion = resolveTheme(installed, 'dark', false, true);
  assert.equal(reducedMotion.backgrounds.window?.staticOnly, true);

  // Sounds: valid .wav resolves.
  assert.equal(resolved.sounds['approval'], 'assets/sounds/chime.wav');
});

test('Single-mode themes pin active color mode without overwriting user preference and restore on switch back', () => {
  const darkOnly = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Obsidian Night',
    dark: { colors: { 'bg-app': '#0C0D11' } },
  })).theme;
  const lightOnly = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Daylight Paper',
    light: { colors: { 'bg-app': '#FAF9F6' } },
  })).theme;
  const dualMode = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Balanced',
    light: { colors: { 'bg-app': '#FFFFFF' } },
    dark: { colors: { 'bg-app': '#121216' } },
  })).theme;

  assert.equal(themePinnedMode(darkOnly), 'dark');
  assert.equal(themePinnedMode(lightOnly), 'light');
  assert.equal(themePinnedMode(dualMode), null);

  // User preference is 'light', system is light -> dark-only theme pins to dark without changing saved pref.
  const userPref = 'light';
  const pinnedDark = resolveThemeColorModePolicy(userPref, 'dark');
  assert.equal(pinnedDark.effectiveOverride, 'dark');
  assert.equal(pinnedDark.pinnedMode, 'dark');
  assert.equal(pinnedDark.isPinned, true);
  assert.equal(pinnedDark.userPreference, 'light');

  // Switching back to dual-mode or built-in restores user's saved 'light' preference immediately!
  const restoredDual = resolveThemeColorModePolicy(userPref, themePinnedMode(dualMode));
  assert.equal(restoredDual.effectiveOverride, 'light');
  assert.equal(restoredDual.isPinned, false);

  const restoredBuiltin = resolveThemeColorModePolicy('system', null);
  assert.equal(restoredBuiltin.effectiveOverride, null);
  assert.equal(restoredBuiltin.isPinned, false);

  assert.equal(resolvedColorModeIsDark('dark', false, 'light'), false);
  assert.equal(resolvedColorModeIsDark('light', false, 'dark'), true);
  assert.equal(resolvedColorModeIsDark('system', true, null), true);
});

test('MarketThemeSummary decoding, Discover theme category/sections/counts, and Listing Detail parsing', () => {
  assert.ok(MARKETPLACE_CATEGORIES.includes('theme'));

  const summary = parseMarketThemeSummary({
    modes: ['dark'],
    preview: {
      dark: {
        'bg-app': '#0B131F',
        'bg-sidebar': '#0F1929',
        'bg-surface': '#132033',
        'text-primary': '#EBF3FC',
        'text-secondary': '#708AA6',
        'control-on': '#52A5FF',
        'border-default': '#243954',
      },
    },
    image: { url: 'https://cdn.example/preview.png', sha256: 'abc123', type: 'image/png' },
    parts: ['colors', 'shape', 'fonts', 'css', 'bogus-part'],
    contrast: { light: 0, dark: 2 },
    css: true,
  });
  assert.ok(summary !== null);
  assert.deepEqual(summary.modes, ['dark']);
  assert.equal(marketThemePinnedMode(summary), 'dark');
  assert.equal(marketThemeTotalContrastIssues(summary), 2);
  assert.deepEqual(summary.parts, ['colors', 'shape', 'fonts', 'css']);
  assert.equal(summary.css, true);
  assert.equal(marketThemePreviewColors(summary, 'dark')['bg-app'], '#0B131F');
  assert.equal(marketThemePreviewColors(summary, 'light')['bg-app'], '#0B131F'); // falls back to dark for dark-only

  const community = parseMarketplaceCommunityDirectory({
    signedIn: true,
    items: [
      {
        id: 'theme-listing-1',
        kind: 'theme',
        slug: 'arctic-night',
        name: 'Arctic Night',
        summary: 'Crisp arctic dark theme',
        version: '2.1.0',
        installs: 1420,
        publisher: { handle: 'kettu-labs', verified: true },
        theme: {
          modes: ['dark'],
          preview: {
            dark: {
              'bg-app': '#0B131F',
              'bg-sidebar': '#0F1929',
              'bg-surface': '#132033',
              'text-primary': '#EBF3FC',
              'text-secondary': '#708AA6',
              'control-on': '#52A5FF',
              'border-default': '#243954',
            },
          },
          parts: ['colors', 'fonts'],
          contrast: { light: 0, dark: 1 },
          css: false,
        },
        themeImage: 'data:image/png;base64,iVBORw0KGgo=',
      },
    ],
  });
  assert.equal(community.items.length, 1);
  const item = community.items[0];
  assert.equal(item.kind, 'theme');
  assert.equal(item.themeSummary?.modes[0], 'dark');
  assert.equal(item.themeImageDataUrl, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(classifyMarketplaceInstallMode(item, null), 'one_tap_theme');

  const counts = computeDiscoverSearchCounts(community.items, 'arctic', 'en');
  assert.equal(counts.theme, 1);
  assert.equal(counts.all, 1);

  const sections = buildDiscoverSections(community.items, 'theme');
  assert.ok(sections.length >= 1);
  assert.equal(sections[0].items[0].id, 'theme-listing-1');

  const detail = parseCommunityListingDetail({
    listing: {
      id: 'theme-listing-1',
      kind: 'theme',
      name: 'Arctic Night',
      version: '2.1.0',
      theme: {
        modes: ['dark'],
        preview: { dark: { 'bg-app': '#0B131F', 'bg-surface': '#132033', 'text-primary': '#EBF3FC' } },
        parts: ['colors', 'fonts'],
        contrast: { light: 0, dark: 1 },
        css: true,
      },
      themeImage: 'data:image/png;base64,iVBORw0KGgo=',
    },
  });
  assert.ok(detail !== null);
  assert.equal(detail.themeSummary?.css, true);
  assert.equal(detail.themeImageDataUrl, 'data:image/png;base64,iVBORw0KGgo=');

  const facts = buildBeforeYouInstallFacts(item, detail, null, null, 'Mac Studio', 'en');
  assert.ok(facts.some((f) => f.id === 'theme_device_choice'));
  assert.ok(facts.some((f) => f.id === 'theme_single_mode'));
  assert.ok(facts.some((f) => f.id === 'theme_css'));
  assert.ok(facts.some((f) => f.id === 'theme_contrast'));

  // Installed summary counts and fingerprints installed themes (marketplace & plugin).
  const installedSummary = buildInstalledSummary({
    themes: {
      installed: [
        {
          id: 'arctic-night',
          marketplace: { listingId: 'theme-listing-1', version: '2.1.0', handle: 'kettu-labs' },
          theme: { format: 2, name: 'Arctic Night', dark: { colors: { 'bg-app': '#0B131F' } } },
        },
      ],
    },
  });
  assert.ok(installedSummary.installedFingerprints.includes('theme-listing-1'));
  assert.equal(installedSummary.counts.theme, 1);
});

test('Offline cache serialization, base64 round-trip, and v0.1.67 host theme RPC decoding', async () => {
  // Pure ArkTS base64 round-trip (no Buffer/atob/btoa globals).
  const b64 = encodeBase64(PNG_HEADER);
  assert.deepEqual(decodeBase64(b64), PNG_HEADER);

  // Offline selection & snapshot persistence round-trip + corruption fallback.
  const selJson = serializeThemeSelection({
    selectedId: 'arctic-night',
    sourceHostId: 'host-mac',
    sourceHostName: 'Mac Studio',
    updatedAt: 1700000000000,
  });
  const sel = parseThemeSelection(selJson);
  assert.equal(sel.selectedId, 'arctic-night');
  assert.equal(sel.sourceHostId, 'host-mac');
  assert.equal(parseThemeSelection('{corrupt').selectedId, KETTU_THEME_BUILTIN_ID);

  const hostPayload = {
    installed: [
      {
        id: 'nord-pack',
        source: 'marketplace',
        marketplace: { listingId: 'mkt-nord', version: '1.4.0', handle: 'kettu-labs', official: true },
        hasCss: true,
        assets: ['assets/bg/frost.png'],
        theme: {
          format: 2,
          name: 'Nord Pack',
          dark: { colors: { 'bg-app': '#2E3440', 'control-on': '#88C0D0' } },
          backgrounds: { window: { src: 'assets/bg/frost.png', opacity: 0.3 } },
        },
      },
      {
        id: 'plugin-theme-1',
        source: 'plugin',
        plugin: { id: 'plg-1', title: 'Solar Pack' },
        assets: [],
        theme: {
          format: 2,
          name: 'Solar Flare',
          light: { colors: { 'bg-app': '#FDF6E3' } },
        },
      },
    ],
    failed: [
      {
        id: 'broken-one',
        failure: { code: 'invalid', error: { code: 'not-json', file: 'theme.json', line: 1 } },
        marketplace: { listingId: 'mkt-broken', version: '1.0.0', handle: 'tester' },
      },
    ],
    failedPlugins: [
      {
        id: 'bad-theme',
        plugin: { id: 'plg-2', title: 'Bad Plugin' },
        failure: { code: 'invalid', error: { code: 'missing-asset', asset: 'assets/bg/missing.png' } },
      },
    ],
  };

  const parsedHost = parseHostThemes(hostPayload);
  assert.equal(parsedHost.installed.length, 2);
  assert.equal(parsedHost.installed[0].marketplace?.listingId, 'mkt-nord');
  assert.equal(parsedHost.installed[0].hasCss, true);
  assert.equal(parsedHost.installed[1].source, 'plugin');
  assert.equal(parsedHost.installed[1].plugin?.id, 'plg-1');
  assert.equal(parsedHost.failed.length, 1);
  assert.equal(parsedHost.failed[0].failure.code, 'invalid');
  assert.ok(formatThemeLoadFailure(parsedHost.failed[0].failure).includes('Invalid JSON'));
  assert.equal(parsedHost.failedPlugins.length, 1);
  assert.equal(parsedHost.failedPlugins[0].plugin.id, 'plg-2');

  // Snapshot serialization & corruption recovery.
  const snapJson = serializeThemeSnapshot(parsedHost.installed[0]);
  const snap = parseThemeSnapshotJson(snapJson);
  assert.equal(snap.error, null);
  assert.equal(snap.theme?.id, 'nord-pack');
  assert.equal(snap.theme?.manifest?.dark?.colors['bg-app'], '#2E3440');
  const badSnap = parseThemeSnapshotJson('not json');
  assert.equal(badSnap.theme, null);
  assert.ok(badSnap.error !== null);

  // themes.changed wire event parsing.
  const ev = parseThemesChangedEvent('themes.changed', { type: 'themes.changed', themes: hostPayload });
  assert.ok(ev !== null);
  assert.equal(ev.installed.length, 2);
  assert.equal(parseThemesChangedEvent('other.event', { themes: hostPayload }), null);

  // v0.1.67 discriminated install responses + asset payload decoding.
  const installedRes = parseThemeInstallResponse({
    status: 'installed',
    id: 'nord-pack',
    ignored: ['css'],
    show: true,
  });
  assert.equal(installedRes.ok, true);
  assert.equal(installedRes.status, 'installed');
  assert.equal(installedRes.id, 'nord-pack');
  assert.deepEqual(installedRes.ignored, ['css']);
  assert.equal(installedRes.show, true);

  const conflictRes = parseThemeInstallResponse({
    status: 'conflict',
    token: 'tok-v2',
    name: 'Nord Pack',
    installedName: 'Nord Pack',
  });
  assert.equal(conflictRes.status, 'conflict');
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.conflictToken, 'tok-v2');
  assert.equal(conflictRes.existingName, 'Nord Pack');

  const assetPayload = parseThemeAssetPayload({
    mimeType: 'image/png',
    dataBase64: b64,
  });
  assert.equal(assetPayload?.mimeType, 'image/png');
  assert.equal(assetPayload?.dataBase64, b64);

  // RPC calls dispatch exact v0.1.67 method names and params.
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'themes.get') return hostPayload;
    if (method === 'themes.installMarketplace') return { status: 'installed', id: 'nord-pack', ignored: [] };
    if (method === 'themes.add') return { status: 'installed', id: 'custom-zip', ignored: [] };
    if (method === 'themes.replace') return { status: 'installed', id: 'nord-pack', ignored: [] };
    if (method === 'themes.remove') return { removed: true };
    if (method === 'themes.asset') return { mimeType: 'image/png', dataBase64: b64 };
    return null;
  };

  await fetchHostThemes(rpc);
  await installMarketplaceTheme(rpc, 'mkt-nord', true, true);
  await addCustomThemeJson(rpc, 'custom.json', '{}');
  await addCustomThemeZip(rpc, 'pack.zip', b64);
  await replaceConflictTheme(rpc, 'tok-v2');
  await removeInstalledTheme(rpc, 'nord-pack');
  const asset = await fetchThemeAsset(rpc, 'nord-pack', 'assets/bg/frost.png');

  assert.equal(asset?.mimeType, 'image/png');
  assert.deepEqual(calls.map((c) => c.method), [
    'themes.get',
    'themes.installMarketplace',
    'themes.add',
    'themes.add',
    'themes.replace',
    'themes.remove',
    'themes.asset',
  ]);
  assert.deepEqual(calls[1].params, { listingId: 'mkt-nord', update: true, use: true });
  assert.deepEqual(calls[3].params, { file: 'pack.zip', zipBase64: b64 });
  assert.deepEqual(calls[4].params, { token: 'tok-v2' });
  assert.deepEqual(calls[6].params, { id: 'nord-pack', asset: 'assets/bg/frost.png' });
});

test('Value token spec table aligns to all 121 tokens and drops legacy names', () => {
  const keys = Object.keys(THEME_VALUE_TOKEN_SPECS);
  assert.equal(keys.length, 121);

  // Spot-check newly aligned typography and density tokens and updated bounds.
  const requiredTokens = [
    'line-height-prose-user',
    'line-height-heading',
    'line-height-title',
    'line-height-tight',
    'letter-spacing-prose',
    'letter-spacing-title',
    'weight-normal',
    'weight-medium',
    'weight-semibold',
    'weight-bold',
    'spacing-scale',
    'row-height',
    'sidebar-row-height',
    'control-height-lg',
    'button-height',
    'card-header',
    'top-bar',
    'sheet-gap',
    'composer-min',
  ];
  for (const tok of requiredTokens) {
    assert.ok(THEME_VALUE_TOKEN_SPECS[tok] !== undefined, `missing value token: ${tok}`);
  }

  // Legacy removed token names must not be present and must be ignored during manifest parsing.
  const removedLegacy = [
    'font-weight-body',
    'font-weight-medium',
    'font-weight-heading',
    'density-scale',
    'sidebar-item-height',
    'sidebar-item-padding-x',
    'sidebar-item-gap',
    'thread-gap',
    'thread-padding-x',
    'card-padding',
  ];
  for (const old of removedLegacy) {
    assert.equal(THEME_VALUE_TOKEN_SPECS[old], undefined, `legacy token should be removed: ${old}`);
  }

  const parsed = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Token Bounds Check',
    dark: { colors: { 'bg-app': '#10141C' } },
    tokens: {
      'line-height-code': 2.5,
      'control-height': 18,
      'weight-bold': 950,
      'density-scale': 1.2,
      'card-padding': 16,
    },
  }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.theme.tokens?.['line-height-code'], 2.2);
  assert.equal(parsed.theme.tokens?.['control-height'], 22);
  assert.equal(parsed.theme.tokens?.['weight-bold'], 900);
  assert.equal(parsed.theme.tokens?.['density-scale'], undefined);
  assert.ok(parsed.ignored.includes('tokens.density-scale'));
  assert.ok(parsed.ignored.includes('tokens.card-padding'));
});

test('Format 2 declarative options parsing, desktop-only filtering, patch merging, and persistence', () => {
  const manifestJson = JSON.stringify({
    kettuTheme: 2,
    name: 'Midnight Paper',
    version: '2.0.0',
    light: { colors: { 'bg-app': '#F8F7F4', 'control-on': '#0060E2' } },
    dark: { colors: { 'bg-app': '#111318', 'control-on': '#5B9AFF' } },
    tokens: { 'radius-card': 12 },
    backgrounds: {
      window: {
        src: 'assets/bg/default.png',
        fit: 'cover',
        position: 'top left',
        opacity: 0.5,
        overlay: 'rgba(15, 20, 30, 0.4)',
        overlayOpacity: 0.6,
      },
    },
    options: [
      {
        id: 'accent',
        type: 'choice',
        label: { en: 'Accent', 'zh-CN': '强调色' },
        default: 'cobalt',
        choices: [
          {
            value: 'cobalt',
            label: { en: 'Cobalt', 'zh-CN': '钴蓝' },
            swatch: { light: '#0060E2', dark: '#5B9AFF' },
          },
          {
            value: 'amber',
            label: { en: 'Amber', 'zh-CN': '琥珀' },
            swatch: '#D97706',
            patch: {
              light: { colors: { 'control-on': '#D97706' } },
              dark: { colors: { 'control-on': '#F59E0B' } },
            },
          },
        ],
      },
      {
        id: 'paper-bg',
        type: 'toggle',
        label: { en: 'Paper texture', 'zh-CN': '纸张纹理' },
        default: true,
        whenTrue: {
          backgrounds: {
            sidebar: { src: 'assets/bg/paper.png', fit: 'tile', opacity: 0.35 },
          },
        },
        whenFalse: {
          backgrounds: { window: null },
        },
      },
      {
        id: 'card-radius',
        type: 'range',
        label: { en: 'Corner roundness', 'zh-CN': '圆角大小' },
        default: 12,
        min: 0,
        max: 28,
        step: 2,
        unit: 'px',
        target: 'tokens.radius-card',
      },
      {
        id: 'win-opacity',
        type: 'range',
        label: 'Window opacity',
        default: 0.9,
        min: 0.5,
        max: 1,
        target: 'window.opacity',
      },
      {
        id: 'glass-blur',
        type: 'toggle',
        label: 'Desktop blur',
        default: true,
        whenTrue: { window: { material: 'vibrancy' }, tokens: { 'blur-surface': 12 } },
      },
    ],
  });

  const parsed = parseThemeManifestText(manifestJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.theme.options?.length, 5);

  // Bilingual labels & swatches resolve cleanly.
  assert.equal(resolveThemeLocalizedText(parsed.theme.options[0].label, 'zh-CN'), '强调色');
  assert.equal(resolveThemeLocalizedText(parsed.theme.options[0].label, 'en'), 'Accent');
  assert.equal(resolveThemeOptionSwatch(parsed.theme.options[0].choices[0].swatch, false), '#0060E2');
  assert.equal(resolveThemeOptionSwatch(parsed.theme.options[0].choices[0].swatch, true), '#5B9AFF');
  assert.equal(resolveThemeOptionSwatch(parsed.theme.options[0].choices[1].swatch, true), '#D97706');

  // Desktop-only options (`window.opacity`, `window` + `blur-*`) are hidden on mobile.
  assert.equal(themeOptionIsDesktopOnly(parsed.theme.options[0]), false);
  assert.equal(themeOptionIsDesktopOnly(parsed.theme.options[3]), true);
  assert.equal(themeOptionIsDesktopOnly(parsed.theme.options[4]), true);
  const mobileVisible = visibleMobileThemeOptions(parsed.theme.options);
  assert.deepEqual(mobileVisible.map((o) => o.id), ['accent', 'paper-bg', 'card-radius']);

  // Option patch assets are collected for local caching.
  const assets = applicableThemeAssetPaths(parsed.theme);
  assert.ok(assets.includes('assets/bg/default.png'));
  assert.ok(assets.includes('assets/bg/paper.png'));

  // Resolve defaults and apply overrides.
  const defaults = resolveThemeOptionValues(parsed.theme, null);
  assert.deepEqual(defaults, {
    accent: 'cobalt',
    'paper-bg': true,
    'card-radius': 12,
    'win-opacity': 0.9,
    'glass-blur': true,
  });

  const merged = applyThemeOptions(parsed.theme, {
    accent: 'amber',
    'paper-bg': false,
    'card-radius': 24,
  });
  assert.equal(merged.light?.colors['control-on'], '#D97706');
  assert.equal(merged.dark?.colors['control-on'], '#F59E0B');
  assert.equal(merged.tokens?.['radius-card'], 24);
  assert.equal(merged.backgrounds?.window, undefined);

  // Wire host payload preserves options and resolveTheme applies stored option values.
  const hostThemes = parseHostThemes({
    installed: [{ id: 'midnight-paper', manifest: JSON.parse(manifestJson) }],
  });
  assert.equal(hostThemes.installed[0].manifest?.options?.length, 5);
  const resolved = resolveTheme(hostThemes.installed[0], 'dark', false, false, {
    accent: 'amber',
    'card-radius': 22,
  });
  assert.equal(rgbaToArkHex(resolved.colors['control-on']), '#F59E0B');
  assert.equal(resolved.radii.card, 22);

  // Enforce max 8 options limit and range bounds validation.
  const tooMany = [];
  for (let i = 0; i <= THEME_MAX_OPTIONS; i++) {
    tooMany.push({ id: `opt-${i}`, type: 'toggle', label: `Opt ${i}`, default: false });
  }
  const failTooMany = parseThemeManifestText(JSON.stringify({
    kettuTheme: 2,
    name: 'Too Many Options',
    dark: { colors: { 'bg-app': '#111111' } },
    options: tooMany,
  }));
  assert.equal(failTooMany.ok, false);
  assert.deepEqual(themeOptionRangeBounds('backgrounds.window.blur'), { min: 0, max: 64 });
  assert.equal(themeOptionRangeBounds('tokens.unknown-token'), null);

  // Offline persistence round-trip.
  const serialized = serializeThemeOptionsMap({
    'midnight-paper': { accent: 'amber', 'paper-bg': false, 'card-radius': 24 },
  });
  const restored = parseThemeOptionsMap(serialized);
  assert.deepEqual(restored['midnight-paper'], { accent: 'amber', 'paper-bg': false, 'card-radius': 24 });
  assert.deepEqual(parseThemeOptionsMap('corrupt json'), {});
});

test('Background position alignment and 5-scenario notification sound routing', () => {
  assert.equal(resolveThemeBackgroundAlignment('top left'), 'top-start');
  assert.equal(resolveThemeBackgroundAlignment('right bottom'), 'bottom-end');
  assert.equal(resolveThemeBackgroundAlignment('center top'), 'top');
  assert.equal(resolveThemeBackgroundAlignment('10% 90%'), 'bottom-start');
  assert.equal(resolveThemeBackgroundAlignment('85% 15%'), 'top-end');
  assert.equal(resolveThemeBackgroundAlignment('50% 50%'), 'center');
  assert.equal(resolveThemeBackgroundAlignment(undefined), 'center');

  // All 5 scenarios: approval, turnEnded, bot, subtask, error.
  assert.equal(resolveWaitingItemSoundScenario('permission'), 'approval');
  assert.equal(resolveWaitingItemSoundScenario('bot_work'), 'bot');
  assert.equal(resolveWaitingItemSoundScenario('routine_run'), 'subtask');
  assert.equal(resolveTurnEventSoundScenario({ isError: false }), 'turnEnded');
  assert.equal(resolveTurnEventSoundScenario({ isError: true }), 'error');
  assert.equal(resolveTurnEventSoundScenario({ isError: false, isSubtask: true }), 'subtask');
  assert.equal(resolveTurnEventSoundScenario({ isError: false, isRoutine: true }), 'subtask');
  assert.equal(resolveTurnEventSoundScenario({ isError: false, sessionOrigin: 'subagent' }), 'subtask');
  assert.equal(resolveTurnEventSoundScenario({ isError: false, parentId: 'parent-1' }), 'subtask');
  assert.equal(resolveTurnEventSoundScenario({ isError: false, isBot: true }), 'bot');

  assert.equal(parseHostSoundScenario('host:sound', { scenario: 'subtask' }), 'subtask');
  assert.equal(parseHostSoundScenario('host:sound', { scenario: 'approval' }), 'approval');
  assert.equal(parseHostSoundScenario('host:attention', { kind: 'routine-ended' }), 'subtask');
  assert.equal(parseHostSoundScenario('host:attention', { kind: 'error' }), 'error');
  assert.equal(parseHostSoundScenario('host:attention', { kind: 'turn-ended', soundScenario: 'subtask' }), 'subtask');
  assert.equal(parseHostSoundScenario('other', { scenario: 'subtask' }), null);
});
