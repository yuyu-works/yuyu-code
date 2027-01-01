import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';

const etsRoot = new URL('../main/ets/', import.meta.url);

function imagesIn(relPath) {
  const code = blankComments(readFileSync(new URL(relPath, etsRoot), 'utf8'));
  const found = [];
  for (const match of code.matchAll(/(?<![.\w])Image\(/g)) {
    let at = closing(code, match.index + match[0].length - 1) + 1;
    const args = code.slice(match.index + match[0].length, at - 1).trim();
    const attrs = new Map();
    for (let next; (next = /^\s*\.(\w+)\(/.exec(code.slice(at)));) {
      const openIdx = at + next[0].length - 1;
      at = closing(code, openIdx) + 1;
      attrs.set(next[1], code.slice(openIdx + 1, at - 1).trim());
    }
    found.push({ line: code.slice(0, match.index).split('\n').length, args, attrs });
  }
  return found;
}

test('inline chat, gallery, attachment, decision, and theme images enable autoResize with Medium interpolation', () => {
  const expected = [
    ['components/ThreadEntryView.ets', 'image.source'],
    ['components/ReplyGalleryCard.ets', 'this.dataUrl'],
    ['components/AttachmentTray.ets', "this.item.thumb ?? this.item.localUri ?? ''"],
    ['components/DecisionCards.ets', 'this.resolvedImageUrl()'],
    ['components/MarketplaceThemesView.ets', 'this.imageDataUrl'],
    ['components/MarketplaceThemesView.ets', 'this.themeImageDataUrl'],
  ];
  for (const [file, argExpr] of expected) {
    const img = imagesIn(file).find(item => item.args === argExpr);
    assert.ok(img, `expected Image(${argExpr}) in ${file}`);
    assert.equal(img.attrs.get('autoResize'), 'true', `${file}:${img.line} must enable autoResize(true)`);
    assert.equal(img.attrs.get('interpolation'), 'ImageInterpolation.Medium', `${file}:${img.line} should set Medium interpolation`);
    assert.equal(img.attrs.has('sourceSize'), false, `${file}:${img.line} should not hardcode sourceSize over aspect-ratio-preserving autoResize`);
  }
});

test('full-screen MediaViewerSheet keeps original decode resolution without autoResize or sourceSize', () => {
  const imgs = imagesIn('components/MediaViewerSheet.ets').filter(item => item.args === 'this.imageSrc');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].attrs.has('autoResize'), false);
  assert.equal(imgs[0].attrs.has('sourceSize'), false);
});

test('rendered components attach autoResize(true) and ImageInterpolation.Medium at runtime', () => {
  const palette = {
    card: '#fff', subtle: '#eee', line: '#ddd', ink: '#111', ink2: '#444', ink3: '#888',
    control: '#06f', danger: '#d00', iconInk: '#333',
  };
  const { ThemeSwatchPreview, ThemeListingDetailSection } = load('components/MarketplaceThemesView.ets', {
    ...kit,
    DARK_PALETTE: palette,
    KETTU_THEME_BUILTIN_ID: 'kettu',
    kettuThemePreview: () => ({ app: '#fff', card: '#fff', line: '#ddd', ink: '#111', fox: '#f60', accent: '#06f' }),
    scaledFont: n => n,
    marketplaceStrings: () => ({ themePreviewSection: 'Preview', themeLightOnly: 'Light', themeDarkOnly: 'Dark', themeLightPreview: 'Light', themeDarkPreview: 'Dark' }),
    marketThemePinnedMode: () => null,
    marketThemeTotalContrastIssues: () => 0,
    resolveMarketThemePreview: () => ({ app: '#fff', card: '#fff', line: '#ddd', ink: '#111', fox: '#f60', accent: '#06f' }),
    resolveProtectedPalette: () => palette,
  });

  const swatch = open(ThemeSwatchPreview, {
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    swatchWidth: 60, swatchHeight: 46,
    light: { app: '#fff', card: '#fff', line: '#ddd', ink: '#111', fox: '#f60', accent: '#06f' },
    dark: { app: '#000', card: '#111', line: '#333', ink: '#eee', fox: '#f60', accent: '#06f' },
  });
  const swatchImgs = all(swatch, 'Image');
  assert.equal(swatchImgs.length, 1);
  assert.deepEqual(swatchImgs[0].autoResize, [true]);
  assert.deepEqual(swatchImgs[0].interpolation, ['ImageInterpolation.Medium']);

  const detail = open(ThemeListingDetailSection, {
    summary: { parts: [] },
    themeImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    palette,
  });
  const detailImgs = all(detail, 'Image');
  assert.equal(detailImgs.length, 1);
  assert.deepEqual(detailImgs[0].autoResize, [true]);
  assert.deepEqual(detailImgs[0].interpolation, ['ImageInterpolation.Medium']);

  const { AttachmentTile } = load('components/AttachmentTray.ets', {
    ...kit,
    scaledFont: n => n,
    TOP_INSET_KEY: 'top',
    backSteps: { push: () => {}, pop: () => {} },
    isPreviewableDraftImage: () => true,
    buildDraftImageViewerSelection: () => null,
    reconcileDraftImageViewer: () => null,
    yuyuMediaPreviewStrings: () => ({}),
    YuyuIcon: () => {},
    TurnDots: () => {},
    MediaViewerSheet: () => {},
    ...load('theme/SessionStrings.ets', kit),
    stringsFor: () => ({ actionDone: 'Done' }),
  });
  const tile = open(AttachmentTile, {
    item: { key: 'img-1', name: 'photo.jpg', localUri: 'file:///photo.jpg', record: { id: 'r1' } },
    palette,
    strings: { language: 'en', actionDone: 'Done' },
  });
  const tileImgs = all(tile, 'Image');
  assert.equal(tileImgs.length, 1);
  assert.deepEqual(tileImgs[0].autoResize, [true]);
  assert.deepEqual(tileImgs[0].interpolation, ['ImageInterpolation.Medium']);
});
