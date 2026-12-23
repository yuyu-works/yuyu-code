// A Bot's avatar from a pack shows the picture of its state, or the main one, and editing the Bot keeps it.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { encodeBotChanges, parseBotAvatar } from '../../../entry/src/main/ets/state/BotProtocol.ts';
import * as cache from '../../../entry/src/main/ets/state/BotAvatarImageCache.ts';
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
  const image = {
    createImageSource: () => ({
      getImageInfo: async () => ({ size: { width: 24, height: 24 }, mimeType: 'image/svg+xml' }),
      createPixelMap: async (options) => { sizes.push(options?.desiredSize); return { release: async () => {}, n: sizes.length }; },
      release: async () => {},
    }),
  };
  const { botAvatarImageStore } = load('state/BotAvatarImageStore.ets', {
    ...cache, fitAvatarDecodeSize, image, botAvatarCacheRoot: () => '/cache',
    AppStorage: { has: () => true, setOrCreate() {}, get() {} },
    fileIo: {
      OpenMode: {}, access: async () => false, open: async () => ({ fd: 1 }), write: async () => {}, close: async () => {},
      rename: async (_from, to) => { saved.push(to); }, unlink: async () => {},
    }, util: { Base64Helper: class { async decode(text) { return new Uint8Array(Buffer.from(text, 'base64')); } } },
  });
  botAvatarImageStore.setFetcher(async (_host, _bot, file) => {
    asked.push(file);
    return files[file] === undefined ? { kind: 'missing' } : { kind: 'ok', dataUrl: files[file] };
  });
  return { images: botAvatarImageStore, asked, sizes, saved };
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

test('editing a Bot sends its look only when a new one is picked', async () => {
  const sent = [];
  const { BotEditorSheet } = load('components/BotEditorSheet.ets', {
    ...kit, scaledFont: (size) => size, botStrings: () => ({}), botPermissionSegment: () => '',
  });
  const bot = (avatar) => ({ id: 'b', hostId: 'mac', name: 'Ann', handle: 'ann', description: '', agentId: 'claude',
    avatar, targets: [], scope: { level: 'read', web: false }, limits: {} });
  const edit = async (avatar, change) => {
    const sheet = open(BotEditorSheet, { initialHostId: 'mac', editingBot: bot(avatar), onSaved() {}, onClose() {},
      palette: {}, lang: 'en',
      store: { hosts: [], hostAgentsByHost: {}, agentOptionsByHost: {}, hostById: () => undefined, isHostConnected: () => true,
        agentNameForHost: () => 'Claude', refreshAgentOptions: async () => {}, hostSupportsOrigamiAvatars: () => true, updateBot: async (_host, _id, changes) => { sent.push(changes.avatar); return bot(avatar); } } });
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
