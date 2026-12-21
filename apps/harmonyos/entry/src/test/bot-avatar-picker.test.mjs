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
  assert.match(grid, /\.accessibilitySelected\(this\.selectedPreset === preset\)/);
});

test('side-by-side layout keeps title, group descriptions, left-to-right reading order and silent previews', () => {
  const setPicker = builderBody(sheet, 'SetPicker');
  assert.match(setPicker, /\.accessibilityDescription\(yuyuText\(YUYU_AVATAR_SET_LABEL, this\.chinese\(\)\)\)/);

  const outfitPicker = builderBody(sheet, 'OutfitPicker');
  const outfitDescs = outfitPicker.match(/\.accessibilityDescription\(yuyuText\(YUYU_AVATAR_OUTFIT_LABEL, this\.chinese\(\)\)\)/g) ?? [];
  assert.equal(outfitDescs.length, 2, 'both outfit chips and the plush no-outfit note carry the outfit group label');

  const charGrid = builderBody(sheet, 'CharacterGrid');
  assert.match(charGrid, /\.accessibilityDescription\(yuyuText\(YUYU_AVATAR_TAB, this\.chinese\(\)\)\)/);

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
  const gridPos = wide.indexOf('this.CharacterGrid()');
  const setPos = wide.indexOf('this.SetPicker()');
  const outfitPos = wide.indexOf('this.OutfitPicker()');
  assert.ok(gridPos !== -1 && setPos !== -1 && outfitPos !== -1);
  assert.ok(gridPos < setPos && setPos < outfitPos, 'tree order matches the left-to-right visual layout');
});

test('tabs and set picker shrink before ellipsizing on a single line at tight widths and large text', () => {
  for (const name of ['Tabs', 'SetPicker']) {
    const body = builderBody(sheet, name);
    assert.match(body, /\.minFontSize\(10\)/, `${name} shrinks down to 10 fp before clipping`);
    assert.match(body, /\.maxFontSize\(scaledFont\(13, this\.store\.textSizeIndex\)\)/, `${name} caps auto-size at scaledFont(13)`);
    assert.match(body, /\.maxLines\(1\)/, `${name} clamps to one line`);
    assert.match(body, /\.textOverflow\(\{\s*overflow:\s*TextOverflow\.Ellipsis\s*\}\)/, `${name} ellipsizes overflow`);
  }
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
