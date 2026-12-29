import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { resolveRevisionTarget } from '../main/ets/state/ArtifactRevision.ts';
import { personalAgentCopy, revisionPrompt } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';

const chat = (id, sessionId) => ({ id, sessionId, archived: false, kind: id === 'main' ? 'main' : 'user' });
const writer = { id: 'writer', hostId: 'h1', defaultChatId: 'main', mainSessionId: 'first',
  chats: [chat('main', 'first'), chat('design', 'side')] };
const assistant = { id: 'assistant', hostId: 'h1', mainSessionId: 'home',
  chats: [chat('main', 'home'), chat('review', 'review-session')] };
const art = { hostId: 'h1', id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3', title: 'Plan', sessionId: 'side', version: 2, kind: 'document' };
const session = (id, origin = 'user', bot, hostId = 'h1') => ({ id: hostId + '/' + id, hostId, origin, bot });
const botSession = (id, botId = 'writer') => session(id, 'bot_main', { role: 'main', botId });
const parts = { ...kit, IOS_PARITY_UI: false, PersistentStorage: { persistProp() {} }, resolveRevisionTarget, personalAgentCopy, revisionPrompt, webview: { WebviewController: class {} },
  util: { generateRandomUUID: () => 'abcdefgh' } };
const { ArtifactViewerPage } = load('pages/ArtifactViewerPage.ets', parts);

function controller(name, props, file = 'pages/' + name) {
  const page = load(file + '.ets', parts)[name];
  return Object.assign(Object.create(page.struct.prototype), props);
}

function setup() {
  const app = openApp(new Map(), { dismissAppToast() {} });
  const { store } = app;
  store.bots = structuredClone([writer, assistant]);
  store.personalBotIdByHost = { h1: assistant.id };
  store.botSessions = [botSession('first'), botSession('side'), botSession('home', 'assistant'),
    botSession('review-session', 'assistant')];
  store.sessions = [session('plain')];
  store.artifacts = [{ ...art }];
  const index = controller('Index', { store, navStack: [], nextRouteId: () => 1, isSplitLayout: () => false });
  const viewer = Object.assign(new ArtifactViewerPage.struct(), {
    onRevise: (target, prompt) => index.reviseArtifact(target, prompt),
    store, art: { ...art }, loading: false, shownVersion: 2, associatedBotId: 'writer',
  });
  return { ...app, viewer, index };
}

test('the artifact belongs to the second chat even when the main chat is the default', () => {
  const { viewer, store } = setup();
  assert.deepEqual(viewer.revisionTarget(), side);
  const prompt = revisionPrompt('Plan', 'en');
  viewer.revise();
  assert.equal(store.draftText('h1/side'), prompt);
  assert.equal(store.draftText('h1/first'), '');
});

test('no creator never means the personal assistant', () => {
  const { viewer, store } = setup();
  store.artifacts = [];
  viewer.associatedBotId = '';
  viewer.art = { ...art, sessionId: 'missing' };
  assert.equal(viewer.revisionTarget(), undefined);
});

function work(store, origin = 'bot_work') {
  const item = session('job', origin, { role: 'work', botId: 'writer', requestId: 'req' });
  store.botSessions.push(item);
  store.botRequests = [{ id: 'req', hostId: 'h1', botId: 'writer', sessionId: 'job',
    source: { kind: 'main', sessionId: 'side' } }];
  return item;
}

const side = { hostId: 'h1', sessionId: 'h1/side', botId: 'writer', chatId: 'design' };

test('a main chat, an ordinary session and a writable child each keep their own composer', () => {
  const { store } = setup();
  assert.deepEqual(resolveRevisionTarget(store, 'h1', 'first'),
    { hostId: 'h1', sessionId: 'h1/first', botId: 'writer', chatId: 'main' });
  assert.deepEqual(resolveRevisionTarget(store, 'h1', 'plain'), { hostId: 'h1', sessionId: 'h1/plain' });
  const writable = work(store, 'user');
  writable.parentId = 'side';
  assert.deepEqual(resolveRevisionTarget(store, 'h1', 'job'), { hostId: 'h1', sessionId: 'h1/job' });
});

test('read-only work must identify its exact dispatch chat', () => {
  const { store } = setup();
  work(store);
  const req = store.botRequests[0];
  const target = () => resolveRevisionTarget(store, 'h1', 'job');
  assert.deepEqual(target(), side);
  req.source = { kind: 'main', chatId: 'design' };
  assert.deepEqual(target(), side);
  req.source.sessionId = 'first';
  assert.equal(target(), undefined);
  req.source = { kind: 'main' };
  assert.equal(target(), undefined);
  req.source = { kind: 'main', sessionId: 'side' };
  req.sessionId = 'different';
  assert.equal(target(), undefined);
  req.sessionId = 'job';
  req.targetHostId = 'another';
  assert.equal(target(), undefined);
  req.targetHostId = null;
  req.archivedAt = 100;
  assert.equal(target(), undefined);
  store.botRequests = [];
  assert.equal(target(), undefined);
});

test('only the exact personal result chat can receive an assistant result', () => {
  const { store } = setup();
  const target = () => resolveRevisionTarget(store, 'h1', 'review-session', true);
  assert.deepEqual(target(), { hostId: 'h1', sessionId: 'h1/review-session', botId: 'assistant', chatId: 'review' });
  assert.equal(resolveRevisionTarget(store, 'h1', 'side', true), undefined);
  assert.equal(resolveRevisionTarget(store, 'h1', '', true), undefined);
  store.personalBotIdByHost = {};
  assert.equal(target(), undefined);
});

test('computer identity is part of the lookup and ambiguous or unavailable targets disappear', () => {
  const { store } = setup();
  store.hosts.push({ id: 'h2', signal: 'connected' });
  store.sessions.push(session('side', 'user', undefined, 'h2'));
  assert.deepEqual(resolveRevisionTarget(store, 'h2', 'side'), { hostId: 'h2', sessionId: 'h2/side' });
  assert.deepEqual(resolveRevisionTarget(store, 'h1', 'side'), side);
  assert.equal(resolveRevisionTarget(store, '', 'side'), undefined);
  assert.equal(resolveRevisionTarget(store, 'h2', 'h1/side'), undefined);
  const target = () => resolveRevisionTarget(store, 'h1', 'side');
  store.threads['h1/side'] = { heldOutside: true };
  assert.equal(target(), undefined);
  store.threads = {};
  store.bots[0].chats[1].archived = true;
  assert.equal(target(), undefined);
  store.bots[0].chats[1].archived = false;
  store.botSessions[1].archivedAt = 1;
  assert.equal(target(), undefined);
  store.botSessions.splice(1, 1);
  assert.equal(target(), undefined);
  store.hosts[1].signal = 'offline';
  assert.equal(resolveRevisionTarget(store, 'h2', 'side'), undefined);
});


function detailFor(store, index) {
  return controller('SessionDetailPage', {
    store, sessionId: 'h1/first', getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
    onOpenBotChat: (...args) => index.openBotChat(...args),
    onOpenSession: id => index.openSessionInStack(id),
  });
}

for (const entry of ['link', 'card', 'library', 'search']) {
  test(entry + ' opens the same chat, prepends once and leaves attachments untouched', async () => {
    const { viewer, index, store, calls } = setup();
    const detail = detailFor(store, index);
    const original = { text: '  keep this\n', attachmentHost: 'h1',
      attachments: [{ id: 'att-1', name: 'plan.png', type: 'image' }] };
    store.updateDraft('h1/side', original);
    store.setDraft('h1/first', 'Other chat');
    store.activeSessionId = 'h1/first';
    const open = a => index.openArtifactViewer(a);
    if (entry === 'link' || entry === 'card') {
      if (entry === 'link') {
        detail.openArtifactLink('kettu://artifact/' + art.id);
        await new Promise(setImmediate);
      } else {
        const card = controller('ThreadArtifactCard', {
          store, hostId: 'h1', entry: { artifactId: art.id },
        }, 'components/ThreadRichCards');
        detail.openArtifactViewer(card.synthSummary());
      }
      assert.equal(detail.sheetOpen, true);
      viewer.art = detail.viewingArtifact;
      viewer.onRevise = (target, prompt) => detail.reviseArtifact(target, prompt);
    } else {
      if (entry === 'library') {
        controller('ArtifactsTabView', { store, opened: {}, onOpenArtifact: open }).open(store.artifacts[0]);
      } else {
        controller('GlobalSearchPage', { store, query: '', editor: { stopEditing() {} }, onOpenArtifact: open })
          .openArtifact(store.artifacts[0]);
      }
      viewer.art = index.navStack.at(-1).artifact;
    }
    assert.equal(viewer.art.sessionId, 'side');
    assert.deepEqual(viewer.revisionTarget(), side);
    viewer.revise();
    const route = index.navStack.at(-1);
    assert.deepEqual([route.kind, route.hostId, route.botId, route.chatId], ['bot_chat', 'h1', 'writer', 'design']);
    index.openArtifactViewer(art);
    viewer.onRevise = (target, prompt) => index.reviseArtifact(target, prompt);
    viewer.revise();
    const draft = store.loadDraft('h1/side');
    assert.equal(draft.text, revisionPrompt('Plan', 'en') + '\n\n' + original.text);
    assert.deepEqual(draft.attachments, original.attachments);
    assert.equal(draft.attachmentHost, 'h1');
    assert.equal(store.draftText('h1/first'), 'Other chat');
    assert.deepEqual(calls, []);
  });
}

test('a tap after removal, a disconnected host or a trashed version cannot open or edit anything', () => {
  const { store, viewer, index, calls } = setup();
  for (const [key, value] of Object.entries({ loading: true, inTrash: true, sourceOffline: true,
    errorText: 'unreadable', shownVersion: 0 })) {
    const was = viewer[key];
    viewer[key] = value;
    assert.equal(viewer.revisionTarget(), undefined);
    viewer.revise();
    viewer[key] = was;
  }
  store.deletedArtifacts = [art];
  assert.equal(viewer.revisionTarget(), undefined);
  store.deletedArtifacts = [];
  assert.deepEqual(viewer.revisionTarget(), side);
  store.bots[0].chats.pop();
  viewer.revise();
  assert.equal(viewer.revisionTarget(), undefined);
  assert.equal(viewer.forwardBotId(), 'writer');
  assert.deepEqual(index.navStack, []);
  assert.deepEqual(calls, []);
  for (const id of ['side', 'first', 'home']) assert.equal(store.draftText('h1/' + id), '');
});

test('a result card and its viewer keep the parent chat, but an unrelated proxy never borrows it', () => {
  const { store, viewer, index } = setup();
  const card = controller('PersonalAgentResultCard', {
    store, hostId: 'h1', parentSessionId: 'h1/review-session', result: { title: 'Quote', failed: false },
    onAskToRevise: (target, prompt) => index.reviseArtifact(target, prompt), lang: 'en',
  }, 'components/PersonalAgentCards');
  viewer.art = { ...art, sessionId: 'review-session', deliverableSessionId: 'review-session',
    deliverableSourceHostId: 'remote' };
  assert.equal(viewer.revisionTarget(), undefined);
  viewer.resultSessionId = card.parentSessionId;
  assert.deepEqual(viewer.revisionTarget(), card.revisionTarget());
  card.revise();
  assert.equal(index.navStack.at(-1).chatId, 'review');
  assert.equal(store.draftText(card.parentSessionId), revisionPrompt('Quote', 'en'));
  store.bots[1].chats[1].archived = true;
  viewer.revise();
  card.revise();
  assert.equal(index.navStack.length, 1);
  assert.equal(store.draftText('h1/home'), '');
});

test('revision of an ordinary session opens exactly that session without sending', () => {
  const { store, viewer, index, calls } = setup();
  store.artifacts[0].sessionId = 'plain';
  viewer.art = store.artifacts[0];
  const opened = [];
  store.openSession = id => opened.push(id);
  viewer.revise();
  assert.deepEqual(opened, ['h1/plain']);
  assert.equal(index.navStack.at(-1).sessionId, 'h1/plain');
  assert.equal(store.draftText('h1/plain'), revisionPrompt('Plan', 'en'));
  assert.deepEqual(calls, []);
});

test('a remote dispatch requires a unique home computer, request and source session', () => {
  const { store } = setup();
  const job = work(store);
  job.hostId = 'worker';
  job.id = 'worker/job';
  job.bot.homeHostId = 'home-device';
  store.hosts.push({ id: 'worker', signal: 'connected' });
  store.botRequests[0].targetHostId = 'worker';
  const target = () => resolveRevisionTarget(store, 'worker', 'job');
  assert.deepEqual(target(), side);
  store.botRequests.push({ ...store.botRequests[0], hostId: 'h2' });
  assert.equal(target(), undefined);
  store.botRequests.pop();
  store.botRequests[0].source.hostId = 'other';
  assert.equal(target(), undefined);
  store.botRequests[0].source.hostId = 'h1';
  store.hosts[0].signal = 'offline';
  assert.equal(target(), undefined);
});

test('an unavailable composer or a removed Bot never falls back to another chat', () => {
  const { store, viewer, index } = setup();
  assert.deepEqual(viewer.revisionTarget(), side);
  for (const thread of [{ status: 'auth_required' }, { origin: 'subagent' }, { heldOutside: true }]) {
    store.threads['h1/side'] = thread;
    assert.equal(viewer.revisionTarget(), undefined);
    viewer.revise();
  }
  store.threads = {};
  store.personalAgentSupportedByHost.h1 = false;
  viewer.revise();
  store.personalAgentSupportedByHost.h1 = true;
  store.bots.shift();
  viewer.revise();
  assert.equal(viewer.revisionTarget(), undefined);
  assert.deepEqual(index.navStack, []);
  assert.equal(store.draftText('h1/side'), '');
  assert.equal(store.draftText('h1/home'), '');
});
