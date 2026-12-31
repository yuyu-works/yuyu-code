import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sheet = readFileSync(new URL('../main/ets/components/BotAvatarPickerSheet.ets', import.meta.url), 'utf8');
const avatarView = readFileSync(new URL('../main/ets/components/BotAvatarView.ets', import.meta.url), 'utf8');

function builderBody(source, name) {
  const start = source.indexOf(`private ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const next = source.indexOf('\n  @Builder', start + 1);
  const build = source.indexOf('\n  build()', start + 1);
  const ends = [next, build].filter((i) => i !== -1);
  const end = ends.length > 0 ? Math.min(...ends) : source.length;
  return source.slice(start, end);
}

test('a short screen keeps the title bar and gives the list room for both rows of swatches', async () => {
  // Node cannot render ArkUI. Check that the measured sheet uses the layout we exercise here.
  assert.match(sheet, /avatarPickerLayout\(this\.roomWidth, this\.roomHeight, this\.topInset, this\.headHeight, this\.roomTop\)/);
  assert.match(sheet, /if \(this\.layout\(\)\.sideBySide\) \{\s*this\.WideCharacters\(\)/);
  const { avatarPickerLayout } = await import('../main/ets/components/BotAvatarPickerLayout.ts');
  for (const [width, height, inset, header] of [
    [640, 320, 39, 48], [568, 320, 39, 52], [800, 360, 48, 52], [540, 296, 40, 52],
  ]) {
    const layout = avatarPickerLayout(width, height, inset, header);
    assert.ok(layout.compact && layout.sideBySide);
    assert.ok(layout.listHeight >= 180 && layout.listHeight <= 480);
    assert.ok(inset + header + layout.listHeight + 12 <= height);
  }
  const portrait = avatarPickerLayout(360, 640, 39, 196);
  assert.equal(portrait.compact, false);
  assert.equal(portrait.sideBySide, false);
  assert.equal(portrait.listHeight, 381);
  assert.equal(avatarPickerLayout(430, 932, 48, 196).listHeight, 480);
  const narrow = avatarPickerLayout(320, 350, 39, 48);
  assert.ok(narrow.compact && !narrow.sideBySide);
  assert.ok(narrow.listHeight >= 160);
});

test('a sheet below the status bar does not subtract the inset twice', async () => {
  const { avatarPickerLayout } = await import('../main/ets/components/BotAvatarPickerLayout.ts');
  // The 640 by 320 vp window gives the sheet 281 vp below the 39 vp status bar.
  const full = avatarPickerLayout(640, 320, 39, 48, 0);
  const inset = avatarPickerLayout(640, 281, 39, 48, 39);
  assert.deepEqual(inset, full);
  assert.ok(inset.listHeight >= 186 + 20);
  assert.equal(avatarPickerLayout(640, 300, 39, 48, 20).listHeight, full.listHeight);
});

test('changing the palette repaints each existing character canvas without replacing grid items', () => {
  const start = sheet.indexOf('ForEach(BOT_AVATAR_PRESETS');
  assert.notEqual(start, -1);
  const grid = sheet.slice(start, sheet.indexOf('.columnsTemplate', start));
  assert.match(grid, /\(preset: BotAvatarPreset\): string => preset\);/);
  assert.match(grid, /BotFigureCanvas\(\{[^}]*paletteKey: this\.selectedPalette,/);
  assert.match(grid, /\.accessibilitySelected\(this\.isPicked\(group, preset\)\)/);
});

test('an avatar from a pack stays until something else is picked', () => {
  const appear = sheet.slice(sheet.indexOf('aboutToAppear()'), sheet.indexOf('private previewAvatar()'));
  assert.match(appear, /init\.kind === 'pack'\) \{[^}]*this\.keepsPack = true;/);
  const apply = sheet.slice(sheet.indexOf('private async applyChoice()'), sheet.indexOf('private layout()'));
  assert.equal(apply.split('this.onPickAvatar(').length, 2);
  assert.match(apply, /if \(!this\.keepsPack\) this\.onPickAvatar\(this\.previewAvatar\(\)\);/);
});

test('side-by-side layout keeps title, group descriptions, left-to-right reading order and silent previews', () => {
  const charGrid = builderBody(sheet, 'CharacterGrid');
  assert.match(charGrid, /\.accessibilityDescription\(botAvatarSetLabel\(group, this\.chinese\(\)\)\)/);

  const preview = builderBody(sheet, 'Preview');
  assert.match(preview, /\.accessibilityLevel\('no-hide-descendants'\)/);

  const header = builderBody(sheet, 'Header');
  const wideHeader = header.slice(header.indexOf('if (this.layout().sideBySide)'), header.indexOf('} else {'));
  assert.match(
    wideHeader,
    /Stack\(\)\s*\{\s*this\.Preview\(36\);\s*\}\s*\.accessibilityGroup\(true\)\s*\.accessibilityLevel\('yes'\)\s*\.accessibilityText\(botV2Strings\(this\.lang\)\.botAvatarTitle\);/,
    'side-by-side header preview slot exposes the sheet title without grouping sibling controls',
  );

  const wide = builderBody(sheet, 'WideCharacters');
  assert.match(wide, /Row\(\{\s*space:\s*16\s*\}\)/);
  assert.doesNotMatch(wide, /RowReverse/);
  assert.doesNotMatch(wide, /\.accessibilityDescription\(/);
  const gridPos = wide.indexOf('this.CharacterGroups()');
  const swatchPos = wide.indexOf('this.Swatch(pal)');
  assert.ok(gridPos !== -1 && swatchPos !== -1);
  assert.ok(gridPos < swatchPos, 'tree order matches the left-to-right visual layout');
});

test('tabs shrink before ellipsizing on a single line at tight widths and large text', () => {
  const body = builderBody(sheet, 'Tabs');
  assert.match(body, /\.minFontSize\(10\)/, 'shrinks down to 10 fp before clipping');
  assert.match(body, /\.maxFontSize\(scaledFont\(13, this\.store\.textSizeIndex\)\)/, 'caps auto-size at scaledFont(13)');
  assert.match(body, /\.maxLines\(1\)/, 'clamps to one line');
  assert.match(body, /\.textOverflow\(\{\s*overflow:\s*TextOverflow\.Ellipsis\s*\}\)/, 'ellipsizes overflow');
});

test('canvas painting resets globalCompositeOperation to source-over before clearing and logs felt failures', () => {
  const start = avatarView.indexOf('private paintLayers(');
  assert.notEqual(start, -1);
  const body = avatarView.slice(start, avatarView.indexOf('redraw(', start));
  const resetOp = body.indexOf("ctx.globalCompositeOperation = 'source-over';");
  const clear = body.indexOf('ctx.clearRect(0, 0, w, h);');
  assert.notEqual(resetOp, -1, 'paintLayers explicitly resets globalCompositeOperation');
  assert.ok(resetOp < clear, 'globalCompositeOperation resets before clearRect');
  assert.match(avatarView, /new FeltImageCache<image\.PixelMap>\(\)/);
  assert.match(avatarView, /hilog\.warn\(\s*0x0000,\s*'YuyuCode',/);
});

test('felt cache releases dye when shade decode fails, reports error stage and retries instead of caching failure', async () => {
  const { FeltImageCache } = await import('../main/ets/components/BotAvatarFeltCache.ts');
  const cache = new FeltImageCache();

  let released = 0;
  let attempts = 0;
  const errors = [];
  const onError = (stage, animal, error) => {
    errors.push({ stage, animal, message: error instanceof Error ? error.message : String(error) });
  };
  const decode = async (path) => {
    attempts++;
    if (path.endsWith('-dye.png')) {
      return {
        tag: `dye-${attempts}`,
        async release() {
          released++;
        },
      };
    }
    if (attempts <= 2) {
      throw new Error('transient shade decode failure');
    }
    return {
      tag: `shade-${attempts}`,
      async release() {
        released++;
      },
    };
  };

  assert.equal(await cache.load('fox', decode, onError), false);
  assert.equal(released, 1, 'dye image is released when shade fails');
  assert.equal(cache.get('fox'), undefined, 'failed pair is not stored');
  assert.deepEqual(errors, [{ stage: 'shade', animal: 'fox', message: 'transient shade decode failure' }]);

  // Subsequent attempt retries instead of sticking at cached false.
  assert.equal(await cache.load('fox', decode, onError), true);
  assert.equal(released, 1);
  assert.equal(errors.length, 1);
  assert.equal(cache.get('fox')?.dye.tag, 'dye-3');
  assert.equal(cache.get('fox')?.shade.tag, 'shade-4');

  // Once ready, another load resolves true without decoding again.
  const callsBefore = attempts;
  assert.equal(await cache.load('fox', decode, onError), true);
  assert.equal(attempts, callsBefore);
});

test('felt cache deduplicates concurrent loads, logs release errors, and allows retry afterwards', async () => {
  const { FeltImageCache } = await import('../main/ets/components/BotAvatarFeltCache.ts');
  const cache = new FeltImageCache();

  let releaseCalls = 0;
  let decodeCalls = 0;
  const errors = [];
  const onError = (stage, animal, error) => {
    errors.push({ stage, animal, message: error instanceof Error ? error.message : String(error) });
  };
  let releaseDye;
  const barrier = new Promise((resolve) => {
    releaseDye = resolve;
  });

  const failingDecode = async (path) => {
    decodeCalls++;
    if (path.endsWith('-dye.png')) {
      await barrier;
      return {
        async release() {
          releaseCalls++;
          throw new Error('already freed');
        },
      };
    }
    throw new Error('shade broken');
  };

  const p1 = cache.load('owl', failingDecode, onError);
  const p2 = cache.load('owl', failingDecode, onError);
  releaseDye();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, false);
  assert.equal(r2, false);
  assert.equal(decodeCalls, 2, 'concurrent loads share one dye+shade decode attempt');
  assert.equal(releaseCalls, 1, 'failed dye release is attempted once and swallowed');
  assert.equal(cache.get('owl'), undefined);
  assert.deepEqual(errors, [
    { stage: 'shade', animal: 'owl', message: 'shade broken' },
    { stage: 'release', animal: 'owl', message: 'already freed' },
  ]);

  // After concurrent failure and a throwing release(), the in-flight entry is cleared and retry succeeds.
  let retryCalls = 0;
  const succeedingDecode = async (path) => {
    retryCalls++;
    return {
      tag: path,
      async release() {},
    };
  };
  assert.equal(await cache.load('owl', succeedingDecode, onError), true);
  assert.equal(retryCalls, 2);
  assert.equal(cache.get('owl')?.dye.tag, 'bot-felt/owl-dye.png');
  assert.equal(cache.get('owl')?.shade.tag, 'bot-felt/owl-shade.png');
});

test('BotStatusCapsuleButton sizes to its content instead of expanding to 100% width in the chat nav bar', () => {
  const avComponents = readFileSync(new URL('../main/ets/components/BotAVComponents.ets', import.meta.url), 'utf8');
  const start = avComponents.indexOf('export struct BotStatusCapsuleButton');
  assert.notEqual(start, -1, 'missing BotStatusCapsuleButton');
  const end = avComponents.indexOf('\n@Component', start + 1);
  const body = avComponents.slice(start, end === -1 ? avComponents.length : end);
  assert.doesNotMatch(body, /\.width\(\s*['"]100%['"]\s*\)/, 'must not use width(100%) inside an auto-sized header button');
  assert.match(body, /\.constraintSize\(\{\s*minWidth:\s*36\s*\}\)/);
  assert.match(body, /\.backgroundBlurStyle\(/);
});

test('photo avatar upload compresses large portrait photos and transparent PNGs within host limits', async () => {
  const photoMod = await import('../main/ets/components/BotAvatarPhoto.ts');
  const {
    BOT_AVATAR_MAX_BASE64_CHARS,
    BOT_AVATAR_MAX_BYTES,
    BOT_AVATAR_TARGET_PX,
    computeAvatarDecodePlan,
    computeCenterSquareCrop,
    encodeSquareBotAvatar,
    isBotAvatarPayloadWithinLimits,
    parseExifOrientation,
    shouldSaveExistingPhotoCrop,
  } = photoMod;

  // 1. Portrait EXIF 6 on a 4000x3000 camera photo swaps display dimensions and preserves target short edge.
  assert.equal(parseExifOrientation('Right-top'), 6);
  assert.equal(parseExifOrientation('6'), 6);
  const portraitPlan = computeAvatarDecodePlan(4000, 3000, 6, BOT_AVATAR_TARGET_PX);
  assert.equal(portraitPlan.displayWidth, 3000);
  assert.equal(portraitPlan.displayHeight, 4000);
  assert.ok(Math.min(portraitPlan.decodeWidth, portraitPlan.decodeHeight) >= BOT_AVATAR_TARGET_PX);
  const crop = computeCenterSquareCrop(portraitPlan.displayWidth, portraitPlan.displayHeight);
  assert.deepEqual(crop, { x: 0, y: 500, side: 3000 });

  const makeMagicBytes = (mime, size) => {
    const out = new Uint8Array(size);
    if (mime === 'image/png') {
      out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    } else if (mime === 'image/webp') {
      out.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
    } else {
      out.set([0xff, 0xd8, 0xff, 0xe0], 0);
    }
    return out;
  };
  const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');

  // 2. Large opaque 12 MB / 4000x3000 photo: steps down quality until <= 64 KiB and <= 120,000 base64 chars.
  const opaqueAttempts = [];
  const opaque = await encodeSquareBotAvatar({
    async hasTransparency() { return false; },
    async encode(size, mime, quality) {
      opaqueAttempts.push({ size, mime, quality });
      if (mime === 'image/webp') return null;
      const bytes = makeMagicBytes(mime, quality !== undefined && quality >= 75 ? 90_000 : 18_400);
      return { bytes, base64: toBase64(bytes) };
    },
  });
  assert.ok(opaque !== null);
  assert.equal(opaque.mimeType, 'image/jpeg');
  assert.ok(opaque.bytes.length <= BOT_AVATAR_MAX_BYTES);
  assert.ok(opaque.dataBase64.length <= BOT_AVATAR_MAX_BASE64_CHARS);
  assert.equal(isBotAvatarPayloadWithinLimits(opaque.mimeType, opaque.dataBase64), true);
  assert.ok(opaqueAttempts.some((a) => a.size === 160 && a.mime === 'image/jpeg' && a.quality === 50));

  // 3. Transparent image never falls back to JPEG; shrinks PNG across [160, 128, 96, 64] and fails if still over limit.
  const alphaAttempts = [];
  const alphaOk = await encodeSquareBotAvatar({
    async hasTransparency() { return true; },
    async encode(size, mime) {
      alphaAttempts.push({ size, mime });
      if (mime === 'image/webp') return null;
      const bytes = makeMagicBytes(mime, size > 96 ? 78_000 : 42_000);
      return { bytes, base64: toBase64(bytes) };
    },
  });
  assert.ok(alphaOk !== null);
  assert.equal(alphaOk.mimeType, 'image/png');
  assert.ok(alphaOk.bytes.length <= BOT_AVATAR_MAX_BYTES);
  assert.ok(alphaAttempts.every((a) => a.mime !== 'image/jpeg'));

  const alphaTooLarge = await encodeSquareBotAvatar({
    async hasTransparency() { return true; },
    async encode(size, mime) {
      if (mime === 'image/webp') return null;
      const bytes = makeMagicBytes(mime, 70_000);
      return { bytes, base64: toBase64(bytes) };
    },
  });
  assert.equal(alphaTooLarge, null);

  // 4. Hard payload gate rejects GIF and oversized bytes/base64 before sending bots.uploadAvatar.
  assert.equal(isBotAvatarPayloadWithinLimits('image/gif', toBase64(new Uint8Array(64))), false);
  assert.equal(
    isBotAvatarPayloadWithinLimits('image/jpeg', toBase64(makeMagicBytes('image/jpeg', BOT_AVATAR_MAX_BYTES + 1))),
    false,
  );

  // 5. Existing photo crop edit saves via bots.update; unchanged or pack avatars do not.
  assert.equal(
    shouldSaveExistingPhotoCrop({ kind: 'image', file: 'avatar-1.jpg', crop: { x: 0, y: 0, scale: 1 } }, false, 0, 0, 1.5),
    true,
  );
  assert.equal(
    shouldSaveExistingPhotoCrop({ kind: 'image', file: 'avatar-1.jpg', crop: { x: 0, y: 0, scale: 1.5 } }, false, 0, 0, 1.5),
    false,
  );
  assert.equal(
    shouldSaveExistingPhotoCrop({ kind: 'pack', pack: { packId: 'p', avatarId: 'a' } }, true, 0, 0, 1.5),
    false,
  );

  // 6. BotAvatarPickerSheet wires prepareBotAvatarPhoto (not prepareAttachment) and preserves crop edits.
  assert.doesNotMatch(sheet, /prepareAttachment\(/);
  assert.match(sheet, /prepareBotAvatarPhoto\(/);
  assert.match(sheet, /shouldSaveExistingPhotoCrop\(/);
  assert.match(sheet, /isBotAvatarPayloadWithinLimits\(/);

  const settingsPage = readFileSync(new URL('../main/ets/pages/BotSettingsPage.ets', import.meta.url), 'utf8');
  const avatarKeyLine = settingsPage.split('\n').find((line) => line.includes('const avatarKey =')) ?? '';
  assert.match(avatarKeyLine, /avatar\.crop/);
});

test('photo picker guard drops stale slow decodes, blocks double-tap upload, and invalidates on close', async () => {
  const { BotAvatarPickerGuard, botAvatarPhotoErrorText } = await import('../main/ets/components/BotAvatarPhoto.ts');
  const guard = new BotAvatarPickerGuard();

  // Slow first pick superseded by a faster second pick: old token is discarded.
  const firstPick = guard.beginPick();
  assert.notEqual(firstPick, null);
  assert.equal(guard.picking, true);
  assert.equal(guard.isBusy(), true);
  assert.equal(guard.beginUpload(), null);

  const secondPick = guard.beginPick();
  assert.notEqual(secondPick, null);
  assert.ok(secondPick > firstPick);
  assert.equal(guard.acceptPick(secondPick), true);
  assert.equal(guard.picking, false);
  assert.equal(guard.acceptPick(firstPick), false);

  // Double-tap upload only fires once and blocks new photo picks while uploading.
  const firstUpload = guard.beginUpload();
  assert.notEqual(firstUpload, null);
  assert.equal(guard.uploading, true);
  assert.equal(guard.beginUpload(), null);
  assert.equal(guard.beginPick(), null);
  assert.equal(guard.isUploadCurrent(firstUpload), true);

  // After upload finishes (e.g. failed), retry is permitted.
  guard.finishUpload(firstUpload);
  assert.equal(guard.uploading, false);
  assert.equal(guard.isUploadCurrent(firstUpload), false);

  const retryUpload = guard.beginUpload();
  assert.notEqual(retryUpload, null);

  // Closing the sheet invalidates the active upload and blocks subsequent writes/starts.
  guard.dispose();
  assert.equal(guard.isUploadCurrent(retryUpload), false);
  assert.equal(guard.beginPick(), null);
  assert.equal(guard.beginUpload(), null);

  // Unreadable photo wording is localized in both languages.
  assert.equal(botAvatarPhotoErrorText('unreadable', false), "This picture can't be read.");
  assert.equal(botAvatarPhotoErrorText('unreadable', true), '读不了这张图片。');

  // Verify BotAvatarPickerSheet wires the guard, unmount disposal, and busy control locks.
  assert.match(sheet, /aboutToDisappear\(\):\s*void\s*\{\s*this\.guard\.dispose\(\);\s*\}/);
  assert.match(sheet, /this\.guard\.beginPick\(\)/);
  assert.match(sheet, /this\.guard\.acceptPick\(token\)/);
  assert.match(sheet, /this\.guard\.beginUpload\(\)/);
  assert.match(sheet, /this\.guard\.isUploadCurrent\(token\)/);
  assert.match(sheet, /Button\(botV2Strings\(this\.lang\)\.choosePhotoAction[\s\S]*?\.enabled\(!this\.isBusy\(\)\)/);
  assert.match(sheet, /Slider\(\{ value: this\.cropScale[\s\S]*?\.enabled\(!this\.isBusy\(\)\)/);
  assert.match(sheet, /Scrim\(\{ tint: '#55000000', onBack: \(\): void => \{ if \(!this\.isBusy\(\)\) this\.onDismiss\(\); \} \}\)/);
});
