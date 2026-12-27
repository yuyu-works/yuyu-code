import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as inlineMath from '../main/ets/state/InlineMathCache.ts';
import * as hostSessions from '../main/ets/state/HostSessions.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { botAsksText } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { resolvePlanOptionLabel } from '../main/ets/yuyu/YuyuServerCopy.ts';

const url = 'yuyu://artifact/art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3/frame/prototype';
const markdown = '[See prototype](' + url + ')';
const parts = {
  ...kit, ...inlineMath, ...hostSessions, PendingActionTracker, inlineMathStore: { ensureStorageInitialized() {} },
  $r: name => name, LengthMetrics: { vp: value => value }, ANSWER_WAIT_OPACITY: 0.5, resolvePlanOptionLabel,
  ...load('theme/Typography.ets'), ...load('theme/Palette.ets', kit), showsAskedAccess: () => false,
};
for (const file of ['theme/Strings', 'theme/RequestStrings', 'theme/ArtifactStrings', 'theme/BotV2Strings',
  'components/MarkdownText', 'components/RequestCardParts', 'components/PlanApprovalCard',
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

function planEntry(step = 'step') {
  const options = [
    { optionId: 'one', kind: 'allow_once', label: 'First mode' },
    { optionId: 'two', kind: 'allow_once', label: 'Second mode' },
    { optionId: 'feedback', kind: 'reject_once', takesNote: true, label: 'Keep planning' },
  ];
  const permission = { requestId: 'plan', title: 'Plan', summary: '', options, plan: { markdown } };
  const botWorkRequest = { id: 'ask', workSessionTitle: 'Design', workSessionId: 'work', workHostId: 'worker',
    permission, step: { id: step, kind: 'permission', permission }, locations: [] };
  return { id: 'ask', kind: 'bot_work_request', botWorkRequest };
}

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

function requestPanel(entry) {
  let viewer;
  const scope = { ...parts, botAsksText, GenUiCard: interactiveCard(),
    ArtifactViewerPage: props => { viewer = props; } };
  for (const file of ['theme/ProjectStrings', 'theme/BotStrings', 'components/RequestCopy',
    'components/ArtifactLinkHosts', 'components/RequestSheet']) Object.assign(scope, load(file + '.ets', scope));
  const [request] = kit.waitingOpenRequests([entry]);
  const item = { id: 'need', title: 'Design', sessionId: 'chat/bot', hostId: 'chat', hostName: 'Chat',
    hostOnline: true, projectName: 'Design', askedAt: 0, request };
  const links = [];
  const saves = [];
  const dropped = [];
  const store = {
    textSizeIndex: 2, isHostConnected: () => true, pendingAsksBySession: {}, refreshPendingAsks() {},
    globalNeedItems: () => [item], workflowOwner: () => 'owner',
    genUiSaveState: async (...args) => { saves.push(args); },
    openArtifactLink: (raw, host, show) => links.push({ raw, host, show }),
    dropArtifactLink: id => dropped.push(id),
  };
  // Redraw without the cards if the parent dismisses the panel, just as Index does.
  let visible = true;
  const page = open(scope.RequestSheet, {
    ...ui, store, onDismiss: () => { visible = false; }, onOpenArtifactLink: store.openArtifactLink,
    build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
  });
  function follow(whileOpen) {
    link(page).press();
    textOn(page);
    const { host, show } = links.at(-1);
    if (show) {
      show({ hostId: host, id: 'preview' }, false, 'frame/prototype');
      textOn(page);
      assert.deepEqual([viewer.art.hostId, viewer.initialPlace, viewer.openLatest], [host, 'frame/prototype', true]);
      whileOpen?.();
      viewer.onClose();
    }
    visible = true;
    textOn(page);
  }
  return { page, item, store, links, saves, dropped, follow, scope, viewer: () => viewer };
}

test('the request sheet keeps plan feedback and mode while previewing a work link', () => {
  const f = requestPanel(planEntry());
  controls(f.page).find(c => c.label.includes('Second mode')).press();
  all(f.page, 'TextArea')[0].onChange[0]('Check the layout');
  f.follow();
  const plan = mountedComponent(f.page, parts.PlanApprovalCard);
  assert.deepEqual([plan.feedbackText, plan.selectedOptionId], ['Check the layout', 'two']);
  assert.deepEqual([f.links[0].raw, f.links[0].host], [url, 'worker']);
  [f.item.request] = kit.waitingOpenRequests([planEntry('another-step')]);
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard).feedbackText, '');
});

test('a late or unavailable plan link leaves the current request alone', () => {
  const f = requestPanel(planEntry());
  all(f.page, 'TextArea')[0].onChange[0]('Review first');
  link(f.page).press();
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard)?.feedbackText, 'Review first');
  f.store.workflowOwner = () => 'other owner';
  f.links[0].show({ hostId: 'worker', id: 'late' }, false, '');
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard).feedbackText, '');
  assert.equal(f.viewer(), undefined);
  link(f.page).press();
  f.page.aboutToDisappear();
  assert.deepEqual(f.dropped, [2]);
});

test('the request sheet saves the last form edit on its original session while previewing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const genUi = { id: 'form', title: 'Choose', status: 'waiting', stateJson: '{}', mode: 'spec',
    specBody: [{ type: 'input', bind: 'user' }, { type: 'markdown', text: markdown }] };
  const f = requestPanel({ id: 'entry', kind: 'genui', genUi });
  const change = all(f.page, 'TextInput')[0].onChange[0];
  change('first');
  change('latest');
  f.follow(() => {
    f.store.pendingAsksBySession = { 'chat/bot': { loading: true, requests: [f.item.request] } };
    textOn(f.page);
    t.mock.timers.tick(350);
  });
  t.mock.timers.tick(400);
  assert.deepEqual(f.saves, [['chat/bot', 'form', { user: 'latest' }]]);
  assert.equal(f.links[0].host, 'chat');
  assert.deepEqual(JSON.parse(mountedComponent(f.page, f.scope.GenUiCard).stateJson), { user: 'latest' });
  f.item.sessionId = 'chat/other';
  assert.equal(mountedComponent(f.page, f.scope.GenUiCard).stateJson, '{}');
  all(f.page, 'TextInput')[0].onChange[0]('other input');
  [f.item.request] = kit.waitingOpenRequests([{ id: 'entry', kind: 'genui', genUi: { ...genUi, id: 'next' } }]);
  assert.equal(mountedComponent(f.page, f.scope.GenUiCard).stateJson, '{}');
  t.mock.timers.tick(400);
  assert.equal(f.saves.length, 1);
});

test('session document links follow the deliverable source, falling back to the chat computer', () => {
  let viewer;
  const { artifactOfDeliverable } = load('components/BotDeliverableList.ets', parts);
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    ...parts, ArtifactViewerPage: props => { viewer = props; },
  });
  const links = [];
  const store = { botTargetsByHost: {}, hostById: name => ({ name }),
    openArtifactLink: (raw, host) => links.push([raw, host]) };
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    ...ui, store, getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
  });
  for (const hostId of ['worker', 'chat']) {
    const art = artifactOfDeliverable(store, 'chat', {
      hostId, artifactId: 'document', artifactType: 'document', title: 'Design', version: 1,
    }, 'chat/bot');
    page.openArtifactViewer(art);
    page.ActiveSheet();
    assert.equal(viewer.art.hostId, 'chat');
    viewer.onOpenArtifactLink(url);
  }
  assert.deepEqual(links, [[url, 'worker'], [url, 'chat']]);
});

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
