// A Bot's avatar from a pack shows the picture of its state, or the main one, and editing the Bot keeps it.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { encodeBotChanges, parseBotAvatar } from '../../../entry/src/main/ets/state/BotProtocol.ts';
import * as cache from '../../../entry/src/main/ets/state/BotAvatarImageCache.ts';
import * as avatarSvg from '../../../entry/src/main/ets/state/AvatarSvg.ts';
import { fitAvatarDecodeSize } from '../../../entry/src/main/ets/state/AccountAvatarCache.ts';
import { controls, load, open } from './ets-page.mjs';

const PACK = {
  kind: 'pack', packId: 'micah', avatarId: 'bot_1', mode: 'tinted', palette: 'sage', file: 'avatar.svg',
  stateFiles: { idle: 'avatar.svg', working: 'avatar-working.svg', needs: 'avatar-needs.png' },
  rigFile: 'avatar-rig.json', rigAssets: ['rig-0.png'],
};

test('a pack avatar goes back to the computer as it came, also from the saved copy', () => {
  const read = parseBotAvatar(PACK);
  assert.deepEqual(encodeBotChanges({ avatar: read }).avatar, PACK);
  assert.deepEqual(encodeBotChanges({ avatar: JSON.parse(JSON.stringify(read)) }).avatar, PACK);
  const { stateFiles, rigFile, rigAssets, palette, ...bare } = PACK;
  assert.deepEqual(encodeBotChanges({ avatar: parseBotAvatar(bare) }).avatar, bare);
});

test('each status asks for its own picture, and one the pack lacks for the main one', () => {
  const avatar = parseBotAvatar(PACK);
  assert.deepEqual(['running', 'needs_you', 'idle', 'paused', ''].map((status) => kit.botPackPicture(avatar, status)),
    ['avatar-working.svg', 'avatar-needs.png', 'avatar.svg', 'avatar.svg', 'avatar.svg']);
});

/** The store over a computer that has `files`, with what was asked of it and of the decoder. */
function store(files) {
  const asked = [];
  const sizes = [];
  const saved = [];
  const decoded = [];
  const written = [];
  const image = {
    createImageSource: (buf) => {
      decoded.push(Buffer.from(buf));
      return {
        getImageInfo: async () => ({ size: { width: 24, height: 24 }, mimeType: 'image/svg+xml' }),
        createPixelMap: async (options) => { sizes.push(options?.desiredSize); return { release: async () => {}, n: sizes.length }; },
        release: async () => {},
      };
    },
  };
  const { botAvatarImageStore } = load('state/BotAvatarImageStore.ets', {
    ...cache, ...avatarSvg, utf8Decode: kit.utf8Decode, utf8Encode: kit.utf8Encode,
    fitAvatarDecodeSize, image, botAvatarCacheRoot: () => '/cache',
    AppStorage: { has: () => true, setOrCreate() {}, get() {} },
    fileIo: {
      OpenMode: {}, access: async () => false, open: async () => ({ fd: 1 }), close: async () => {},
      write: async (_fd, buf) => { written.push(Buffer.from(buf)); },
      rename: async (_from, to) => { saved.push(to); }, unlink: async () => {},
    }, util: { Base64Helper: class { async decode(text) { return new Uint8Array(Buffer.from(text, 'base64')); } } },
  });
  botAvatarImageStore.setFetcher(async (_host, _bot, file) => {
    asked.push(file);
    return files[file] === undefined ? { kind: 'missing' } : { kind: 'ok', dataUrl: files[file] };
  });
  return { images: botAvatarImageStore, asked, sizes, saved, decoded, written };
}

const svg = (text) => `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
const settle = () => new Promise((done) => setTimeout(done, 20));

test('the main picture stands in while the state one loads and when it is missing', async () => {
  const { images, asked, sizes, saved } = store({ 'main.svg': svg('<svg/>'), 'working.svg': svg('<svg id="w"/>') });
  const show = (file) => images.resolvePack('mac', 'bot', file, 'main.svg', 1);
  assert.equal(show('main.svg').kind, 'loading');
  await settle();
  const main = show('main.svg').image;
  assert.equal(show('working.svg').image, main);
  await settle();
  const working = show('working.svg').image;
  assert.notEqual(working, main);
  show('needs.svg');
  await settle();
  assert.equal(show('needs.svg').image, main);
  assert.equal(show('working.svg').image, working);
  assert.deepEqual(asked, ['main.svg', 'working.svg', 'needs.svg']);
  assert.equal(saved.length, 1);
  assert.deepEqual(sizes[0], { width: 256, height: 256 });
});

// The system draws SVG with Skia, which paints a gradient on an `<ellipse>` black.
test('an ellipse goes to the decoder as the path that draws the same, and to the disk as it came', async () => {
  const pebble = '<svg><title>\u5375\u77f3</title><ellipse cx="64" cy="72" rx="40.5" ry="34" fill="url(#body)" opacity=".9"/><circle r="4"/></svg>';
  const drawable = pebble.replace(/<ellipse.*?\/>/,
    '<path fill="url(#body)" opacity=".9" d="M104.5 72A40.5 34 0 0 1 23.5 72A40.5 34 0 0 1 104.5 72z"/>');
  const photo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x3c]);
  const { images, decoded, written } = store({ 'main.svg': svg(pebble), 'photo.png': `data:image/png;base64,${photo.toString('base64')}` });
  images.resolvePack('mac', 'bot', 'main.svg', 'main.svg', 1);
  await settle();
  assert.equal(decoded[0].toString(), drawable);
  assert.equal(written[0].toString(), pebble);
  images.resolve('mac', 'other', 'photo.png', 1);
  await settle();
  assert.deepEqual(decoded[1], photo);
});

test('only an ellipse of a known size in a picture with gradients is written as a path', () => {
  const group = '<g fill="url(#a)">';
  const inGradients = (shape) => avatarSvg.ellipsesAsPaths(group + shape).slice(group.length);
  assert.equal(inGradients(`<ellipse id='e' rx = '2px' ry='1e1' d="M0 0"></ellipse>`),
    `<path id='e' d="M2 0A2 10 0 0 1 -2 0A2 10 0 0 1 2 0z"/>`);
  // A value that only looks like a size is part of a name.
  assert.equal(inGradients('<ellipse aria-label="a > b rx=\'9\'" cx="-1" cy=".5" rx="1" ry="1"/>'),
    '<path aria-label="a > b rx=\'9\'" d="M0 0.5A1 1 0 0 1 -2 0.5A1 1 0 0 1 0 0.5z"/>');
  for (const kept of ['<ellipse rx="50%" ry="4"/>', '<ellipse rx="4"/>', '<ellipse rx="0" ry="4"/>', '<ellipse cx="1em" rx="4" ry="4"/>',
    '<ellipse rx="4" ry="4"><title>x</title></ellipse>', '<ellipse rx=4 ry=4/>', '<circle r="4"/>']) {
    assert.equal(inGradients(kept), kept);
  }
  const plain = '<svg><ellipse rx="4" ry="4" fill="red"/></svg>';
  assert.equal(avatarSvg.ellipsesAsPaths(plain), plain);
});

test('editing a Bot sends its look only when a new one is picked', async () => {
  const sent = [];
  const { BotEditorSheet } = load('components/BotEditorSheet.ets', {
    LengthMetrics: { vp: n => n },
    ...kit, scaledFont: (size) => size, botStrings: () => ({}), botPermissionSegment: () => '',
  });
  const bot = (avatar) => ({ id: 'b', hostId: 'mac', name: 'Ann', handle: 'ann', description: '', agentId: 'claude',
    avatar, targets: [], scope: { level: 'read', web: false }, limits: {} });
  const edit = async (avatar, change) => {
    const sheet = open(BotEditorSheet, { initialHostId: 'mac', editingBot: bot(avatar), onSaved() {}, onClose() {},
      palette: {}, lang: 'en',
      store: { agentAccount: () => undefined, hosts: [], hostAgentsByHost: {}, agentOptionsByHost: {}, hostById: () => undefined, isHostConnected: () => true,
        agentNameForHost: () => 'Claude', formatModelChoiceLabel: (_host, agentId, model) => kit.formatModelChoiceLabel(agentId, model, [], []), selectableModelChoices: () => [], refreshAgentOptions: async () => {}, hostSupportsOrigamiAvatars: () => true, updateBot: async (_host, _id, changes) => { sent.push(changes.avatar); return bot(avatar); } } });
    change?.(sheet);
    await sheet.submit();
    assert.equal(sheet.errorMessage, '');
  };
  await edit(parseBotAvatar(PACK));
  await edit({ kind: 'image', file: 'avatar.png' });
  assert.deepEqual(sent, [undefined, undefined]);
  // They show as the fox, which can be picked as any other.
  const pick = (preset) => (sheet) =>
    controls(sheet).find(({ label }) => label === kit.botAvatarCharacterLabel('geo', preset, false)).press();
  for (const avatar of [parseBotAvatar(PACK), { kind: 'image', file: 'avatar.png' }, { kind: 'initials' }]) {
    await edit(avatar, pick('fox'));
    await edit(avatar, pick('owl'));
    assert.deepEqual(sent.splice(2).map(({ kind, preset }) => [kind, preset]), [['preset', 'fox'], ['preset', 'owl']]);
  }
});
