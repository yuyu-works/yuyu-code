import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const layoutUrl = new URL('../main/ets/state/SlideViewerLayout.ts', import.meta.url);
const layout = existsSync(layoutUrl) ? await import(layoutUrl) : null;
const viewerSource = readFileSync(new URL('../main/ets/components/ArtifactNativeViewers.ets', import.meta.url), 'utf8');

test('fitSlideSize fits a 16:9 or 4:3 slide inside portrait and landscape bounds without overflow', () => {
  assert.ok(layout !== null, 'SlideViewerLayout.ts must exist');
  const { fitSlideSize } = layout;

  // Portrait phone (360 x 560 stage): width-limited.
  const portrait16 = fitSlideSize(360, 560, 1280, 720);
  assert.ok(Math.abs(portrait16.width - 360) < 0.01);
  assert.ok(Math.abs(portrait16.height - 202.5) < 0.01);
  assert.ok(portrait16.height <= 560);

  // Landscape phone (800 x 220 stage): height-limited (old width('100%') + aspectRatio overflowed to 450vp!).
  const landscape16 = fitSlideSize(800, 220, 1280, 720);
  assert.ok(Math.abs(landscape16.height - 220) < 0.01);
  assert.ok(Math.abs(landscape16.width - (220 * 16) / 9) < 0.01);
  assert.ok(landscape16.width <= 800);

  // 4:3 deck in landscape.
  const landscape43 = fitSlideSize(800, 240, 960, 720);
  assert.ok(Math.abs(landscape43.height - 240) < 0.01);
  assert.ok(Math.abs(landscape43.width - 320) < 0.01);

  assert.deepEqual(fitSlideSize(0, 200, 1280, 720), { width: 0, height: 0, scale: 0 });
});

test('slide text, table sizes, and line heights follow slides.css proportions and scale strictly in vp', () => {
  assert.ok(layout !== null, 'SlideViewerLayout.ts must exist');
  const {
    SLIDE_TYPOGRAPHY,
    slideElementTextFontPx,
    slideTableFontPx,
    slideFontVpStr,
    slideLineHeightVpStr,
  } = layout;

  // Explicit element size is honored; defaults match desktop artifact-slides.ts (28px text, 20px table).
  assert.equal(slideElementTextFontPx(44), 44);
  assert.equal(slideElementTextFontPx(undefined), SLIDE_TYPOGRAPHY.DEFAULT_ELEMENT_TEXT_PX);
  assert.equal(slideElementTextFontPx(undefined), 28);

  assert.equal(slideTableFontPx(18, 12, true), 18);
  assert.equal(slideTableFontPx(undefined, 12, true), 20);
  assert.equal(slideTableFontPx(undefined, 10, false), 25);
  assert.equal(slideTableFontPx(undefined, 11, false), 20);

  // Scaled sizes use vp (independent of system font scale) with no artificial floor/ceiling.
  const scale = 360 / 1280; // 0.28125
  assert.equal(slideFontVpStr(28, scale), `${(28 * scale).toFixed(2)}vp`);
  assert.equal(slideLineHeightVpStr(28, scale, 1.2), `${(28 * scale * 1.2).toFixed(2)}vp`);
  assert.equal(slideFontVpStr(14, scale), `${(14 * scale).toFixed(2)}vp`);
});

test('native slide viewer does not drop table rows, truncate slide text with ellipsis, or scale with system font', () => {
  const start = viewerSource.indexOf('export struct ArtifactSlidesViewer');
  const end = viewerSource.indexOf('struct CanvasFrameWebView');
  assert.ok(start > 0 && end > start);
  const slidesBlock = viewerSource.slice(start, end);

  assert.ok(!slidesBlock.includes('slice(0, compact ? 4 : 9)'), 'freeform tables must not drop rows after 9');
  assert.ok(!slidesBlock.includes('slice(0, compact ? 4 : 10)'), 'structured tables and bullets must not drop rows');
  assert.ok(!slidesBlock.includes('TextOverflow.Ellipsis'), 'slide text and table cells must not truncate with ellipsis');
  assert.ok(!slidesBlock.includes('.aspectRatio('), 'SlideCard must fit both width and height via fitted dimensions');
  assert.ok(slidesBlock.includes('maxFontScale(1)'), 'slide text must pin font scale to 1');
  assert.ok(slidesBlock.includes('AUTO_ROTATION_RESTRICTED'), 'slides viewer must allow landscape rotation on phones');
  assert.ok(slidesBlock.includes('slideHeadingText('), 'structured slide layouts must render title fallback headings');
});
