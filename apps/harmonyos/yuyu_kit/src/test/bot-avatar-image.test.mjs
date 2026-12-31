import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './ets-page.mjs';
import {
  BOT_AVATAR_SVG_MAX_BYTES,
  BotAvatarReads,
  botAvatarDataUrlBytes,
  botAvatarEqual,
  botAvatarFile,
  botAvatarIsContent,
  botAvatarIsNamedByContent,
  botAvatarKey,
  botAvatarPicture,
  botAvatarTilePalette,
  isPictureAvatar,
  stillSvg,
} from '../main/ets/index.ts';

const svgUrl = (text) => `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
const wrap = (body, attrs = 'width="36" height="36"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;

test('an uploaded and a pack avatar name the file to read, others none', () => {
  assert.equal(botAvatarFile({ kind: 'image', file: 'avatar-1.webp' }), 'avatar-1.webp');
  assert.equal(botAvatarFile({ kind: 'pack', file: 'pack-idle-1.svg' }), 'pack-idle-1.svg');
  assert.equal(botAvatarFile({ kind: 'image' }), '');
  assert.equal(botAvatarFile({ kind: 'preset', preset: 'fox', file: 'left-over.png' }), '');
});

test('a changed file is another picture', () => {
  assert.notEqual(botAvatarKey('h', 'b', 'avatar-1.webp'), botAvatarKey('h', 'b', 'avatar-2.webp'));
});

test('only a tinted pack avatar stands on its color', () => {
  assert.equal(botAvatarTilePalette({ kind: 'pack', pack: { packId: 'p', avatarId: 'a', mode: 'tinted' }, palette: 'sage' }), 'sage');
  assert.equal(botAvatarTilePalette({ kind: 'pack', pack: { packId: 'p', avatarId: 'a', mode: 'fullBleed' }, palette: 'sage' }), 'slate');
  assert.equal(botAvatarTilePalette({ kind: 'image', palette: 'sage' }), 'slate');
  assert.equal(botAvatarTilePalette({ kind: 'monogram', palette: 'rose' }), 'rose');
});

test('a picture is read once at a time, and again after a failed read', () => {
  const reads = new BotAvatarReads();
  const first = reads.begin('h/b/one');
  assert.ok(first > 0);
  assert.equal(reads.begin('h/b/one'), 0);
  assert.ok(reads.begin('h/b/two') > 0);
  reads.release('h/b/one', first);
  assert.ok(reads.begin('h/b/one') > 0);
});

test('an answer to a forgotten read is not used, and does not end the read after it', () => {
  const reads = new BotAvatarReads();
  const old = reads.begin('h/b/avatar.webp');
  const other = reads.begin('h/c/avatar.webp');
  reads.forget('h/b/');
  const fresh = reads.begin('h/b/avatar.webp');
  assert.ok(fresh > 0);
  assert.equal(reads.isCurrent('h/b/avatar.webp', old), false);
  reads.release('h/b/avatar.webp', old);
  assert.equal(reads.isCurrent('h/b/avatar.webp', fresh), true);
  assert.equal(reads.isCurrent('h/c/avatar.webp', other), true);
});

test('only a picture inside the answer is drawn', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.deepEqual(botAvatarPicture(png), { dataUrl: png });
  for (const bad of ['', 'https://example.com/a.png', 'file:///a.png', 'data:text/html;base64,PGI+', 'data:image/png,abc',
    'data:image/svg+xml;utf8,<svg></svg>', 'data:image/svg+xml;base64,****', 'data:image/svg+xml;base64,/w==']) {
    assert.equal(botAvatarPicture(bad), null, bad);
  }
});

test('a still SVG is drawn as it is', () => {
  const svg = wrap('<defs><linearGradient id="g"/></defs><path fill="url(#g)" d="M0 0"/><path mask="url( \'#m\' )"/>' +
    '<use xlink:href="#g"/><circle style="fill:#fff" r="1"/>');
  assert.equal(botAvatarPicture(svgUrl(svg))?.svg, svg);
});

test('an SVG that runs, embeds or fetches something is not drawn', () => {
  for (const body of [
    '<script>x()</script>',
    '<svg:script>x()</svg:script>',
    '<g onload="x()"/>',
    '<g id="a"onclick="x()"/>',
    '<foreignObject><p/></foreignObject>',
    '<animateTransform attributeName="x"/>',
    '<set attributeName="href" to="x"/>',
    '<a href="javascript:x()"/>',
    '<image href="https://example.com/a.png"/>',
    '<image xlink:href=\'//example.com/a.png\'/>',
    '<image href="/data/local/a.png"/>',
    '<image href="data:image/png;base64,AAAA"/>',
    '<image href="&#104;ttps://example.com/a.png"/>',
    '<rect fill="url(https://example.com/a.svg#g)"/>',
    '<rect fill="url( \'a.svg#g\' )"/>',
    '<style>@import "a.css";</style>',
  ]) {
    assert.equal(stillSvg(wrap(body)), null, body);
    assert.equal(botAvatarPicture(svgUrl(wrap(body))), null, body);
  }
  assert.equal(stillSvg('<!DOCTYPE svg [<!ENTITY a "b">]>' + wrap('')), null);
  assert.equal(stillSvg('<?xml-stylesheet href="#a"?>' + wrap('')), null);
  assert.equal(stillSvg('<p>not a picture</p>'), null);
  assert.equal(botAvatarPicture(svgUrl(wrap(' '.repeat(BOT_AVATAR_SVG_MAX_BYTES)))), null);
});

test('an ellipse is drawn as a path, which the decoder gives its gradient', () => {
  const oval = (attrs, end = '/>') => stillSvg(wrap(`<ellipse ${attrs}${end}`)).slice(wrap('').length - '</svg>'.length, -'</svg>'.length);
  assert.equal(oval('id="a" cx="64" cy="72" rx="41" ry="34" fill="url(#body)"'),
    '<path d="M23 72A41 34 0 1 0 105 72A41 34 0 1 0 23 72Z" id="a" fill="url(#body)"/>');
  assert.equal(oval("transform='rotate(-22 4 3)' rx='2px' ry='.5'", '></ellipse>'),
    "<path d=\"M-2 0A2 0.5 0 1 0 2 0A2 0.5 0 1 0 -2 0Z\" transform='rotate(-22 4 3)'/>");
  // What is no plain number, or has something inside, stays.
  for (const kept of ['cx="50%" cy="1" rx="2" ry="3"/>', 'cx="1" cy="1" rx="2"/>', 'rx="0" ry="3"/>', 'rx="2" ry="3"><title>a</title></ellipse>']) {
    assert.equal(oval(kept, ''), `<ellipse ${kept}`);
  }
});

test('an SVG without a size gets the one of its viewBox', () => {
  const sized = stillSvg(wrap('<svg x="1" y="1" viewBox="0 0 5 5"/>', 'viewBox="-1 -1 48 24.5" width="100%"'));
  assert.match(sized, /^<svg width="48" height="24.5" xmlns=/);
  assert.equal(sized.includes('100%'), false);
  assert.ok(sized.includes('<svg x="1" y="1" viewBox="0 0 5 5"/>'));
  assert.equal(stillSvg(wrap('', '')), null);
});

test('only a name with the contents 12-hex digest is never out of date', () => {
  assert.equal(botAvatarIsNamedByContent('avatar.0123456789ab.png'), true);
  assert.equal(botAvatarIsNamedByContent('avatar-needs_you.abcdef012345.svg'), true);
  assert.equal(botAvatarIsNamedByContent('avatar.ABCDEF012345.webp'), true);
  for (const file of ['avatar.png', 'avatar-idle.webp', 'avatar.v2.png', 'avatar.0123456789xy.png', '']) {
    assert.equal(botAvatarIsNamedByContent(file), false, file);
  }
});

test('another picture is not kept under a content-named file', async () => {
  const data = new Uint8Array(Buffer.from('picture'));
  const other = new Uint8Array(Buffer.from('other'));
  assert.equal(await botAvatarIsContent(data, 'avatar.2cea274d0bed.png'), true);
  assert.equal(await botAvatarIsContent(other, 'avatar.2cea274d0bed.png'), false);
  assert.equal(await botAvatarIsContent(other, 'avatar.png'), true);
});

test('botAvatarDataUrlBytes and botAvatarEqual handle valid and corrupt inputs', () => {
  const bytes = botAvatarDataUrlBytes('data:image/png;base64,iVBORw0KGgo=');
  assert.ok(bytes !== null && bytes.length === 8);
  assert.equal(botAvatarDataUrlBytes('data:image/png;base64,****'), null);
  assert.equal(botAvatarDataUrlBytes('data:text/plain;base64,AAAA'), null);
  assert.equal(botAvatarPicture('data:image/png;base64,****'), null);
  assert.equal(botAvatarEqual({ kind: 'image', file: 'a.png' }, { kind: 'image', file: 'a.png' }), true);
  assert.equal(botAvatarEqual({ kind: 'image', file: 'a.png' }, { kind: 'image', file: 'b.png' }), false);
});

test('a cached main picture covers the first frame until the native image is ready', () => {
  const display = { kind: 'loading' };
  const { BotAvatarView } = load('components/BotAvatarView.ets', {
    isPictureAvatar, botAvatarImageStore: { resolve: () => display },
  });
  const view = Object.assign(new BotAvatarView.struct(), {
    avatar: { kind: 'image', file: 'avatar.png' }, botHostId: 'h1', botId: 'b1',
    customImageUrl: 'data:image/png;base64,QUJD',
  });
  assert.equal(view.readyCustomImage(), view.customImageUrl);
  display.kind = 'ready';
  display.image = {};
  assert.equal(view.readyCustomImage(), display.image);
});
