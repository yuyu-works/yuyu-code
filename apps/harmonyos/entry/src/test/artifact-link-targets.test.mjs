import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as inlineMath from '../main/ets/state/InlineMathCache.ts';
import * as hostSessions from '../main/ets/state/HostSessions.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

const url = 'yuyu://artifact/art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3/frame/prototype';
const markdown = '[See prototype](' + url + ')';
const parts = {
  ...kit, ...inlineMath, ...hostSessions, PendingActionTracker, inlineMathStore: { ensureStorageInitialized() {} },
  $r: name => name, LengthMetrics: { vp: value => value }, ANSWER_WAIT_OPACITY: 0.5,
  ...load('theme/Typography.ets'), ...load('theme/Palette.ets', kit), showsAskedAccess: () => false,
};
for (const file of ['theme/Strings', 'theme/RequestStrings', 'theme/ArtifactStrings', 'theme/BotV2Strings',
  'components/MarkdownText', 'components/PlanApprovalCard',
  'components/BotThreadCardsV2', 'components/ThreadEntryView']) {
  Object.assign(parts, load(file + '.ets', parts));
}
const ui = { palette: parts.LIGHT_PALETTE, strings: parts.stringsFor('en') };
const link = page => controls(page).find(c => c.label.includes('See prototype'));

test('an artifact without an opener stays selectable text with no link decoration or tap', () => {
  const page = open(parts.MarkdownText, { ...ui, blocks: kit.parseMarkdown(markdown) });
  assert.match(textOn(page), /See prototype/);
  assert.equal(link(page), undefined);
  assert.equal(all(page, 'SymbolSpan').length, 0);
  assert.ok(all(page, 'Span').every(span => span.decoration?.[0].type !== 'TextDecorationType.Underline'));
});

function thread(entry, onOpenArtifactLink) {
  const store = { textSizeIndex: 2, isHostConnected: () => true };
  return open(parts.StoreThreadEntryView, { ...ui, store, sessionId: 'chat/bot', hostId: 'chat',
    row: { entries: [entry] }, onOpenArtifactLink });
}

test('a Bot work plan opens its link on the work computer, with the chat computer as the local default', () => {
  const permission = { requestId: 'plan', title: 'Plan', summary: '', options: [], plan: { markdown } };
  const calls = [];
  for (const workHostId of ['worker', undefined]) {
    const botWorkRequest = { id: 'ask', workSessionTitle: 'Design', workSessionId: 'work', workHostId,
      permission, step: { kind: 'permission', permission }, locations: [] };
    const page = thread({ kind: 'bot_work_request', botWorkRequest }, (...args) => calls.push(args));
    link(page).press();
  }
  assert.deepEqual(calls, [[url, 'worker'], [url, 'chat']]);
});

test('the request sheet dismisses before following a work plan on its remote computer', () => {
  const { RequestSheet } = load('components/RequestSheet.ets', parts);
  const permission = { requestId: 'plan', title: 'Plan', summary: '', options: [], plan: { markdown } };
  const botWorkRequest = { id: 'ask', workSessionTitle: 'Design', workSessionId: 'work', workHostId: 'worker',
    permission, step: { id: 'step', kind: 'permission', permission }, locations: [] };
  const [request] = kit.waitingOpenRequests([{ id: 'ask', kind: 'bot_work_request', botWorkRequest }]);
  const item = { id: 'need', sessionId: 'chat/bot', hostId: 'chat', hostOnline: true, request };
  const calls = [];
  const page = Object.assign(new RequestSheet.struct(), {
    ...ui, store: { textSizeIndex: 2, isHostConnected: () => true },
    onDismiss: () => calls.push('close'), onOpenArtifactLink: (...args) => calls.push(args),
    build() { this.ResolvedRequestBody(item, request); },
  });
  link(page).press();
  assert.deepEqual(calls, ['close', [url, 'worker']]);
});

function interactiveCard() {
  // The page loader collects top-level declarations, including these names inside the web script string.
  const embedded = ['send', 'flush', 'measure'].filter(name => !(name in globalThis));
  try {
    for (const name of embedded) globalThis[name] = undefined;
    return load('components/WorkflowGenUiCards.ets', { ...parts, webview: { WebviewController: class {} } }).GenUiCard;
  } finally {
    for (const name of embedded) delete globalThis[name];
  }
}

test('both a card markdown node and its fallback open links on the original session computer', () => {
  const links = [];
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, GenUiCard: interactiveCard() });
  for (const body of [{ specBody: [{ type: 'markdown', text: markdown }] }, { fallbackMarkdown: markdown }]) {
    const genUi = { id: 'form', title: 'Choose', status: 'waiting', stateJson: '{}', mode: 'spec', ...body };
    const page = open(StoreThreadEntryView, { ...ui, hostId: 'mac', row: { entries: [{ kind: 'genui', genUi }] },
      onOpenArtifactLink: (...args) => links.push(args) });
    link(page).press();
  }
  assert.deepEqual(links, [[url, 'mac'], [url, 'mac']]);
});

function previews() {
  let viewer;
  const links = [];
  const dropped = [];
  const store = {
    textSizeIndex: 2, selectedHostId: 'other', deletedArtifacts: [],
    openArtifactLink: (raw, host, show) => links.push({ raw, host, show }),
    dropArtifactLink: id => dropped.push(id),
  };
  const scope = { ...parts, ArtifactViewerPage: props => { viewer = props; } };
  Object.assign(scope, load('components/ArtifactLinkHosts.ets', scope));
  const { RecentlyDeletedArtifactsPage } = load('pages/RecentlyDeletedArtifactsPage.ets', scope);
  const selected = { hostId: 'mac', id: 'deleted' };
  const trash = open(RecentlyDeletedArtifactsPage, { ...ui, store, selected, viewerOpen: true });
  const body = hostId => open(scope.HostMarkdownText, { ...ui, store, hostId, blocks: kit.parseMarkdown(markdown) });
  return { trash, links, dropped, body, viewer: () => viewer };
}

test('a deleted document opens a linked live artifact at its own place on the same computer', () => {
  const f = previews();
  textOn(f.trash);
  assert.equal(f.viewer().inTrash, true);
  f.viewer().onOpenArtifactLink(url);
  assert.deepEqual([f.links[0].host, f.links[0].raw], ['mac', url]);
  const art = { hostId: 'mac', id: 'linked' };
  f.links[0].show(art, false, 'frame/prototype');
  textOn(f.trash);
  const { art: opened, inTrash, initialPlace, openLatest } = f.viewer();
  assert.deepEqual([opened, inTrash, initialPlace, openLatest], [art, false, 'frame/prototype', true]);
});

test('standalone previews use their own computer, cancel on exit and leave unscoped text plain', () => {
  const f = previews();
  assert.equal(link(f.body('')), undefined);
  const page = f.body('work');
  link(page).press();
  assert.deepEqual([f.links[0].host, f.links[0].raw], ['work', url]);
  const art = { hostId: 'work', id: 'target' };
  f.links[0].show(art, true, 'frame/prototype');
  textOn(page);
  assert.deepEqual([f.viewer().art, f.viewer().initialPlace, f.viewer().inTrash], [art, 'frame/prototype', true]);
  f.viewer().onClose();
  link(page).press();
  page.aboutToDisappear();
  assert.deepEqual(f.dropped, [2]);
});

function embeddedDock(t, entry, callbacks = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scope = { ...parts };
  for (const file of ['theme/SessionStrings', 'theme/BotStrings', 'components/RequestCopy',
    'components/DecisionCards', 'components/ArtifactLinkHosts']) {
    Object.assign(scope, load(file + '.ets', scope));
  }
  let comparison;
  const { RequestDock } = load('components/RequestDock.ets', {
    ...scope, DecisionCompareSheet: props => { comparison = props; },
  });
  const events = [];
  const store = { textSizeIndex: 2, openArtifactLink: (raw, host) => events.push([raw, host]) };
  const page = open(RequestDock, {
    ...ui, store, hostId: 'mac', sessionId: 'mac/child', inSheet: true, hideReplyInstead: true,
    requests: kit.waitingOpenRequests([entry]), check: id => events.push(['check', id]),
    onAnswered: () => events.push('answered'), ...callbacks,
  });
  t.after(() => page.aboutToDisappear());
  textOn(page);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  function compare() {
    const cover = all(page, 'DecisionDock').find(node => node.bindContentCover?.[0])?.bindContentCover;
    assert.ok(cover, 'Compare should present the decision sheet');
    cover[1].call(page);
    return comparison;
  }
  return { page, events, compare };
}

function choice() {
  const decision = { id: 'choice', title: 'Pick a design', status: 'waiting', blocking: true, compare: 'side',
    options: ['First', 'Second'].map(label => ({ id: label.toLowerCase(), label, summary: '',
      preview: { kind: 'image', blob: label } })) };
  return { id: decision.id, kind: 'decision', decision };
}

test('an embedded request compares the selected child preview with its original answer guard', t => {
  const entry = choice();
  const { page, events, compare } = embeddedDock(t, entry);
  controls(page).find(c => c.label.includes('Second')).press();
  controls(page).find(c => c.label.includes('Compare')).press();
  const sheet = compare();
  assert.deepEqual([sheet.hostId, sheet.fullSessionId, sheet.entry, sheet.initialOptionId],
    ['mac', 'mac/child', entry.decision, 'second']);
  assert.deepEqual(events, []);
  sheet.check('choice');
  assert.throws(() => sheet.check('other'), kit.AnswerNotShown);
  page.sessionId = 'mac/another';
  assert.throws(() => sheet.check('choice'), kit.AnswerNotShown);
  page.sessionId = 'mac/child';
  const changed = choice();
  changed.decision.options.pop();
  page.requests = kit.waitingOpenRequests([changed]);
  assert.throws(() => sheet.check('choice'), kit.AnswerNotShown);
  assert.ok(!all(page, 'DecisionDock').some(node => node.bindContentCover?.[0]));
  page.requests = kit.waitingOpenRequests([entry]);
  controls(page).find(c => c.label.includes('Compare')).press();
  compare().onAnswered();
  assert.deepEqual(events, [['check', 'choice'], 'answered']);
  assert.ok(!all(page, 'DecisionDock').some(node => node.bindContentCover?.[0]));
});

test('a parent that owns the comparison still receives the selected decision once', t => {
  const entry = choice();
  const calls = [];
  const { page } = embeddedDock(t, entry, { onOpenDecisionCompare: (...args) => calls.push(args) });
  controls(page).find(c => c.label.includes('Compare')).press();
  assert.deepEqual(calls, [[entry.decision, 'first']]);
  assert.ok(!all(page, 'DecisionDock').some(node => node.bindContentCover?.[0]));
});

test('an embedded plan without a parent link handler opens on the child computer', t => {
  const { page, events } = embeddedDock(t, { id: 'ask', kind: 'permission', permission: {
    requestId: 'plan', title: 'Plan', summary: '', options: [], plan: { markdown },
  } });
  assert.ok(link(page), 'the embedded plan should offer its artifact link');
  link(page).press();
  assert.deepEqual(events, [[url, 'mac']]);
});
