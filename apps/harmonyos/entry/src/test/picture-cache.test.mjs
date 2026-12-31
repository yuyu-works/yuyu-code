// Pictures the phone sent or already fetched stay on it: through the app's own store and host client, on a
// real folder, to a computer that counts what it is asked for.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { draftTileToMediaItem } from '../main/ets/state/AttachmentPreview.ts';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import * as layout from '../main/ets/state/MediaViewerLayout.ts';
import { PictureStore, removePictures } from '../main/ets/state/PictureCache.ts';
import { isSessionPending } from '../main/ets/state/RequestStore.ts';
import { openApp } from './app-store.mjs';

const nothingThere = (error) => {
  if (error.code !== 'ENOENT') throw error;
};
const files = {
  read: (path) => readFile(path).then((bytes) => new Uint8Array(bytes), nothingThere),
  async write(path, bytes) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, bytes);
    await rename(`${path}.tmp`, path);
  },
  remove: (path) => rm(path, { recursive: true, force: true }),
  list: async (folder) => Promise.all((await readdir(folder).catch(nothingThere) ?? []).map(async (name) => {
    const { size, mtimeMs } = await stat(join(folder, name));
    return { name, size, seenAt: mtimeMs };
  })),
  touch: (path, seenAt) => utimes(path, seenAt / 1000, seenAt / 1000),
  encodeBase64: async (bytes) => Buffer.from(bytes).toString('base64'),
  decodeBase64: async (text) => new Uint8Array(Buffer.from(text, 'base64')),
};

const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const picture = (seed, size = 64) => new Uint8Array(size).fill(seed);
const urlOf = (bytes) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
const THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

/** A computer: it keeps what it is sent and notes every request. */
function computer(origin) {
  const it = {
    asked: [], blobs: new Map(), attachments: new Map(), sessions: ['s1'], next: 0, held: undefined,
    onBlob: undefined, nextSessionsList: undefined,
  };
  it.holdBlob = () => {
    let arrived;
    let release;
    const arrivedBlob = new Promise((done) => { arrived = done; });
    it.held = new Promise((done) => { release = done; });
    it.onBlob = () => { const notify = arrived; arrived = undefined; notify?.(); };
    return { arrived: arrivedBlob, release };
  };
  const summary = (id) => ({
    id, agentId: 'claude', projectPath: '/work/app', title: id, status: 'ready',
    ...(origin === undefined ? {} : { origin }), createdAt: 1, updatedAt: 2,
  });
  const answer = async ({ method, params }, upload) => {
    if (method === 'attachments.add') {
      const { name, mimeType } = params.source;
      const record = { id: `att-${++it.next}`, type: 'image', name, mimeType, thumb: params.thumb, blob: hashOf(upload) };
      it.blobs.set(record.blob, upload);
      return record;
    }
    if (method === 'sessions.blob') {
      it.onBlob?.();
      await it.held;
      return { mimeType: 'image/png', bytes: Buffer.from(it.blobs.get(params.hash)).toString('base64url') };
    }
    if (method === 'sessions.create' || method === 'sessions.fork') {
      it.sessions.push(`s${it.sessions.length + 1}`);
      return summary(it.sessions.at(-1));
    }
    if (method === 'bots.copyAsMySession') {
      it.sessions.push('s-copy');
      return { session: summary('s-copy'), hostId: null };
    }
    if (method === 'sessions.list') {
      if (it.nextSessionsList !== undefined) {
        const result = it.nextSessionsList;
        it.nextSessionsList = undefined;
        return result;
      }
      return it.sessions.map(summary);
    }
    if (method === 'sessions.delete') it.sessions = it.sessions.filter((id) => id !== params.sessionId);
    return null;
  };
  it.fetched = () => it.asked.filter((method) => method === 'sessions.blob' || method === 'attachments.read').length;
  it.answer = (raw, upload) => {
    const request = JSON.parse(raw);
    it.asked.push(request.method);
    return answer(request, upload).then((result) => ({ type: 'response', id: request.id, result }));
  };
  return it;
}

/** The app as it starts, connected to these computers, on a cache folder that outlives it. */
async function start(root, computers, limitBytes, pictureFiles = files) {
  const app = openApp(undefined, { isSessionPending });
  const { store } = app;
  const lists = new Map();
  app.pictures = new PictureStore(join(root, 'pictures'), pictureFiles, limitBytes);
  store.deviceCache = new DeviceCache('/lists', {
    read: (path) => lists.get(path), write: (path, text) => lists.set(path, text),
    remove: () => lists.clear(), list: () => [], size: () => 0,
  });
  store.deviceCache.pictures = app.pictures;
  store.connections.clear();
  store.clients.clear();
  store.hosts = Object.keys(computers).map((id) => ({ id, name: id, connection: 'direct', signal: 'connected' }));
  store.newLink = (id) => ({
    carriesBytes: true, cancelRequest() {}, disconnect() {}, retry() {}, connect: async () => {},
    async send(raw, upload) {
      const client = store.clients.get(id);
      void computers[id].answer(raw, upload).then((reply) => client.receive(reply));
    },
  });
  for (const id of Object.keys(computers)) {
    store.savedHosts.set(id, { id, name: id });
    await store.reconnect(id);
  }
  app.call = (id, request, upload) => store.clients.get(id).call(request, upload);
  app.wire = (id) => store.clients.get(id).wire;
  app.attach = async (id, bytes) =>
    (await app.call(id, app.wire(id).addAttachment('IMG_1.png', 'image/png', THUMB), bytes)).attachment;
  app.send = async (id, sessionId, bytes) => {
    const record = await app.attach(id, bytes);
    await app.call(id, app.wire(id).queueText(sessionId, 'look', [record]));
    return record;
  };
  app.drain = async () => { await app.pictures.size(); };
  app.sessionsNow = async (id, since) => {
    const update = await app.call(id, app.wire(id).listSessions(since));
    await app.drain();
    return update;
  };
  app.stored = async () => (await readdir(join(root, 'pictures'), { recursive: true }).catch(nothingThere) ?? [])
    .map((path) => path.split('/').pop()).filter((name) => /^[0-9a-f]{64}$/.test(name));
  return app;
}

const place = async (t, io = files) => {
  const root = await mkdtemp(join(tmpdir(), 'pictures-'));
  // A fetched data URL can be displayed before the blob and its index finish writing.
  t.after(() => removePictures(root, io));
  return root;
};

test('a picture this phone sent opens without a download, after a restart too', async (t) => {
  const root = await place(t);
  const mac = computer();
  const bytes = picture(1);
  let app = await start(root, { h1: mac });
  await app.send('h1', 's1', bytes);

  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  app = await start(root, { h1: mac });
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  assert.equal(mac.fetched(), 0);
  await app.drain();
});

test('a picture sent with a new session is that session\'s from then on', async (t) => {
  const root = await place(t);
  const mac = computer();
  const app = await start(root, { h1: mac });
  const record = await app.attach('h1', picture(2));
  await app.call('h1', app.wire('h1').createSession('claude', '/work/app', {}, 'look', undefined, [record]));
  await app.sessionsNow('h1');
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s2', hashOf(picture(2))), urlOf(picture(2)));

  await app.store.deleteSession('h1/s2');
  await app.drain();
  assert.deepEqual(await app.stored(), []);
  assert.equal(mac.fetched(), 0);
});

test('a picture from elsewhere is fetched once, however many ask and restart', async (t) => {
  const root = await place(t);
  const mac = computer();
  const bytes = picture(3);
  mac.blobs.set(hashOf(bytes), bytes);
  let app = await start(root, { h1: mac });
  const [first, second] = await Promise.all([1, 2].map(() => app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes))));
  assert.deepEqual([first, second], [urlOf(bytes), urlOf(bytes)]);
  await app.drain();

  app = await start(root, { h1: mac });
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  assert.equal(mac.fetched(), 1);

  // The computer is away now.
  app.store.clients.clear();
  app.store.sessionBlobsByKey = {};
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
});

test('a damaged picture counts as none and is fetched again', async (t) => {
  const root = await place(t);
  const mac = computer();
  const bytes = picture(4);
  let app = await start(root, { h1: mac });
  await app.send('h1', 's1', bytes);
  await app.drain();
  const folder = join(root, 'pictures', (await readdir(join(root, 'pictures')))[0]);
  await writeFile(join(folder, hashOf(bytes)), 'torn');

  app = await start(root, { h1: mac });
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  await app.drain();
  assert.equal(mac.fetched(), 1);
  assert.equal(hashOf(await readFile(join(folder, hashOf(bytes)))), hashOf(bytes));
});

test('over the limit, the picture looked at longest ago goes first, whichever computer it is of', async (t) => {
  const root = await place(t);
  const app = await start(root, { h1: computer(), h2: computer() }, 250);
  let now = 1_000_000;
  app.pictures.now = () => (now += 5000);
  await app.send('h1', 's1', picture(1, 100));
  await app.send('h2', 's1', picture(2, 100));
  await app.drain();
  await app.store.fetchSessionBlobUrl('h1/s1', hashOf(picture(1, 100)));
  await app.send('h2', 's1', picture(3, 100));
  await app.drain();
  assert.deepEqual((await app.stored()).sort(), [1, 3].map((seed) => hashOf(picture(seed, 100))).sort());
});

test('removing a computer deletes its pictures only, and clearing deletes all', async (t) => {
  const root = await place(t);
  const mac = computer();
  const linux = computer();
  const app = await start(root, { h1: mac, h2: linux });
  const bytes = picture(5);
  await app.send('h1', 's1', bytes);
  await app.send('h2', 's1', bytes);
  await app.drain();
  assert.equal((await app.stored()).length, 2);

  app.store.deviceCache.remove('h1');
  await app.drain();
  assert.equal((await app.stored()).length, 1);
  await app.store.fetchSessionBlobUrl('h2/s1', hashOf(bytes));
  assert.equal(linux.fetched(), 0);

  assert.equal(await app.pictures.size() > 0, true);
  await app.pictures.clearAll();
  assert.deepEqual(await app.stored(), []);
  assert.equal(await app.pictures.size(), 0);
});

test('a picture on its way when all are cleared is not kept', async (t) => {
  const root = await place(t);
  const mac = computer();
  mac.blobs.set(hashOf(picture(6)), picture(6));
  const app = await start(root, { h1: mac });
  const { arrived, release } = mac.holdBlob();
  const reading = app.store.fetchSessionBlobUrl('h1/s1', hashOf(picture(6)));
  await arrived;
  await app.pictures.clearAll();
  release();
  await reading;
  await app.drain();
  assert.deepEqual(await app.stored(), []);
});

test('a picture that arrives after its session was deleted is not kept', async (t) => {
  const root = await place(t);
  const mac = computer();
  const bytes = picture(6);
  mac.blobs.set(hashOf(bytes), bytes);
  const app = await start(root, { h1: mac });
  const { arrived, release } = mac.holdBlob();
  const onItsWay = app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes));
  await arrived;
  assert.equal(mac.asked.filter((method) => method === 'sessions.blob').length, 1);
  assert.equal(await app.store.deleteSession('h1/s1'), true);
  await app.drain();
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 1);
  release();
  await onItsWay;
  await app.drain();
  assert.deepEqual(await app.stored(), []);
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 0);
});

test('a confirmed send after deletion removes the unsent picture', async (t) => {
  const root = await place(t);
  const app = await start(root, { h1: computer() });
  const cache = app.pictures.of('h1');
  const bytes = picture(71);
  const attachment = await app.attach('h1', bytes);
  let release;
  let reached;
  const waiting = new Promise((done) => { reached = done; });
  const gate = new Promise((done) => { release = done; });
  const sending = cache.following({
    method: 'sessions.queue',
    params: { sessionId: 's1', content: [{ ref: { attachment: { id: attachment.id, type: 'image' } } }] },
  }, undefined, async () => {
    reached();
    await gate;
    return {};
  });

  await waiting;
  cache.forget(['s1']);
  await app.pictures.size();
  assert.equal(cache.retainedDeletedSessionCount, 1);
  release();
  await sending;
  await app.pictures.size();

  assert.deepEqual(await app.stored(), []);
  assert.equal(cache.retainedDeletedSessionCount, 0);
});

test('a deletion during picture indexing removes the file after registration', async (t) => {
  const root = await place(t);
  const mac = computer();
  const bytes = picture(7);
  mac.blobs.set(hashOf(bytes), bytes);
  const { arrived: blobArrived, release: releaseBlob } = mac.holdBlob();
  let indexRead;
  const indexReadStarted = new Promise((done) => { indexRead = done; });
  let releaseIndex;
  const indexReadRelease = new Promise((done) => { releaseIndex = done; });
  let pauseIndexRead = false;
  const pictureFiles = {
    ...files,
    read: async (path) => {
      if (pauseIndexRead && path.endsWith('/index.json')) {
        pauseIndexRead = false;
        indexRead();
        await indexReadRelease;
      }
      return files.read(path);
    },
  };
  const app = await start(root, { h1: mac }, undefined, pictureFiles);
  const onItsWay = app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes));
  await blobArrived;
  pauseIndexRead = true;
  releaseBlob();
  await indexReadStarted;
  assert.equal(await app.store.deleteSession('h1/s1'), true);
  releaseIndex();
  await onItsWay;
  await app.drain();
  assert.deepEqual(await app.stored(), []);
});

test('reading a deleted session does not reclaim a shared picture after restart', async (t) => {
  const root = await place(t);
  const mac = computer();
  const app = await start(root, { h1: mac });
  const bytes = picture(12);
  const attachment = await app.attach('h1', bytes);
  await app.call('h1', app.wire('h1').queueText('s1', 'Photo', [attachment]));
  await app.call('h1', app.wire('h1').queueText('s2', 'Photo', [attachment]));
  await app.drain();

  const original = app.pictures.of('h1');
  original.forget(['s1']);
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  const reopened = new PictureStore(app.pictures.root, files).of('h1');
  assert.equal(await reopened.picture(hashOf(bytes), 's1'), urlOf(bytes));
  reopened.forget(['s2']);
  await app.pictures.size();

  assert.deepEqual(await app.stored(), []);
  assert.equal(reopened.retainedDeletedSessionCount, 0);
});

test('reading another session picture does not keep it from being fetched for that session', async (t) => {
  const root = await place(t);
  const mac = computer();
  const app = await start(root, { h1: mac });
  const bytes = picture(13);
  await app.send('h1', 's1', bytes);
  mac.blobs.set(hashOf(bytes), bytes);
  await app.drain();

  await app.store.fetchSessionBlobUrl('h1/s2', hashOf(bytes));
  await app.store.deleteSession('h1/s1');
  await app.drain();
  assert.deepEqual(await app.stored(), []);
  app.store.sessionBlobsByKey = {};
  await app.store.fetchSessionBlobUrl('h1/s2', hashOf(bytes));
  await app.drain();
  assert.equal(mac.fetched(), 1);
  assert.deepEqual(await app.stored(), [hashOf(bytes)]);
  app.pictures.of('h1').forget(['s2']);
  await app.pictures.size();

  assert.deepEqual(await app.stored(), []);
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 0);
});

test('a read after an index is damaged owns the picture for cleanup', async (t) => {
  const root = await place(t);
  const app = await start(root, { h1: computer() });
  const bytes = picture(14);
  await app.send('h1', 's1', bytes);
  await app.pictures.size();
  const folder = join(root, 'pictures', (await readdir(join(root, 'pictures')))[0]);
  await writeFile(join(folder, 'index.json'), '{');

  assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hashOf(bytes)), urlOf(bytes));
  app.pictures.of('h1').forget(['s1']);
  await app.pictures.size();

  assert.deepEqual(await app.stored(), []);
});

test('deleting a session leaves the pictures its fork still shows', async (t) => {
  const root = await place(t);
  const mac = computer();
  const app = await start(root, { h1: mac });
  const bytes = picture(7);
  await app.send('h1', 's1', bytes);
  await app.sessionsNow('h1');
  assert.equal(await app.store.forkSession('h1/s1'), 'h1/s2');
  await app.store.deleteSession('h1/s1');
  await app.drain();
  assert.equal(await app.store.fetchSessionBlobUrl('h1/s2', hashOf(bytes)), urlOf(bytes));
  assert.equal(mac.fetched(), 0);
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 0);

  await app.store.deleteSession('h1/s2');
  await app.drain();
  assert.deepEqual(await app.stored(), []);
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 0);
});

test('copying a session leaves its pictures when the source is deleted', async (t) => {
  const root = await place(t);
  const mac = computer();
  const app = await start(root, { h1: mac });
  const bytes = picture(1);
  const attachment = await app.attach('h1', bytes);
  await app.call('h1', app.wire('h1').queueText('s1', 'Photo', [attachment]));
  await app.drain();

  const copied = await app.call('h1', app.wire('h1').copyBotWorkAsMySession('s1'));
  assert.equal(copied.botCopiedSession.session.id, 's-copy');
  assert.equal(await app.store.deleteSession('h1/s1'), true);
  await app.drain();
  assert.deepEqual(await app.stored(), [hashOf(bytes)]);
  assert.equal(app.pictures.of('h1').retainedDeletedSessionCount, 0);

  assert.equal(await app.store.deleteSession('h1/s-copy'), true);
  await app.drain();
  assert.deepEqual(await app.stored(), []);
});

test('a session deleted on the computer while the phone was away takes its pictures along', async (t) => {
  const root = await place(t);
  const mac = computer();
  mac.sessions = ['s1', 's2'];
  const app = await start(root, { h1: mac });
  await app.send('h1', 's1', picture(8));
  await app.send('h1', 's2', picture(9));
  await app.sessionsNow('h1');
  assert.equal((await app.stored()).length, 2);

  mac.sessions = ['s2'];
  await app.sessionsNow('h1');
  assert.deepEqual(await app.stored(), [hashOf(picture(9))]);
});

test('a picture taken out of its draft goes, unless a session has it as well', async (t) => {
  const root = await place(t);
  const app = await start(root, { h1: computer() });
  const record = await app.attach('h1', picture(1));
  const again = await app.attach('h1', picture(2));
  await app.send('h1', 's1', picture(2));
  for (const { id } of [record, again]) await app.call('h1', app.wire('h1').removeAttachment(id));
  await app.drain();
  assert.deepEqual(await app.stored(), [hashOf(picture(2))]);
});

test('deleting sessions removes their unsent draft pictures, including after reconnect', async (t) => {
  const root = await place(t);
  const mac = computer('user');
  mac.sessions = ['s1', 's2'];
  const app = await start(root, { h1: mac });
  await app.sessionsNow('h1');
  const local = await app.attach('h1', picture(1));
  const remote = await app.attach('h1', picture(2));
  app.store.drafts.replace('h1/s1', { text: '', held: [], attachments: [local], attachmentHost: 'h1' });
  app.store.drafts.replace('h1/s2', {
    text: '', held: [{ id: 'held-s2', text: '', attachments: [remote] }], attachmentHost: 'h1',
  });
  await app.drain();
  assert.equal((await app.stored()).length, 2);

  assert.equal(await app.store.deleteSession('h1/s1'), true);
  await app.drain();
  assert.deepEqual(await app.stored(), [hashOf(picture(2))]);

  mac.nextSessionsList = { revision: 2, full: false, changed: [], removed: ['s2'] };
  const update = await app.sessionsNow('h1', 1);
  assert.deepEqual(update.sessionListRemovedIds, ['s2']);
  assert.deepEqual(await app.stored(), []);
  assert.deepEqual(app.store.drafts.load('h1/s1'), { text: '', held: [] });
  assert.deepEqual(app.store.drafts.load('h1/s2'), { text: '', held: [] });
});

test('a full list omission keeps the draft while forgetting pictures already sent', async (t) => {
  const root = await place(t);
  const mac = computer('user');
  mac.sessions = ['s1', 's2'];
  const app = await start(root, { h1: mac });
  await app.sessionsNow('h1');

  await app.send('h1', 's1', picture(3));
  const draftPicture = await app.attach('h1', picture(4));
  const draft = {
    text: 'Keep this text',
    held: [{ id: 'held-s1', text: 'Keep this queued message', attachments: [draftPicture] }],
    attachments: [draftPicture],
    attachmentHost: 'h1',
  };
  app.store.drafts.replace('h1/s1', draft);
  await app.drain();

  mac.sessions = ['s2'];
  await app.sessionsNow('h1');

  assert.deepEqual(app.store.drafts.load('h1/s1'), draft);
  assert.deepEqual(await app.stored(), [hashOf(picture(4))]);
});

// MARK: On screen

const screen = (path, more) => load(path, {
  ...kit, scaledFont: (size) => size, sessionStrings: () => ({}), window: { Orientation: {} },
  readOrientation() {}, writeOrientation() {}, yuyuMediaPreviewStrings: () => ({}), ...layout, ...more,
});
const palette = { radii: {} };

test('a picture not on this phone shows its thumbnail until the original is here', async (t) => {
  const mac = computer();
  const bytes = picture(1);
  mac.blobs.set(hashOf(bytes), bytes);
  const { arrived, release } = mac.holdBlob();
  const app = await start(await place(t), { h1: mac });
  const { store } = app;
  const watched = store.clients.get('h1').wire;
  const content = (attachment) => [{ type: 'ref', ref: { kind: 'attachment', attachment } }];
  const [, opening] = watched.openSession('s1');
  const { thread } = watched.receive({ type: 'response', id: opening.id, result: {
    session: { id: 's1', agentId: 'claude', projectPath: '/work/app', title: 's1', status: 'ready', createdAt: 1, updatedAt: 2 },
    seq: 1, firstEntry: 0, entries: [{ id: 'u1', kind: 'user', createdAt: 1, content: content(
      { id: 'att-9', type: 'image', name: 'IMG_9.png', mimeType: 'image/png', thumb: THUMB, blob: hashOf(bytes) }) }],
  } });

  let opened;
  const { ThreadEntryView } = screen('components/ThreadEntryView.ets');
  const row = open(ThreadEntryView, {
    row: { id: 'u1', work: false, entries: thread.entries }, sessionId: 'h1/s1', strings: { language: 'en' }, palette,
    blobUrls: store.sessionBlobsByKey, onEnsureBlob: (hash) => store.ensureSessionBlob('h1/s1', hash),
    onOpenMedia: (item) => { opened = item; },
  });
  const rowText = () => {
    row.blobUrls = store.sessionBlobsByKey;
    row.blobsRevision = store.sessionBlobsRevision;
    return textOn(row);
  };
  assert.ok(rowText().includes(THUMB));
  assert.ok(!rowText().includes('Loading image'));

  controls(row).find(({ press, label }) => press && label === THUMB).press();
  const { MediaViewerSheet } = screen('components/MediaViewerSheet.ets', { deviceCache: () => store.deviceCache });
  const viewer = open(MediaViewerSheet, { store, items: [opened], initialSourceKey: opened.sourceKey });
  const shown = () => all(viewer, 'ZoomableImageSlot').length;
  assert.equal(viewer.slotStateOf(opened.sourceKey).dataUrl, THUMB);
  assert.equal(shown(), 1);

  await arrived;
  release();
  await store.fetchSessionBlobUrl('h1/s1', hashOf(bytes));
  await app.drain();
  assert.equal(viewer.slotStateOf(opened.sourceKey).dataUrl, urlOf(bytes));
  assert.ok(rowText().includes(urlOf(bytes)));
  assert.ok(!rowText().includes(THUMB));
  assert.equal(mac.fetched(), 1);
});

test('only an old message without a thumbnail says that its picture is loading', () => {
  const { ThreadEntryView } = screen('components/ThreadEntryView.ets');
  const row = open(ThreadEntryView, {
    row: { id: 'u1', work: false, entries: [{ id: 'u1', kind: 'user', imageBlobs: [{ hash: 'h', mimeType: 'image/png' }] }] },
    sessionId: 'h1/s1', strings: { language: 'en' }, palette, blobUrls: {}, onEnsureBlob() {},
  });
  assert.ok(textOn(row).includes('Loading image'));
});

function coldStart(root, id, { server = 'official', io = files, disk } = {}) {
  const accountSession = { state: id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' } };
  const { store } = openApp(disk, { accountSession, currentHostStorageScope: () => server, relayRegions: { accountChanged() {} } });
  const pictures = new PictureStore(join(root, 'pictures'), io);
  store.deviceCache = { pictures };
  store.botShareQueue = () => ({ accountChanged() {} });
  store.connections.get('h1').accountChanged = () => {};
  store.closePairingSheet = store.refreshDevices = () => {};
  store.accountChanged();
  return { store, pictures, accountSession };
}

async function saveOriginal(root) {
  const { pictures } = coldStart(root, 'first');
  const cache = pictures.of('h1');
  cache.keepAttached(picture(1), 'image/png', 'kept', cache.clearingRevision);
  assert.equal(await cache.attached('kept'), urlOf(picture(1)));
}

test('two cold starts with the same owner keep offline session and draft pictures', async t => {
  const root = await place(t);
  await saveOriginal(root);
  const { store, pictures } = coldStart(root, 'first');
  store.clients.clear();
  assert.equal(await store.fetchSessionBlobUrl('h1/s1', hashOf(picture(1))), urlOf(picture(1)));
  assert.equal(await pictures.of('h1').attached('kept'), urlOf(picture(1)));
});

test('a changed sign-in, expired login or different server while closed clears pictures before reading', async t => {
  for (const [id, server] of [['second', 'official'], [undefined, 'official'], ['first', 'other']]) {
    const root = await place(t);
    await saveOriginal(root);
    const { pictures } = coldStart(root, id, { server });
    assert.equal(await pictures.of('h1').attached('kept'), undefined);
    assert.equal(await pictures.size(), 0);
  }
});

test('an unmarked legacy cache belongs to the first owner and stores only its digest', async t => {
  const root = await place(t);
  const legacy = await start(root, { h1: computer() });
  const record = await legacy.send('h1', 's1', picture(1));
  await legacy.drain();
  const { pictures } = coldStart(root, 'first');
  assert.equal(await pictures.of('h1').attached(record.id), urlOf(picture(1)));
  const digest = hashOf(Buffer.from(JSON.stringify(['official', 'first'])));
  assert.equal(await readFile(join(root, 'pictures.owner'), 'utf8'), digest);
  assert.equal(await coldStart(root, 'second').pictures.of('h1').attached(record.id), undefined);
});

test('a failed owner cleanup blocks old pictures and retries on the next cold start', async t => {
  const root = await place(t);
  await saveOriginal(root);
  let attempts = 0;
  const io = { ...files, remove: async () => { attempts++; throw new Error('busy'); } };
  const failed = coldStart(root, 'second', { io });
  assert.equal(await failed.pictures.of('h1').attached('kept'), undefined);
  assert.ok(attempts > 0);
  assert.ok(await failed.pictures.size() > 0);
  const retry = coldStart(root, 'second');
  assert.equal(await retry.pictures.of('h1').attached('kept'), undefined);
  assert.equal(await retry.pictures.size(), 0);
});

test('signing out or switching accounts clears offline draft originals and rejects pending reads', async t => {
  for (const next of [undefined, 'second']) {
    const attachments = ['kept', 'pending'].map(id => ({ id, name: id, type: 'image', mimeType: 'image/png' }));
    const draft = { text: 'still here', held: [], attachmentHost: 'h1', attachments };
    const key = kit.newSessionDraftKey('official', 'first');
    const disk = new Map([[key, draft]]);
    const root = await place(t);
    const { store, pictures, accountSession } = coldStart(root, 'first', { disk });
    store.attachmentBox(key, 'h1');
    const read = id => store.readDraftImage(key, 'h1', id, () => true);
    const reply = seed => ({ draftImage: { bytes: picture(seed), dataUrl: urlOf(picture(seed)), mimeType: 'image/png' } });
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    store.clients.get('h1').call = async request => {
      if (request.params.id === 'kept') return reply(1);
      started.resolve();
      return pending.promise;
    };
    assert.equal(await read('kept'), urlOf(picture(1)));
    store.accountChanged();
    assert.equal(await pictures.of('h1').attached('kept'), urlOf(picture(1)));
    const late = read('pending');
    await started.promise;
    accountSession.state = next ? { status: 'signedIn', reading: { account: { id: next } } } : { status: 'signedOut' };
    store.accountChanged();
    pending.resolve(reply(2));
    assert.equal(await late, undefined);
    store.clients.clear();
    assert.equal(await read('kept'), undefined, 'previous original is still available offline');
    assert.equal(await read('pending'), undefined);
    assert.equal(await pictures.size(), 0);
    assert.equal(store.newSessionText(), '');
    assert.equal(store.newSessionDraftHost(), undefined);
    assert.deepEqual(store.newTiles, []);
    assert.equal(store.loadDraft(key).text, draft.text);
    assert.deepEqual(store.loadDraft(key).attachments, attachments);
    const cache = pictures.of('h1');
    cache.keepAttached(picture(3), 'image/png', 'next', cache.clearingRevision);
    assert.equal(await coldStart(root, next).pictures.of('h1').attached('next'), urlOf(picture(3)));
  }
});

test('a restored draft opens the original this phone kept', async (t) => {
  const root = await place(t);
  const mac = computer();
  const hosts = { h2: computer(), h1: mac };
  let app = await start(root, hosts);
  const other = await app.attach('h2', picture(2));
  const record = await app.attach('h1', picture(1));
  assert.equal(record.id, other.id);
  app = await start(root, hosts);
  app.pictures.of('h2');
  app.store.activeSessionId = 'h1/s1';
  app.store.attachmentDrafts.set('h1/s1', { hostId: 'h1', items: [{ record }] });
  const item = draftTileToMediaItem({ key: record.id, name: record.name, record, thumb: THUMB });

  const { MediaViewerSheet } = screen('components/MediaViewerSheet.ets', { deviceCache: () => app.store.deviceCache });
  const viewer = open(MediaViewerSheet, {
    hostId: 'h1', items: [item], initialSourceKey: item.sourceKey,
    readDraftImage: (host, id, valid) => app.store.readDraftImage('h1/s1', host, id, valid),
  });
  assert.equal(viewer.slotStateOf(item.sourceKey).dataUrl, THUMB);
  await app.drain();
  assert.deepEqual([viewer.slotStateOf(item.sourceKey).status, viewer.slotStateOf(item.sourceKey).dataUrl],
    ['ready', urlOf(picture(1))]);
  assert.equal(mac.fetched(), 0);
});

test('waiting on the cache queue stays reliable when disk writes and removals are slow', async (t) => {
  const root = await place(t);
  const mac = computer();
  mac.sessions = ['s1', 's2'];
  const delay = () => new Promise((done) => setTimeout(done, 150));
  const slowFiles = {
    ...files,
    write: async (path, bytes) => { await delay(); return files.write(path, bytes); },
    remove: async (path) => { await delay(); return files.remove(path); },
  };
  const app = await start(root, { h1: mac }, undefined, slowFiles);
  await app.send('h1', 's1', picture(8));
  await app.send('h1', 's2', picture(9));
  await app.sessionsNow('h1');
  assert.equal((await app.stored()).length, 2);

  mac.sessions = ['s2'];
  await app.sessionsNow('h1');
  assert.deepEqual(await app.stored(), [hashOf(picture(9))]);
});

test('preview checks the local file, reads only the selected original and retains a thumbnail on refusal', async () => {
  const { MediaViewerSheet } = screen('components/MediaViewerSheet.ets', { deviceCache: () => undefined });
  const reads = [];
  const item = id => draftTileToMediaItem({ key: id, name: id, localUri: 'file://' + id, thumb: THUMB,
    record: { id, type: 'image', name: id } });
  const items = ['local', 'expired', 'refused'].map(item);
  const viewer = new MediaViewerSheet.struct();
  Object.assign(viewer, {
    hostId: 'h1', items, alive: true, currentSourceKey: items[0].sourceKey,
    localImageReadable: async uri => uri === 'file://local',
    readDraftImage: async (host, id) => {
      reads.push([host, id]);
      if (id === 'refused') throw new Error('denied');
      return urlOf(picture(1));
    },
  });
  await viewer.loadActiveAndNeighbors();
  assert.equal(viewer.slotStateOf(items[0].sourceKey).dataUrl, 'file://local');
  assert.deepEqual(reads, []);
  await viewer.loadSlot(items[1]);
  assert.equal(viewer.slotStateOf(items[1].sourceKey).dataUrl, urlOf(picture(1)));
  await viewer.loadSlot(items[2]);
  assert.equal(viewer.slotStateOf(items[2].sourceKey).dataUrl, THUMB);
  assert.deepEqual(reads, [['h1', 'expired'], ['h1', 'refused']]);
});

test('a failed original without a thumbnail is retryable, and closing the viewer discards its late reply', async () => {
  const { MediaViewerSheet } = screen('components/MediaViewerSheet.ets', {
    deviceCache: () => undefined, yuyuMediaPreviewStrings: () => ({ draftImageUnavailable: 'Unavailable' }),
  });
  const item = { sourceKey: 'draft:1', mediaKind: 'image', attachmentId: 'att-1' };
  const viewer = new MediaViewerSheet.struct();
  Object.assign(viewer, { hostId: 'h1', items: [item], alive: true, readDraftImage: async () => undefined });
  await viewer.loadSlot(item);
  assert.deepEqual(viewer.slotStateOf(item.sourceKey), { status: 'error', errorText: 'Unavailable', retryable: true });
  viewer.readDraftImage = async () => urlOf(picture(6));
  await viewer.loadSlot(item, true);
  assert.equal(viewer.slotStateOf(item.sourceKey).dataUrl, urlOf(picture(6)));
  viewer.readDraftImage = async () => { viewer.aboutToDisappear(); return urlOf(picture(7)); };
  await viewer.loadSlot(item, true);
  assert.equal(viewer.slotStateOf(item.sourceKey).dataUrl, undefined);
});

test('an upload finishing during the local check can use the new record without waiting on the expired URI', async () => {
  const { MediaViewerSheet } = screen('components/MediaViewerSheet.ets');
  const viewer = new MediaViewerSheet.struct();
  const tile = { key: 'inflight', name: 'local', localUri: 'file://expired' };
  const pending = draftTileToMediaItem(tile);
  let finish;
  let reads = 0;
  Object.assign(viewer, {
    hostId: 'h1', items: [pending], alive: true, currentSourceKey: pending.sourceKey,
    localImageReadable: () => new Promise(resolve => { finish = resolve; }),
    readDraftImage: async () => { reads++; return urlOf(picture(1)); },
  });
  const first = viewer.loadSlot(pending);
  viewer.items = [draftTileToMediaItem({ ...tile, record: { type: 'image', name: 'local', id: 'ready' } })];
  viewer.localImageReadable = async () => false;
  viewer.onItemsChanged();
  finish(false);
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.equal(viewer.slotStateOf(pending.sourceKey).status, 'ready');
});

test('SessionBlobCache enforces count and data URL length caps by LRU while protecting the active session', () => {
  const cache = new kit.SessionBlobCache(2, 100);
  cache.set('h1/s1:a', 'data:image/png;base64,AAAA', 'h1/s1:');
  cache.set('h1/s2:b', 'data:image/png;base64,BBBB', 'h1/s1:');
  // Adding a third image while h1/s1 is displayed evicts h1/s2:b, never the displayed session.
  let snap = cache.set('h1/s3:c', 'data:image/png;base64,CCCC', 'h1/s1:');
  assert.deepEqual(Object.keys(snap).sort(), ['h1/s1:a', 'h1/s3:c']);
  assert.equal(cache.size, 2);

  // Touching h1/s1:a promotes it ahead of h1/s3:c once the user leaves h1/s1.
  assert.equal(cache.touch('h1/s1:a'), 'data:image/png;base64,AAAA');
  snap = cache.set('h1/s4:d', 'data:image/png;base64,DDDD', 'h1/s4:');
  assert.deepEqual(Object.keys(snap).sort(), ['h1/s1:a', 'h1/s4:d']);

  // Data URL length cap evicts oldest inactive entries even when count is under maxEntries.
  const sized = new kit.SessionBlobCache(10, 40);
  sized.set('h1/s1:big1', 'x'.repeat(30));
  assert.equal(sized.bytes, 30);
  snap = sized.set('h1/s2:big2', 'y'.repeat(30));
  assert.deepEqual(Object.keys(snap), ['h1/s2:big2']);
  assert.equal(sized.bytes, 30);

  // Prefix drop removes only matching session keys and keeps byte totals accurate.
  const dropped = sized.dropPrefix('h1/s2:');
  assert.equal(dropped.changed, true);
  assert.deepEqual(dropped.snapshot, {});
  assert.equal(sized.size, 0);
  assert.equal(sized.bytes, 0);
});

for (const operation of ['clearAll', 'teardown']) {
  test(`picture ${operation} waits for a fetched session blob to finish writing`, async t => {
    const writing = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const events = [];
    const bytes = picture(22, 96);
    const hash = hashOf(bytes);
    const io = {
      ...files,
      async write(path, data) {
        if (path.endsWith('/' + hash)) {
          writing.resolve();
          await resume.promise;
        }
        await files.write(path, data);
        events.push(path.endsWith('/' + hash) ? 'blob' : 'index');
      },
      async remove(path) {
        events.push(path === root ? 'teardown' : 'clearAll');
        await files.remove(path);
      },
    };
    // Run the actual after hook under control of the test, before releasing the write.
    let cleanup;
    const root = await place({ after: fn => { cleanup = fn; } }, io);
    const mac = computer();
    mac.blobs.set(hash, bytes);
    const app = await start(root, { h1: mac }, undefined, io);
    t.after(async () => {
      resume.resolve();
      await app.drain();
      await files.remove(root);
    });
    assert.equal(await app.store.fetchSessionBlobUrl('h1/s1', hash), urlOf(bytes));
    await writing.promise;
    const removing = operation === 'clearAll' ? app.pictures.clearAll() : cleanup();
    resume.resolve();
    await removing;
    await app.drain();
    assert.deepEqual(events, ['blob', 'index', operation]);
    await assert.rejects(stat(operation === 'clearAll' ? join(root, 'pictures') : root), { code: 'ENOENT' });
  });
}

test('AppStore evicts oldest inactive session blobs and reloads evicted pictures on scroll back', async (t) => {
  const root = await place(t);
  const mac = computer();
  mac.sessions = ['s1', 's2', 's3', 's4'];
  const p1 = picture(11, 48);
  const p2 = picture(12, 48);
  const p3 = picture(13, 48);
  const p4 = picture(14, 48);
  const app = await start(root, { h1: mac });
  const { store } = app;
  await app.send('h1', 's1', p1);
  await app.send('h1', 's2', p2);
  await app.send('h1', 's3', p3);
  await app.send('h1', 's4', p4);
  await app.drain();
  mac.blobs.set(hashOf(p2), p2);

  // Cap to 2 entries in memory; s1 is on screen so s2 is evicted first.
  store.sessionBlobCache = new kit.SessionBlobCache(2, 10000);
  store.activeSessionId = 'h1/s1';
  assert.equal(await store.fetchSessionBlobUrl('h1/s1', hashOf(p1)), urlOf(p1));
  assert.equal(await store.fetchSessionBlobUrl('h1/s2', hashOf(p2)), urlOf(p2));
  assert.equal(await store.fetchSessionBlobUrl('h1/s3', hashOf(p3)), urlOf(p3));
  assert.equal(store.sessionBlobUrl('h1/s1', hashOf(p1)), urlOf(p1));
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(p2)), undefined);
  assert.equal(store.sessionBlobUrl('h1/s3', hashOf(p3)), urlOf(p3));

  // Scrolling back to s2 reloads from local disk cache (zero host RPC) and shows the image.
  store.activeSessionId = 'h1/s2';
  const { ThreadEntryView } = screen('components/ThreadEntryView.ets');
  const openRow = () => open(ThreadEntryView, {
    row: { id: 'u2', work: false, entries: [{ id: 'u2', kind: 'user', imageBlobs: [{ hash: hashOf(p2), mimeType: 'image/png', thumb: THUMB }] }] },
    sessionId: 'h1/s2', strings: { language: 'en' }, palette,
    blobUrls: store.sessionBlobsByKey, blobsRevision: store.sessionBlobsRevision,
    onEnsureBlob: (hash) => store.ensureSessionBlob('h1/s2', hash),
  });
  const fromDisk = openRow();
  await store.fetchSessionBlobUrl('h1/s2', hashOf(p2));
  fromDisk.blobUrls = store.sessionBlobsByKey;
  fromDisk.blobsRevision = store.sessionBlobsRevision;
  assert.ok(textOn(fromDisk).includes(urlOf(p2)));
  assert.equal(mac.fetched(), 0);

  // When not on local disk either, evicting and scrolling back fetches from the computer instead of leaving a blank tile.
  await app.pictures.clearAll();
  store.activeSessionId = 'h1/s4';
  assert.equal(await store.fetchSessionBlobUrl('h1/s4', hashOf(p4)), urlOf(p4));
  assert.equal(await store.fetchSessionBlobUrl('h1/s3', hashOf(p3)), urlOf(p3));
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(p2)), undefined);

  const fetchesBeforeRevisit = mac.fetched();
  store.activeSessionId = 'h1/s2';
  const fromHost = openRow();
  await store.fetchSessionBlobUrl('h1/s2', hashOf(p2));
  fromHost.blobUrls = store.sessionBlobsByKey;
  fromHost.blobsRevision = store.sessionBlobsRevision;
  assert.ok(textOn(fromHost).includes(urlOf(p2)));
  assert.equal(mac.fetched(), fetchesBeforeRevisit + 1);

  // Byte cap evicts older inactive session images when total data URL length exceeds the limit.
  const big1 = picture(21, 96);
  const big2 = picture(22, 96);
  mac.blobs.set(hashOf(big1), big1);
  mac.blobs.set(hashOf(big2), big2);
  store.sessionBlobCache = new kit.SessionBlobCache(10, urlOf(big1).length + 10);
  store.sessionBlobsByKey = {};
  store.activeSessionId = null;
  assert.equal(await store.fetchSessionBlobUrl('h1/s1', hashOf(big1)), urlOf(big1));
  assert.equal(await store.fetchSessionBlobUrl('h1/s2', hashOf(big2)), urlOf(big2));
  assert.equal(store.sessionBlobUrl('h1/s1', hashOf(big1)), undefined);
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(big2)), urlOf(big2));
});

test('deleting a session clears its in-memory blobs and ignores in-flight blob replies', async (t) => {
  const root = await place(t);
  const mac = computer();
  mac.sessions = ['s1', 's2'];
  const p1 = picture(31, 48);
  const p2 = picture(32, 48);
  const p3 = picture(33, 48);
  mac.blobs.set(hashOf(p1), p1);
  mac.blobs.set(hashOf(p2), p2);
  mac.blobs.set(hashOf(p3), p3);
  const app = await start(root, { h1: mac });
  const { store } = app;

  assert.equal(await store.fetchSessionBlobUrl('h1/s1', hashOf(p1)), urlOf(p1));
  assert.equal(await store.fetchSessionBlobUrl('h1/s2', hashOf(p2)), urlOf(p2));
  assert.equal(await store.deleteSession('h1/s1'), true);
  assert.equal(store.sessionBlobUrl('h1/s1', hashOf(p1)), undefined);
  assert.equal(store.sessionBlobsByKey[`h1/s1:${hashOf(p1)}`], undefined);
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(p2)), urlOf(p2));

  // A blob reply arriving after its session is deleted must not repopulate memory.
  const { arrived, release } = mac.holdBlob();
  const inFlight = store.fetchSessionBlobUrl('h1/s2', hashOf(p3));
  await arrived;
  assert.equal(await store.deleteSession('h1/s2'), true);
  release();
  await inFlight;
  await app.drain();
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(p2)), undefined);
  assert.equal(store.sessionBlobUrl('h1/s2', hashOf(p3)), undefined);
});
