import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as inlineMath from '../main/ets/state/InlineMathCache.ts';
import * as hostSessions from '../main/ets/state/HostSessions.ts';
import * as requests from '../main/ets/state/RequestStore.ts';
import { openApp } from './app-store.mjs';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import * as linkText from '../main/ets/yuyu/YuyuArtifactLinkText.ts';
import * as requestFeedback from '../main/ets/state/RequestAnswerFeedback.ts';
import * as decisionNote from '../main/ets/state/OverviewDecisionNote.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { botAsksText } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { resolvePlanOptionLabel, rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { needCardIdentity } from '../main/ets/yuyu/parity/YuyuNeedModel.ts';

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

function interactiveCard(overrides = {}) {
  kit.clearAllGenUiDrafts();
  // The page loader collects top-level declarations, including these names inside the web script string.
  const embedded = ['send', 'flush', 'measure'].filter(name => !(name in globalThis));
  try {
    for (const name of embedded) globalThis[name] = undefined;
    return load('components/WorkflowGenUiCards.ets', {
      ...parts,
      showAppToast() {},
      pendingErrorMessage,
      yuyuUiCopy,
      webview: { WebviewController: class {} },
      ...overrides,
    }).GenUiCard;
  } finally {
    for (const name of embedded) delete globalThis[name];
  }
}

function requestPanel(t, entry) {
  let viewer;
  const scope = { ...parts, ...requests, botAsksText, yuyuUiCopy, GenUiCard: interactiveCard(),
    ArtifactViewerPage: props => { viewer = props; } };
  for (const file of ['theme/ProjectStrings', 'theme/BotStrings', 'theme/SessionStrings', 'components/RequestCopy',
    'components/ArtifactLinkHosts', 'components/ReviewItemTitle', 'components/RequestDock',
    'components/RequestSheet']) Object.assign(scope, load(file + '.ets', scope));
  const item = { id: 'need', title: 'Design', sessionId: 'chat/bot', hostId: 'chat', hostName: 'Chat',
    hostOnline: true, projectName: 'Design', askedAt: 0 };
  const links = [];
  const saves = [];
  const dropped = [];
  const store = Object.assign(openApp(new Map(), requests).store, {
    textSizeIndex: 2, isHostConnected: () => true, refreshPendingAsks() {},
    swarmCoordinatorIdFor: () => null, scheduleNotificationSync() {},
    overviewResolutionScope: id => id,
    globalNeedItems: () => [item], workflowOwner: () => 'owner',
    genUiSaveState: async (...args) => { saves.push(args); },
    openArtifactLink: (raw, host, show) => links.push({ raw, host, show }),
    dropArtifactLink: id => dropped.push(id),
  });
  function refresh(entry) {
    [item.request] = kit.waitingOpenRequests([entry]);
    store.setPendingAskState(item.sessionId, { resolutionScope: item.hostId, requests: [item.request],
      readKey: 'current', answeredHere: false, loading: false });
  }
  refresh(entry);
  // Redraw without the cards if the parent dismisses the panel, just as Index does.
  let visible = true;
  const navigation = [];
  const mount = () => open(scope.RequestSheet, {
    ...ui, store, onDismiss: () => { visible = false; }, onOpenArtifactLink: store.openArtifactLink,
    onOpenSession: id => navigation.push(id),
    onRevise: (target, prompt) => { visible = false; navigation.push([target, prompt]); },
    build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
  });
  let page = mount();
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  function follow(whileOpen) {
    link(page).press();
    textOn(page);
    const { host, show } = links.at(-1);
    if (show) {
      show({ hostId: host, id: 'preview' }, false, 'frame/prototype');
      textOn(page);
      assert.deepEqual([viewer.art.hostId, viewer.initialPlace, viewer.openLatest], [host, 'frame/prototype', true]);
      whileOpen?.();
      if (visible) viewer.onClose();
    }
    if (!visible) {
      textOn(page);
      page.aboutToDisappear();
      visible = true;
      page = mount();
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    }
    textOn(page);
  }
  return { get page() { return page; }, item, store, links, saves, dropped, follow, scope, refresh,
    navigation, viewer: () => viewer };
}

test('the request sheet keeps plan feedback and mode while previewing a work link', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = requestPanel(t, planEntry());
  controls(f.page).find(c => c.label.includes('Second mode')).press();
  all(f.page, 'TextArea')[0].onChange[0]('Check the layout');
  f.follow();
  const plan = mountedComponent(f.page, parts.PlanApprovalCard);
  assert.deepEqual([plan.feedbackText, plan.selectedOptionId], ['Check the layout', 'two']);
  assert.deepEqual([f.links[0].raw, f.links[0].host], [url, 'worker']);
  [f.item.request] = kit.waitingOpenRequests([planEntry('another-step')]);
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard).feedbackText, '');
});

test('opening the artifact session or revising it keeps only edits for the pending plan', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const direct of [false, true]) {
    const entry = direct ? planEntry().botWorkRequest.step : planEntry();
    const f = requestPanel(t, entry);
    const component = direct ? f.scope.RequestDock : parts.PlanApprovalCard;
    const values = () => {
      const card = mountedComponent(f.page, component);
      if (direct) {
        assert.equal(card.planKeepMode, true);
        return [card.planFeedback, card.planOptionId];
      }
      assert.equal(card.isBusy(), false);
      return [card.feedbackText, card.selectedOptionId];
    };
    controls(f.page).find(c => c.label.includes('Second mode')).press();
    if (direct) controls(f.page).find(c => c.label.includes('Keep planning')).press();
    all(f.page, 'TextArea')[0].onChange[0]('Check the layout');
    const before = f.page;
    f.follow(() => {
      f.viewer().onClose();
      f.viewer().onOpenSession('worker/work');
      f.refresh(structuredClone(entry));
    });
    assert.notEqual(f.page, before);
    assert.deepEqual(f.navigation, ['worker/work']);
    assert.deepEqual(values(), ['Check the layout', 'two']);
    all(f.page, 'TextArea')[0].onChange[0]('More space');
    const target = { hostId: 'worker', sessionId: 'worker/work' };
    f.follow(() => f.viewer().onRevise(target, 'Revise'));
    assert.deepEqual(f.navigation[1], [target, 'Revise']);
    assert.deepEqual(values(), ['More space', 'two']);
    assert.deepEqual(f.store.pendingAsksBySession['chat/bot'].requests.map(r => r.id), [entry.id]);
  }
});

test('plan drafts stay with the original computer, pairing, request, step and version', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = requestPanel(t, planEntry());
  const pairingKey = f.store.hostPairingKey.bind(f.store);
  for (const change of [
    work => { work.workHostId = 'other'; },
    work => { work.workSessionId = 'other'; },
    work => { work.permission = { ...work.permission, requestId: 'another' }; },
    work => { work.step.permission = { ...work.step.permission, requestId: 'another' }; },
    work => { work.step.id = 'replacement'; },
    work => { work.step.permission.planVersion = 2; },
    () => { f.store.hostPairingKey = id => id === 'worker' ? 'replaced' : pairingKey(id); },
  ]) {
    f.refresh(planEntry());
    controls(f.page).find(c => c.label.includes('Second mode')).press();
    all(f.page, 'TextArea')[0].onChange[0]('Private');
    f.follow(() => f.viewer().onOpenSession('worker/work'));
    const next = planEntry();
    change(next.botWorkRequest);
    f.refresh(next);
    const card = mountedComponent(f.page, parts.PlanApprovalCard);
    assert.deepEqual([card.feedbackText, card.selectedOptionId], ['', 'one']);
  }
});

test('a restored plan cannot select a hidden mode or bring back answered edits', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = requestPanel(t, planEntry());
  controls(f.page).find(c => c.label.includes('Second mode')).press();
  all(f.page, 'TextArea')[0].onChange[0]('Keep these edits');
  const next = planEntry();
  next.botWorkRequest.permission.options[1].label = 'Bypass';
  f.follow(() => {
    f.viewer().onOpenSession('worker/work');
    f.refresh(next);
  });
  let card = mountedComponent(f.page, parts.PlanApprovalCard);
  assert.deepEqual([card.feedbackText, card.selectedOptionId], ['Keep these edits', 'one']);
  const buildOnly = planEntry();
  buildOnly.botWorkRequest.permission.options.pop();
  f.refresh(buildOnly);
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard).feedbackText, '');
  f.store.markRequestAnsweredOptimistically('chat/bot', 'ask');
  assert.equal(f.store.pendingAsksBySession['chat/bot'].planDrafts, undefined);
  f.refresh(planEntry());
  card = mountedComponent(f.page, parts.PlanApprovalCard);
  assert.deepEqual([card.feedbackText, card.selectedOptionId], ['', 'one']);
});

test('changing a step or paging away cancels the link even if the original plan returns', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = requestPanel(t, planEntry());
  link(f.page).press();
  f.refresh(planEntry('replacement'));
  textOn(f.page);
  assert.deepEqual(f.dropped, [1]);
  f.refresh(planEntry());
  f.links[0].show({ hostId: 'worker', id: 'late' }, false, '');
  textOn(f.page);
  assert.equal(f.viewer(), undefined);
  f.store.globalNeedItems = () => [f.item, { ...f.item, id: 'next' }];
  link(f.page).press();
  f.page.step(1);
  f.page.step(-1);
  assert.deepEqual(f.dropped, [1, 2]);
  f.links[1].show({ hostId: 'worker', id: 'late' }, false, '');
  textOn(f.page);
  assert.equal(f.viewer(), undefined);
});

test('a late or unavailable plan link leaves the current request alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = requestPanel(t, planEntry());
  all(f.page, 'TextArea')[0].onChange[0]('Review first');
  link(f.page).press();
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard)?.feedbackText, 'Review first');
  f.store.workflowOwner = () => 'other owner';
  f.links[0].show({ hostId: 'worker', id: 'late' }, false, '');
  assert.equal(mountedComponent(f.page, parts.PlanApprovalCard).feedbackText, '');
  assert.equal(f.viewer(), undefined);
  link(f.page).press();
  f.page.aboutToDisappear();
  assert.deepEqual(f.dropped, [1, 2]);
});

test('a dismissed retry cannot reconnect or replace a newer link notice', async () => {
  const retries = [];
  const attempts = [];
  const { store } = openApp(new Map(), {
    ...linkText, dismissAppToast() {},
    showAppToast: (_text, _label, retry) => retries.push(retry),
    resolveArtifactLinkOnHosts: async raw => {
      attempts.push(raw);
      return { kind: 'notice', noticeCode: 'host_unanswered' };
    },
  });
  store.reconnect = id => attempts.push(id);
  const first = store.openArtifactLink('old', 'h1', assert.fail);
  await new Promise(setImmediate);
  store.dropArtifactLink(first);
  store.openArtifactLink('new', 'h1', assert.fail);
  await new Promise(setImmediate);
  retries[0]();
  await new Promise(setImmediate);
  assert.deepEqual(attempts, ['old', 'new']);
  assert.equal(retries.length, 2);
});

test('the request sheet saves the last form edit on its original session while previewing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const genUi = { id: 'form', title: 'Choose', status: 'waiting', stateJson: '{}', mode: 'spec',
    specBody: [{ type: 'input', bind: 'user' }, { type: 'markdown', text: markdown }] };
  const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi });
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



test('#2334: GenUiCard saves sequential edits, keeps typing on own echo, skips remote overwrites, and flushes on leave', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const twoFieldGenUi = (id = 'form', stateJson = '{}') => ({
    id,
    title: 'Choose',
    status: 'waiting',
    stateJson,
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
  });

  function threadCardHost(initialGenUi, { stalePendingState = '{}' } = {}) {
    const GenUiCard = interactiveCard();
    const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, GenUiCard });
    const saves = [];
    let connected = true;
    let row = { id: 'row-1', revision: 0, entries: [{ id: 'entry', kind: 'genui', genUi: initialGenUi }] };
    const [staleRequest] = kit.waitingOpenRequests([
      { id: 'entry', kind: 'genui', genUi: { ...initialGenUi, stateJson: stalePendingState } },
    ]);
    const store = {
      textSizeIndex: 2,
      isHostConnected: () => connected,
      liveThreadGenUiEntry: (sid, eid) => store.threads[sid]?.entries.find(e => e.kind === 'genui' && e.genUi?.id === eid)?.genUi,
      threads: { 'chat/bot': { entries: row.entries } },
      pendingAsksBySession: { 'chat/bot': { loading: false, requests: [staleRequest] } },
      genUiSaveState: async (...args) => { saves.push(args); },
    };
    let current = open(StoreThreadEntryView, {
      ...ui,
      store,
      hostId: 'chat',
      sessionId: 'chat/bot',
      anchorId: 'transcript:chat%2Fbot:row-1',
      online: true,
      row,
    });
    textOn(current);
    const card = () => mountedComponent(current, GenUiCard);
    const pushHostUpdate = (nextStateObj) => {
      const nextGenUi = { ...initialGenUi, stateJson: JSON.stringify(nextStateObj) };
      row = { id: 'row-1', revision: row.revision + 1, entries: [{ id: 'entry', kind: 'genui', genUi: nextGenUi }] };
      store.threads['chat/bot'] = { entries: row.entries };
      // Mirror ArkUI ForEach key change: new instance mounts, then old instance unmounts.
      const prev = current;
      const prevCard = mountedComponent(prev, GenUiCard);
      const next = open(StoreThreadEntryView, {
        ...ui,
        store,
        hostId: 'chat',
        sessionId: 'chat/bot',
        anchorId: 'transcript:chat%2Fbot:row-1',
        online: connected,
        row,
      });
      textOn(next);
      prevCard.aboutToDisappear();
      current = next;
    };
    const leave = () => {
      mountedComponent(current, GenUiCard).aboutToDisappear();
    };
    return {
      get page() { return current; },
      card,
      store,
      saves,
      pushHostUpdate,
      leave,
      setConnected: (v) => { connected = v; },
    };
  }

  // --- Session thread view (store.threads) ---
  // 1a. Edit first field (saved), then edit second field -> both save even while pendingAsksBySession stays stale.
  {
    const f = threadCardHost(twoFieldGenUi('thread-seq'));
    all(f.page, 'TextInput')[0].onChange[0]('one');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [['chat/bot', 'thread-seq', { first: 'one' }]]);
    f.pushHostUpdate({ first: 'one' });
    all(f.page, 'TextInput')[1].onChange[0]('two');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [
      ['chat/bot', 'thread-seq', { first: 'one' }],
      ['chat/bot', 'thread-seq', { first: 'one', second: 'two' }],
    ]);
    f.leave();
  }

  // 2a. Own earlier save echoes back mid-typing (remounting the card): typing is preserved and complete text saves.
  {
    const f = threadCardHost(twoFieldGenUi('thread-echo'));
    all(f.page, 'TextInput')[0].onChange[0]('hello');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [['chat/bot', 'thread-echo', { first: 'hello' }]]);
    all(f.page, 'TextInput')[0].onChange[0]('hello world');
    f.pushHostUpdate({ first: 'hello' });
    assert.deepEqual(JSON.parse(f.card().stateJson), { first: 'hello world' });
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [
      ['chat/bot', 'thread-echo', { first: 'hello' }],
      ['chat/bot', 'thread-echo', { first: 'hello world' }],
    ]);
    f.leave();
  }

  // 3a. Remote edit before leave must NOT overwrite remote state.
  {
    const f = threadCardHost(twoFieldGenUi('thread-remote'));
    all(f.page, 'TextInput')[0].onChange[0]('local');
    f.store.threads['chat/bot'].entries[0].genUi = twoFieldGenUi('thread-remote', JSON.stringify({ first: 'remote' }));
    f.leave();
    t.mock.timers.tick(500);
    assert.deepEqual(f.saves, []);
  }

  // 4a. Leave within 350ms flushes once.
  {
    const f = threadCardHost(twoFieldGenUi('thread-leave'));
    all(f.page, 'TextInput')[0].onChange[0]('fast');
    assert.equal(f.saves.length, 0);
    f.leave();
    assert.deepEqual(f.saves, [['chat/bot', 'thread-leave', { first: 'fast' }]]);
    t.mock.timers.tick(500);
    assert.equal(f.saves.length, 1);
  }

  // --- RequestSheet (store.pendingAsksBySession) ---
  // 1b. Edit first field (saved), then edit second field -> both save even when store.threads has diverged.
  {
    const g = twoFieldGenUi('sheet-seq');
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi: g });
    f.store.threads['chat/bot'] = { entries: [{ id: 'entry', kind: 'genui', genUi: { ...g, stateJson: '{}' } }] };
    all(f.page, 'TextInput')[0].onChange[0]('one');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [['chat/bot', 'sheet-seq', { first: 'one' }]]);
    // Host entry.update updates store.threads while pendingAsksBySession still holds '{}'.
    f.store.threads['chat/bot'].entries[0].genUi = { ...g, stateJson: JSON.stringify({ first: 'one' }) };
    all(f.page, 'TextInput')[1].onChange[0]('two');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [
      ['chat/bot', 'sheet-seq', { first: 'one' }],
      ['chat/bot', 'sheet-seq', { first: 'one', second: 'two' }],
    ]);
    f.page.onDismiss();
    textOn(f.page);
  }

  // 2b. Own earlier save echoes back mid-typing via RequestSheet refresh: typing is preserved and complete text saves.
  {
    const g = twoFieldGenUi('sheet-echo');
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi: g });
    all(f.page, 'TextInput')[0].onChange[0]('hello');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [['chat/bot', 'sheet-echo', { first: 'hello' }]]);
    all(f.page, 'TextInput')[0].onChange[0]('hello world');
    f.refresh({ id: 'entry', kind: 'genui', genUi: { ...g, stateJson: JSON.stringify({ first: 'hello' }) } });
    textOn(f.page);
    assert.deepEqual(JSON.parse(mountedComponent(f.page, f.scope.GenUiCard).stateJson), { first: 'hello world' });
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(f.saves, [
      ['chat/bot', 'sheet-echo', { first: 'hello' }],
      ['chat/bot', 'sheet-echo', { first: 'hello world' }],
    ]);
    f.page.onDismiss();
    textOn(f.page);
  }

  // 3b. Remote edit before leave in RequestSheet must NOT overwrite remote state.
  {
    const g = twoFieldGenUi('sheet-remote');
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi: g });
    all(f.page, 'TextInput')[0].onChange[0]('local');
    f.refresh({ id: 'entry', kind: 'genui', genUi: { ...g, stateJson: JSON.stringify({ first: 'remote' }) } });
    f.page.onDismiss();
    textOn(f.page);
    t.mock.timers.tick(500);
    assert.deepEqual(f.saves, []);
  }

  // 4b. Leave RequestSheet within 350ms flushes once.
  {
    const g = twoFieldGenUi('sheet-leave');
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi: g });
    all(f.page, 'TextInput')[0].onChange[0]('fast');
    assert.equal(f.saves.length, 0);
    f.page.onDismiss();
    textOn(f.page);
    assert.deepEqual(f.saves, [['chat/bot', 'sheet-leave', { first: 'fast' }]]);
    t.mock.timers.tick(500);
    assert.equal(f.saves.length, 1);
  }

  // 5. Disconnect inside RequestSheet unmounts GenUiCard while its @Prop online is still true: must NOT flush.
  {
    const g = twoFieldGenUi('sheet-offline');
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi: g });
    let connected = true;
    f.store.isHostConnected = () => connected;
    all(f.page, 'TextInput')[0].onChange[0]('offline draft');
    assert.equal(f.saves.length, 0);
    connected = false;
    f.item.hostOnline = false;
    textOn(f.page);
    t.mock.timers.tick(500);
    assert.deepEqual(f.saves, []);
  }
});


test('#2334: GenUiCard restores unsent-echo draft on reopen, yields to remote edits while away, and caps table at 64 cards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const twoFieldGenUi = (id, stateJson = '{}') => ({
    id,
    title: 'Choose',
    status: 'waiting',
    stateJson,
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
  });

  function threadSessionHarness() {
    const GenUiCard = interactiveCard();
    const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, GenUiCard });
    const saves = [];
    const store = {
      textSizeIndex: 2,
      isHostConnected: () => true,
      liveThreadGenUiEntry: (sid, eid) => store.threads[sid]?.entries.find(e => e.kind === 'genui' && e.genUi?.id === eid)?.genUi,
      threads: {},
      pendingAsksBySession: {},
      genUiSaveState: async (...args) => { saves.push(args); },
    };
    const mount = (genUi, sessionId = 'chat/bot') => {
      const row = { id: `row-${genUi.id}`, revision: 0, entries: [{ id: genUi.id, kind: 'genui', genUi }] };
      store.threads[sessionId] = { entries: row.entries };
      const page = open(StoreThreadEntryView, {
        ...ui,
        store,
        hostId: 'chat',
        sessionId,
        anchorId: `transcript:${encodeURIComponent(sessionId)}:${row.id}`,
        online: true,
        row,
      });
      textOn(page);
      return {
        page,
        card: () => mountedComponent(page, GenUiCard),
        unmount: () => { mountedComponent(page, GenUiCard).aboutToDisappear(); },
      };
    };
    return { store, saves, mount };
  }

  function sheetSessionHarness() {
    const GenUiCard = interactiveCard();
    const scope = { ...parts, ...requests, botAsksText, GenUiCard, ArtifactViewerPage: () => {}, showSwitchedTitle: () => {} };
    for (const file of ['theme/ProjectStrings', 'theme/BotStrings', 'theme/SessionStrings', 'components/RequestCopy',
      'components/ArtifactLinkHosts', 'components/ReviewItemTitle', 'components/RequestDock',
      'components/RequestSheet']) Object.assign(scope, load(file + '.ets', scope));
    const saves = [];
    const item = {
      id: 'need', title: 'Design', sessionId: 'chat/bot', hostId: 'chat', hostName: 'Chat',
      hostOnline: true, projectName: 'Design', askedAt: 0,
    };
    const store = Object.assign(openApp(new Map(), requests).store, {
      textSizeIndex: 2,
      isHostConnected: () => true,
      refreshPendingAsks() {},
      swarmCoordinatorIdFor: () => null,
      scheduleNotificationSync() {},
      overviewResolutionScope: id => id,
      globalNeedItems: () => [item],
      workflowOwner: () => 'owner',
      genUiSaveState: async (...args) => { saves.push(args); },
      openArtifactLink() {},
      dropArtifactLink() {},
    });
    const setCard = (genUi, sessionId = 'chat/bot') => {
      item.sessionId = sessionId;
      [item.request] = kit.waitingOpenRequests([{ id: genUi.id, kind: 'genui', genUi }]);
      store.setPendingAskState(sessionId, {
        resolutionScope: item.hostId,
        requests: [item.request],
        readKey: 'current',
        answeredHere: false,
        loading: false,
      });
    };
    const mount = (genUi, sessionId = 'chat/bot') => {
      setCard(genUi, sessionId);
      let visible = true;
      const page = open(scope.RequestSheet, {
        ...ui,
        store,
        getUIContext: () => ({}),
        onDismiss: () => { visible = false; },
        onOpenArtifactLink() {},
        onOpenSession() {},
        onRevise() {},
        build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
      });
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
      textOn(page);
      return {
        page,
        card: () => mountedComponent(page, GenUiCard),
        unmount: () => { page.onDismiss(); textOn(page); page.aboutToDisappear(); },
      };
    };
    return { store, saves, item, setCard, mount };
  }

  // 1. Reopen before host echo arrives: shows previously saved field 1, and editing field 2 sends both fields.
  {
    // Session thread view
    const h = threadSessionHarness();
    const firstOpen = h.mount(twoFieldGenUi('reopen-thread'));
    all(firstOpen.page, 'TextInput')[0].onChange[0]('alpha');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', 'reopen-thread', { first: 'alpha' }]]);
    firstOpen.unmount();

    // Host still has '{}' (echo has not landed yet); reopen the card.
    const secondOpen = h.mount(twoFieldGenUi('reopen-thread', '{}'));
    assert.deepEqual(JSON.parse(secondOpen.card().stateJson), { first: 'alpha' });
    all(secondOpen.page, 'TextInput')[1].onChange[0]('beta');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [
      ['chat/bot', 'reopen-thread', { first: 'alpha' }],
      ['chat/bot', 'reopen-thread', { first: 'alpha', second: 'beta' }],
    ]);
    secondOpen.unmount();
  }
  {
    // RequestSheet (both dismiss+reopen and switching cards on the same mounted component)
    const h = sheetSessionHarness();
    const firstOpen = h.mount(twoFieldGenUi('reopen-sheet'));
    all(firstOpen.page, 'TextInput')[0].onChange[0]('alpha');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', 'reopen-sheet', { first: 'alpha' }]]);
    firstOpen.unmount();

    const secondOpen = h.mount(twoFieldGenUi('reopen-sheet', '{}'));
    assert.deepEqual(JSON.parse(secondOpen.card().stateJson), { first: 'alpha' });
    // Also verify switching away to another card and back on the same mounted GenUiCard keeps the draft.
    h.setCard(twoFieldGenUi('reopen-sheet-other', '{}'));
    textOn(secondOpen.page);
    assert.equal(secondOpen.card().stateJson, '{}');
    h.setCard(twoFieldGenUi('reopen-sheet', '{}'));
    textOn(secondOpen.page);
    assert.deepEqual(JSON.parse(secondOpen.card().stateJson), { first: 'alpha' });

    all(secondOpen.page, 'TextInput')[1].onChange[0]('beta');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [
      ['chat/bot', 'reopen-sheet', { first: 'alpha' }],
      ['chat/bot', 'reopen-sheet', { first: 'alpha', second: 'beta' }],
    ]);
    secondOpen.unmount();
  }

  // 2. Remote device edited while away: reopening shows remote state and drops stale local entry.
  {
    // Session thread view
    const h = threadSessionHarness();
    const firstOpen = h.mount(twoFieldGenUi('away-remote-thread'));
    all(firstOpen.page, 'TextInput')[0].onChange[0]('mine');
    t.mock.timers.tick(350);
    await Promise.resolve();
    firstOpen.unmount();

    const secondOpen = h.mount(twoFieldGenUi('away-remote-thread', JSON.stringify({ first: 'theirs' })));
    assert.deepEqual(JSON.parse(secondOpen.card().stateJson), { first: 'theirs' });
    secondOpen.unmount();
    // Stale entry was cleared, so seeing '{}' later does not resurrect 'mine'.
    const thirdOpen = h.mount(twoFieldGenUi('away-remote-thread', '{}'));
    assert.equal(thirdOpen.card().stateJson, '{}');
    thirdOpen.unmount();
  }
  {
    // RequestSheet
    const h = sheetSessionHarness();
    const firstOpen = h.mount(twoFieldGenUi('away-remote-sheet'));
    all(firstOpen.page, 'TextInput')[0].onChange[0]('mine');
    t.mock.timers.tick(350);
    await Promise.resolve();
    firstOpen.unmount();

    const secondOpen = h.mount(twoFieldGenUi('away-remote-sheet', JSON.stringify({ first: 'theirs' })));
    assert.deepEqual(JSON.parse(secondOpen.card().stateJson), { first: 'theirs' });
    secondOpen.unmount();
    const thirdOpen = h.mount(twoFieldGenUi('away-remote-sheet', '{}'));
    assert.equal(thirdOpen.card().stateJson, '{}');
    thirdOpen.unmount();
  }

  // 3. Capacity cap of 64 cards: writing the 65th evicts the 1st while keeping the rest.
  {
    // Session thread view
    const h = threadSessionHarness();
    for (let i = 1; i <= 65; i++) {
      const m = h.mount(twoFieldGenUi(`cap-thread-${i}`));
      all(m.page, 'TextInput')[0].onChange[0](`val-${i}`);
      t.mock.timers.tick(350);
      await Promise.resolve();
      m.unmount();
    }
    const oldest = h.mount(twoFieldGenUi('cap-thread-1', '{}'));
    assert.equal(oldest.card().stateJson, '{}');
    oldest.unmount();
    const second = h.mount(twoFieldGenUi('cap-thread-2', '{}'));
    assert.deepEqual(JSON.parse(second.card().stateJson), { first: 'val-2' });
    second.unmount();
    const newest = h.mount(twoFieldGenUi('cap-thread-65', '{}'));
    assert.deepEqual(JSON.parse(newest.card().stateJson), { first: 'val-65' });
    newest.unmount();
  }
  {
    // RequestSheet
    const h = sheetSessionHarness();
    for (let i = 1; i <= 65; i++) {
      const m = h.mount(twoFieldGenUi(`cap-sheet-${i}`));
      all(m.page, 'TextInput')[0].onChange[0](`val-${i}`);
      t.mock.timers.tick(350);
      await Promise.resolve();
      m.unmount();
    }
    const oldest = h.mount(twoFieldGenUi('cap-sheet-1', '{}'));
    assert.equal(oldest.card().stateJson, '{}');
    oldest.unmount();
    const second = h.mount(twoFieldGenUi('cap-sheet-2', '{}'));
    assert.deepEqual(JSON.parse(second.card().stateJson), { first: 'val-2' });
    second.unmount();
    const newest = h.mount(twoFieldGenUi('cap-sheet-65', '{}'));
    assert.deepEqual(JSON.parse(newest.card().stateJson), { first: 'val-65' });
    newest.unmount();
  }
});


test('#2387: GenUiCard retries failed saves, keeps offline reset, syncs dual mounts, and preserves sub-350ms remounts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const twoFieldGenUi = (id, stateJson = '{}', extra = {}) => ({
    id,
    title: 'Choose',
    status: 'waiting',
    stateJson,
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
    ...extra,
  });

  function dualHarness() {
    const GenUiCard = interactiveCard();
    const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, GenUiCard });
    const scope = { ...parts, ...requests, botAsksText, GenUiCard, ArtifactViewerPage: () => {}, showSwitchedTitle: () => {} };
    for (const file of ['theme/ProjectStrings', 'theme/BotStrings', 'theme/SessionStrings', 'components/RequestCopy',
      'components/ArtifactLinkHosts', 'components/ReviewItemTitle', 'components/RequestDock',
      'components/RequestSheet']) Object.assign(scope, load(file + '.ets', scope));
    const saves = [];
    let nextSaveOk = true;
    let connected = true;
    const item = {
      id: 'need', title: 'Design', sessionId: 'chat/bot', hostId: 'chat', hostName: 'Chat',
      hostOnline: true, projectName: 'Design', askedAt: 0,
    };
    const store = Object.assign(openApp(new Map(), requests).store, {
      textSizeIndex: 2,
      isHostConnected: () => connected,
      refreshPendingAsks() {},
      swarmCoordinatorIdFor: () => null,
      scheduleNotificationSync() {},
      overviewResolutionScope: id => id,
      globalNeedItems: () => [item],
      workflowOwner: () => 'owner',
      genUiSaveState: async (sid, eid, state) => {
        saves.push([sid, eid, state, nextSaveOk]);
        return nextSaveOk;
      },
      openArtifactLink() {},
      dropArtifactLink() {},
    });
    const mountThread = (genUi, { sessionId = 'chat/bot', online = connected } = {}) => {
      const row = { id: `row-${genUi.id}`, revision: 0, entries: [{ id: genUi.id, kind: 'genui', genUi }] };
      store.activeSessionId = sessionId;
      store.readySession = sessionId;
      store.threads[sessionId] = { entries: row.entries };
      const page = open(StoreThreadEntryView, {
        ...ui, store, hostId: 'chat', sessionId,
        anchorId: `transcript:${encodeURIComponent(sessionId)}:${row.id}`,
        online, row,
      });
      textOn(page);
      return {
        page,
        card: () => mountedComponent(page, GenUiCard),
        update: (nextGenUi, nextOnline = connected) => {
          const nextRow = { id: `row-${nextGenUi.id}`, revision: row.revision + 1, entries: [{ id: nextGenUi.id, kind: 'genui', genUi: nextGenUi }] };
          store.threads[sessionId] = { entries: nextRow.entries };
          const prevCard = mountedComponent(page, GenUiCard);
          const nextPage = open(StoreThreadEntryView, {
            ...ui, store, hostId: 'chat', sessionId,
            anchorId: `transcript:${encodeURIComponent(sessionId)}:${nextRow.id}`,
            online: nextOnline, row: nextRow,
          });
          textOn(nextPage);
          prevCard.aboutToDisappear();
          return {
            page: nextPage,
            card: () => mountedComponent(nextPage, GenUiCard),
            unmount: () => { mountedComponent(nextPage, GenUiCard).aboutToDisappear(); },
          };
        },
        unmount: () => { mountedComponent(page, GenUiCard).aboutToDisappear(); },
      };
    };
    const mountSheet = (genUi, { sessionId = 'chat/bot', online = connected } = {}) => {
      item.sessionId = sessionId;
      item.hostOnline = online;
      [item.request] = kit.waitingOpenRequests([{ id: genUi.id, kind: 'genui', genUi }]);
      store.setPendingAskState(sessionId, {
        resolutionScope: item.hostId,
        requests: [item.request],
        readKey: 'current',
        answeredHere: false,
        loading: false,
      });
      let visible = true;
      const page = open(scope.RequestSheet, {
        ...ui, store, getUIContext: () => ({}),
        onDismiss: () => { visible = false; },
        onOpenArtifactLink() {}, onOpenSession() {}, onRevise() {},
        build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
      });
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
      textOn(page);
      return {
        page,
        card: () => mountedComponent(page, GenUiCard),
        pushEntry: (nextGenUi, nextOnline = connected) => {
          item.hostOnline = nextOnline;
          [item.request] = kit.waitingOpenRequests([{ id: nextGenUi.id, kind: 'genui', genUi: nextGenUi }]);
          store.setPendingAskState(sessionId, {
            resolutionScope: item.hostId,
            requests: [item.request],
            readKey: 'current',
            answeredHere: false,
            loading: false,
          });
          textOn(page);
        },
        unmount: () => { page.onDismiss(); textOn(page); page.aboutToDisappear(); },
      };
    };
    return {
      store, saves, mountThread, mountSheet,
      setConnected: (v) => { connected = v; },
      setNextSaveOk: (v) => { nextSaveOk = v; },
    };
  }

  // 1. Failed save on network drop stays owed and retries on reopen online.
  {
    const h = dualHarness();
    h.setNextSaveOk(false);
    const first = h.mountSheet(twoFieldGenUi('owed-reopen'));
    all(first.page, 'TextInput')[0].onChange[0]('alpha');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', 'owed-reopen', { first: 'alpha' }, false]]);
    h.setConnected(false);
    first.unmount();

    // Network returns; reopening shows 'alpha' and retries saving it to the host.
    h.setConnected(true);
    h.setNextSaveOk(true);
    const second = h.mountSheet(twoFieldGenUi('owed-reopen', '{}'));
    await Promise.resolve();
    assert.deepEqual(JSON.parse(second.card().stateJson), { first: 'alpha' });
    assert.deepEqual(h.saves, [
      ['chat/bot', 'owed-reopen', { first: 'alpha' }, false],
      ['chat/bot', 'owed-reopen', { first: 'alpha' }, true],
    ]);
    second.unmount();
  }

  // 2. Offline reset stays reset across close/reopen and saves once back online.
  {
    const h = dualHarness();
    h.setConnected(false);
    const first = h.mountThread(twoFieldGenUi('offline-reset', JSON.stringify({ first: 'old' })), { online: false });
    first.card().resetState();
    assert.equal(first.card().stateJson, '{}');
    assert.equal(h.saves.length, 0);
    first.unmount();

    // Reopen while still offline: must remain reset, not resurrect 'old'.
    const second = h.mountThread(twoFieldGenUi('offline-reset', JSON.stringify({ first: 'old' })), { online: false });
    assert.equal(second.card().stateJson, '{}');
    assert.equal(h.saves.length, 0);

    // Reconnect (reopen online in RequestSheet or thread): owed reset flushes to host.
    second.unmount();
    h.setConnected(true);
    const third = h.mountSheet(twoFieldGenUi('offline-reset', JSON.stringify({ first: 'old' })), { online: true });
    await Promise.resolve();
    assert.equal(third.card().stateJson, '{}');
    assert.deepEqual(h.saves, [['chat/bot', 'offline-reset', {}, true]]);
    third.unmount();
  }

  // 3. Dual mount: editing in RequestSheet updates thread view; echo hitting thread first does not clobber sheet typing.
  {
    const h = dualHarness();
    const g = twoFieldGenUi('dual-sync');
    const threadView = h.mountThread(g);
    const sheetView = h.mountSheet(g);

    all(sheetView.page, 'TextInput')[0].onChange[0]('a');
    assert.deepEqual(JSON.parse(threadView.card().stateJson), { first: 'a' });
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', 'dual-sync', { first: 'a' }, true]]);

    // Keep typing 'ab' in RequestSheet before echo for 'a' arrives.
    all(sheetView.page, 'TextInput')[0].onChange[0]('ab');
    assert.deepEqual(JSON.parse(threadView.card().stateJson), { first: 'ab' });

    // Host echo for 'a' hits thread view (remounting it) BEFORE RequestSheet receives the same echo.
    const threadView2 = threadView.update(twoFieldGenUi('dual-sync', JSON.stringify({ first: 'a' })));
    assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'ab' });
    sheetView.pushEntry(twoFieldGenUi('dual-sync', JSON.stringify({ first: 'a' })));
    assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'ab' });

    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [
      ['chat/bot', 'dual-sync', { first: 'a' }, true],
      ['chat/bot', 'dual-sync', { first: 'ab' }, true],
    ]);
    sheetView.unmount();
    threadView2.unmount();
  }

  // 4. Remount within 350ms debounce (no prior in-flight save) keeps typed text and saves only once.
  {
    const h = dualHarness();
    const first = h.mountThread(twoFieldGenUi('sub-350-remount'));
    all(first.page, 'TextInput')[0].onChange[0]('hello');
    t.mock.timers.tick(100);
    assert.equal(h.saves.length, 0);

    // Non-state field (artifactId) triggers remount before 350ms fires.
    const second = first.update(twoFieldGenUi('sub-350-remount', '{}', { artifactId: 'art_1' }));
    assert.deepEqual(JSON.parse(second.card().stateJson), { first: 'hello' });
    assert.equal(h.saves.length, 0);

    t.mock.timers.tick(250);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', 'sub-350-remount', { first: 'hello' }, true]]);
    t.mock.timers.tick(500);
    assert.equal(h.saves.length, 1);
    second.unmount();
  }
});


function terminalSubmitHarness(t) {
  const GenUiCard = interactiveCard();
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, ...requestFeedback, GenUiCard });
  const scope = {
    ...parts,
    needCardIdentity,
    ...requests,
    ...requestFeedback,
    ...decisionNote,
    botAsksText,
    pendingErrorMessage,
    rpcFailureWords,
    yuyuUiCopy,
    GenUiCard,
    ArtifactViewerPage: () => {},
    showSwitchedTitle: () => {},
    showAppToast() {},
    needWords: () => ({}),
    overviewNoteStrings: () => ({}),
    discardQuestion: () => {},
    AgentBubble: () => {},
    AskedAccessRows: () => {},
    BotAvatarView: () => {},
    DecisionCompareSheet: () => {},
    DiffBlock: () => {},
    DockActionRow: () => {},
    ElicitationCard: () => {},
    OverviewContextSheet: () => {},
    PermissionTargetBox: () => {},
    QuestionCard: () => {},
    ReadOnlyStepScope: () => {},
    YuyuIcon: () => ({ accessibilityLevel() {} }),
    BackArrow: () => {},
    askWorktreeRemoval: () => {},
    confirmBotDiscard: () => {},
    permissionOptionLabel: option => option.label,
    formatFileCount: n => String(n),
    botActionFailedLead: () => 'Failed',
    formatBotActionFailure: () => 'Failed',
    HOST_FOREGROUND_KEY: 'hostForeground',
  };
  for (const file of [
    'theme/OverviewStrings',
    'theme/ProjectStrings',
    'theme/BotStrings',
    'theme/SessionStrings',
    'components/RequestCopy',
    'components/ArtifactLinkHosts',
    'components/ReviewItemTitle',
    'components/RequestDock',
    'components/RequestSheet',
    'theme/ThreadRefStrings',
    'state/ThreadRefDirectory',
    'components/OverviewReviewTypes',
    'yuyu/parity/YuyuInboxDetailPage',
  ]) {
    Object.assign(scope, load(file + '.ets', scope));
  }

  const saves = [];
  const submits = [];
  const dismisses = [];
  const toasts = [];
  let nextSaveOk = true;
  let connected = true;
  let submitImpl = async () => ({});
  let dismissImpl = async () => ({});

  const item = {
    id: 'need',
    kind: 'session',
    title: 'Design',
    sessionId: 'chat/bot',
    hostId: 'chat',
    hostName: 'Chat',
    hostOnline: true,
    projectName: 'Design',
    folder: '',
    askedAt: 0,
    agentIds: [],
  };

  const store = Object.assign(openApp(new Map(), requests).store, {
    textSizeIndex: 2,
    isHostConnected: () => connected,
    hostOnline: () => connected,
    refreshPendingAsks() {},
    refreshSessionOutputs() {},
    swarmCoordinatorIdFor: () => null,
    scheduleNotificationSync() {},
    overviewResolutionScope: id => id,
    isCurrentOverviewResolution: () => true,
    globalNeedItems: () => (store.pendingAsksBySession[item.sessionId]?.requests.length ?? 0) > 0 ? [item] : [],
    workflowOwner: () => 'owner',
    showToast: (...args) => { toasts.push(args); },
    genUiSaveState: async (sid, eid, state) => {
      saves.push([sid, eid, state, nextSaveOk]);
      return nextSaveOk;
    },
    genUiSubmit: async (sid, eid, action, state, label, summary) => {
      submits.push([sid, eid, action, state, label, summary]);
      return await submitImpl(sid, eid, action, state, label, summary);
    },
    genUiDismiss: async (sid, eid) => {
      dismisses.push([sid, eid]);
      return await dismissImpl(sid, eid);
    },
    openArtifactLink() {},
    dropArtifactLink() {},
  });

  const blockingForm = (id, stateJson = '{}') => ({
    id,
    title: 'Choose',
    status: 'waiting',
    interaction: 'blocking',
    stateJson,
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
  });

  const mountThread = (genUi, { sessionId = 'chat/bot', online = connected } = {}) => {
    const row = { id: `row-${genUi.id}`, revision: 0, entries: [{ id: genUi.id, kind: 'genui', genUi }] };
    store.activeSessionId = sessionId;
    store.readySession = sessionId;
    store.threads[sessionId] = { entries: row.entries };
    const page = open(StoreThreadEntryView, {
      ...ui,
      store,
      hostId: 'chat',
      sessionId,
      anchorId: `transcript:${encodeURIComponent(sessionId)}:${row.id}`,
      online,
      row,
    });
    textOn(page);
    return {
      page,
      card: () => mountedComponent(page, GenUiCard),
      unmount: () => { mountedComponent(page, GenUiCard).aboutToDisappear(); },
    };
  };

  const mountSheet = (genUi, { sessionId = 'chat/bot', online = connected, syncDismiss = false } = {}) => {
    item.sessionId = sessionId;
    item.hostOnline = online;
    [item.request] = kit.waitingOpenRequests([{ id: genUi.id, kind: 'genui', genUi }]);
    store.setPendingAskState(sessionId, {
      resolutionScope: item.hostId,
      requests: [item.request],
      readKey: 'current',
      answeredHere: false,
      loading: false,
    });
    let visible = true;
    let unmounted = false;
    let page;
    const teardown = () => {
      if (unmounted) return;
      unmounted = true;
      visible = false;
      textOn(page);
      page.aboutToDisappear();
    };
    page = open(scope.RequestSheet, {
      ...ui,
      store,
      pagerCurrent: () => true,
      getUIContext: () => ({}),
      onDismiss: () => {
        visible = false;
        if (syncDismiss) teardown();
      },
      onOpenArtifactLink() {},
      onOpenSession() {},
      onRevise() {},
      build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
    });
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    textOn(page);
    return {
      page,
      card: () => mountedComponent(page, GenUiCard),
      unmount: teardown,
    };
  };

  const mountInbox = (genUi, { sessionId = 'chat/bot', online = connected } = {}) => {
    item.sessionId = sessionId;
    item.hostOnline = online;
    [item.request] = kit.waitingOpenRequests([{ id: genUi.id, kind: 'genui', genUi }]);
    store.setPendingAskState(sessionId, {
      resolutionScope: item.hostId,
      requests: [item.request],
      readKey: 'current',
      answeredHere: false,
      loading: false,
    });
    const reviewItem = scope.buildUnifiedReviewItems(store, item.hostId)[0];
    assert.ok(reviewItem, 'expected blocking UnifiedReviewItem for GenUiCard');
    let visible = true;
    const page = open(scope.YuyuInboxDetailPage, {
      ...ui,
      store,
      hostId: item.hostId,
      hostScope: item.hostId,
      rowId: reviewItem.key,
      lang: 'en',
      getUIContext: () => ({}),
      onBack: () => { visible = false; },
      onOpenSession() {},
      build() { if (visible) scope.YuyuInboxDetailPage.struct.prototype.build.call(this); },
    });
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    textOn(page);
    page.drawn.id = page.desk.idOf(reviewItem);
    return {
      page,
      card: () => mountedComponent(page, GenUiCard),
      unmount: () => {
        visible = false;
        textOn(page);
        page.aboutToDisappear();
      },
    };
  };

  return {
    store,
    saves,
    submits,
    dismisses,
    toasts,
    blockingForm,
    mountThread,
    mountSheet,
    mountInbox,
    setConnected: v => { connected = v; },
    setNextSaveOk: v => { nextSaveOk = v; },
    setSubmitImpl: fn => { submitImpl = fn; },
    setDismissImpl: fn => { dismissImpl = fn; },
  };
}

test('#2387: failed GenUiCard submit or dismiss in RequestSheet keeps form editable and retries owed draft', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['rejected', 'offline', 'busy', 'dismiss-rejected']) {
    const h = terminalSubmitHarness(t);
    const id = `sheet-fail-${mode}`;
    if (mode === 'rejected') {
      h.setSubmitImpl(async () => ({ failure: 'Rejected by host', failureCode: 'rejected' }));
    } else if (mode === 'offline') {
      h.setSubmitImpl(async () => ({ failure: 'Computer is offline', failureCode: 'offline' }));
    } else if (mode === 'dismiss-rejected') {
      h.setDismissImpl(async () => ({ failure: 'Rejected by host', failureCode: 'rejected' }));
    }

    const first = h.mountSheet(h.blockingForm(id));
    all(first.page, 'TextInput')[0].onChange[0]('alpha');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha' });

    if (mode === 'busy') {
      first.page.answering = true;
      await first.card().triggerSubmit('submit');
      first.page.answering = false;
      assert.equal(h.submits.length, 0, mode);
    } else if (mode === 'dismiss-rejected') {
      await first.card().triggerDismiss();
      assert.equal(h.dismisses.length, 1, mode);
    } else {
      await first.card().triggerSubmit('submit');
      assert.equal(h.submits.length, 1, mode);
    }

    // Failed online submit/dismiss backs up the unsaved draft immediately once.
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, true]], mode);

    // Form must remain editable after a failed submit/dismiss.
    all(first.page, 'TextInput')[1].onChange[0]('beta');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha', second: 'beta' }, mode);

    // Go offline and close: newer draft stays owed without flushing offline.
    h.setConnected(false);
    first.unmount();
    assert.equal(h.saves.length, 1, mode);

    // Reopen while still offline: draft is preserved.
    const offlineView = h.mountThread(h.blockingForm(id, '{}'), { online: false });
    assert.deepEqual(JSON.parse(offlineView.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.equal(h.saves.length, 1, mode);
    offlineView.unmount();

    // Reconnect and reopen sheet: draft is still there and owed save flushes to host.
    h.setConnected(true);
    const reopened = h.mountSheet(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.deepEqual(JSON.parse(reopened.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.deepEqual(h.saves, [
      ['chat/bot', id, { first: 'alpha' }, true],
      ['chat/bot', id, { first: 'alpha', second: 'beta' }, true],
    ], mode);
    reopened.unmount();
  }
});

test('#2387: successful GenUiCard submit or dismiss in RequestSheet clears owed draft without retrying saves', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const variant of ['submit', 'dismiss', 'submit-sync-dismiss']) {
    const h = terminalSubmitHarness(t);
    const id = `sheet-ok-${variant}`;
    h.setNextSaveOk(false);
    const first = h.mountSheet(h.blockingForm(id), { syncDismiss: variant === 'submit-sync-dismiss' });
    all(first.page, 'TextInput')[0].onChange[0]('alpha');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, false]], variant);

    if (variant === 'dismiss') {
      await first.card().triggerDismiss();
      assert.equal(h.dismisses.length, 1, variant);
    } else {
      await first.card().triggerSubmit('submit');
      assert.equal(h.submits.length, 1, variant);
    }
    first.unmount();

    // Reopening after accepted submit/dismiss must not resurrect or retry the owed draft.
    h.setNextSaveOk(true);
    const reopened = h.mountSheet(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.equal(reopened.card().stateJson, '{}', variant);
    assert.equal(h.saves.length, 1, variant);
    reopened.unmount();
  }
});

test('#2387: double-tapping GenUiCard submit in RequestSheet sends once and keeps terminal lock in flight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = terminalSubmitHarness(t);
  const id = 'sheet-double-tap';
  let resolveSubmit;
  h.setSubmitImpl(() => new Promise(resolve => { resolveSubmit = resolve; }));

  const first = h.mountSheet(h.blockingForm(id));
  all(first.page, 'TextInput')[0].onChange[0]('alpha');

  const tap1 = first.card().triggerSubmit('submit');
  const tap2 = first.card().triggerSubmit('submit');
  const tapDismiss = first.card().triggerDismiss();
  await Promise.all([tap2, tapDismiss]);

  assert.equal(h.submits.length, 1);
  assert.equal(h.dismisses.length, 0);

  // Deduped taps must not release the terminal lock while tap1 is still in flight.
  all(first.page, 'TextInput')[1].onChange[0]('during-flight');
  assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha' });
  t.mock.timers.tick(350);
  await Promise.resolve();
  assert.equal(h.saves.length, 0);

  resolveSubmit({});
  await tap1;
  first.unmount();

  const reopened = h.mountSheet(h.blockingForm(id, '{}'));
  await Promise.resolve();
  assert.equal(reopened.card().stateJson, '{}');
  assert.equal(h.saves.length, 0);
  reopened.unmount();
});

test('#2387: failed GenUiCard submit or dismiss in YuyuInboxDetailPage keeps form editable and retries owed draft', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['rejected', 'offline', 'busy', 'dismiss-rejected']) {
    const h = terminalSubmitHarness(t);
    const id = `overview-fail-${mode}`;
    if (mode === 'rejected') {
      h.setSubmitImpl(async () => ({ failure: 'Rejected by host', failureCode: 'rejected' }));
    } else if (mode === 'offline') {
      h.setSubmitImpl(async () => ({ failure: 'Computer is offline', failureCode: 'offline' }));
    } else if (mode === 'dismiss-rejected') {
      h.setDismissImpl(async () => ({ failure: 'Rejected by host', failureCode: 'rejected' }));
    }

    const first = h.mountInbox(h.blockingForm(id));
    all(first.page, 'TextInput')[0].onChange[0]('alpha');

    if (mode === 'busy') {
      first.page.submitting = true;
      await first.card().triggerSubmit('submit');
      first.page.submitting = false;
      assert.equal(h.submits.length, 0, mode);
    } else if (mode === 'dismiss-rejected') {
      await first.card().triggerDismiss();
      assert.equal(h.dismisses.length, 1, mode);
    } else {
      await first.card().triggerSubmit('submit');
      assert.equal(h.submits.length, 1, mode);
    }

    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, true]], mode);

    all(first.page, 'TextInput')[1].onChange[0]('beta');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha', second: 'beta' }, mode);

    h.setConnected(false);
    first.unmount();
    assert.equal(h.saves.length, 1, mode);

    h.setConnected(true);
    const reopened = h.mountInbox(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.deepEqual(JSON.parse(reopened.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.deepEqual(h.saves, [
      ['chat/bot', id, { first: 'alpha' }, true],
      ['chat/bot', id, { first: 'alpha', second: 'beta' }, true],
    ], mode);
    reopened.unmount();
  }

  // Accepted submit in YuyuInboxDetailPage clears owed draft without retrying saves.
  const h = terminalSubmitHarness(t);
  const id = 'overview-ok-submit';
  h.setNextSaveOk(false);
  const first = h.mountInbox(h.blockingForm(id));
  all(first.page, 'TextInput')[0].onChange[0]('alpha');
  t.mock.timers.tick(350);
  await Promise.resolve();
  assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, false]]);

  await first.card().triggerSubmit('submit');
  assert.equal(h.submits.length, 1);
  first.unmount();

  h.setNextSaveOk(true);
  const reopened = h.mountInbox(h.blockingForm(id, '{}'));
  await Promise.resolve();
  assert.equal(reopened.card().stateJson, '{}');
  assert.equal(h.saves.length, 1);
  reopened.unmount();
});


test('#2387 round3: stale pendingAsksBySession does not clobber thread state when editing in RequestSheet', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['second-field', 'edit-first']) {
    const h = terminalSubmitHarness(t);
    const id = `r3-stale-${mode}`;
    const threadView = h.mountThread(h.blockingForm(id, '{}'));
    const sheetView = h.mountSheet(h.blockingForm(id, '{}'));

    all(sheetView.page, 'TextInput')[0].onChange[0]('hello');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'hello' }, true]], mode);

    // Host entry.update updates store.threads (remounting thread card), while pendingAsksBySession stays '{}'.
    const updated = h.blockingForm(id, JSON.stringify({ first: 'hello' }));
    const nextRow = { id: `row-${id}`, revision: 1, entries: [{ id, kind: 'genui', genUi: updated }] };
    h.store.threads['chat/bot'] = { entries: nextRow.entries };
    const threadView2 = h.mountThread(updated);
    threadView.unmount();

    if (mode === 'second-field') {
      all(sheetView.page, 'TextInput')[1].onChange[0]('world');
      t.mock.timers.tick(350);
      await Promise.resolve();
      assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'hello', second: 'world' }, mode);
      assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'hello', second: 'world' }, mode);
      assert.deepEqual(h.saves, [
        ['chat/bot', id, { first: 'hello' }, true],
        ['chat/bot', id, { first: 'hello', second: 'world' }, true],
      ], mode);
    } else {
      all(sheetView.page, 'TextInput')[0].onChange[0]('hello2');
      t.mock.timers.tick(350);
      await Promise.resolve();
      assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'hello2' }, mode);
      assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'hello2' }, mode);
      assert.deepEqual(h.saves, [
        ['chat/bot', id, { first: 'hello' }, true],
        ['chat/bot', id, { first: 'hello2' }, true],
      ], mode);
    }

    sheetView.unmount();
    threadView2.unmount();
  }
});

test('#2387 round3: opening RequestSheet and YuyuInboxDetailPage after thread save keeps saved draft in all views', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = terminalSubmitHarness(t);
  const id = 'r3-thread-then-sheet-overview';

  const threadView = h.mountThread(h.blockingForm(id, '{}'));
  all(threadView.page, 'TextInput')[0].onChange[0]('hello');
  t.mock.timers.tick(350);
  await Promise.resolve();
  assert.deepEqual(h.saves, [['chat/bot', id, { first: 'hello' }, true]]);

  // Host echo advances store.threads to {"first":"hello"} while pendingAsksBySession still holds "{}".
  const threadView2 = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'hello' })));
  threadView.unmount();

  const sheetView = h.mountSheet(h.blockingForm(id, '{}'));
  assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'hello' });
  assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'hello' });

  const overviewView = h.mountInbox(h.blockingForm(id, '{}'));
  assert.deepEqual(JSON.parse(overviewView.card().stateJson), { first: 'hello' });
  assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'hello' });
  assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'hello' });

  overviewView.unmount();
  sheetView.unmount();
  threadView2.unmount();

  // Even after all views unmount (clean record evicted), reopening RequestSheet/YuyuInboxDetailPage reads thread state.
  const reopenedSheet = h.mountSheet(h.blockingForm(id, '{}'));
  assert.deepEqual(JSON.parse(reopenedSheet.card().stateJson), { first: 'hello' });
  reopenedSheet.unmount();
});

test('#2387 round3: saving in RequestSheet without a loaded thread updates pendingAsksBySession immutably', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const GenUiCard = interactiveCard();
  const scope = {
    ...parts,
    ...requests,
    ...requestFeedback,
    botAsksText,
    pendingErrorMessage,
    yuyuUiCopy,
    GenUiCard,
    ArtifactViewerPage: () => {},
    showSwitchedTitle: () => {},
    showAppToast() {},
    HOST_FOREGROUND_KEY: 'hostForeground',
  };
  for (const file of [
    'theme/OverviewStrings',
    'theme/ProjectStrings',
    'theme/BotStrings',
    'theme/SessionStrings',
    'components/RequestCopy',
    'components/ArtifactLinkHosts',
    'components/ReviewItemTitle',
    'components/RequestDock',
    'components/RequestSheet',
  ]) {
    Object.assign(scope, load(file + '.ets', scope));
  }

  const wireCalls = [];
  const saveClient = {
    wire: {
      genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }),
    },
    call: async req => {
      wireCalls.push(req);
      return {};
    },
  };
  const id = 'r3-sheet-only-real-save';
  const genUi = {
    id,
    title: 'Choose',
    status: 'waiting',
    interaction: 'blocking',
    stateJson: '{}',
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
  };
  const item = {
    id: 'need',
    kind: 'session',
    title: 'Design',
    sessionId: 'chat/bot',
    hostId: 'chat',
    hostName: 'Chat',
    hostOnline: true,
    projectName: 'Design',
    folder: '',
    askedAt: 0,
    agentIds: [],
  };
  const store = Object.assign(openApp(new Map(), requests).store, {
    textSizeIndex: 2,
    isHostConnected: () => true,
    refreshPendingAsks() {},
    swarmCoordinatorIdFor: () => null,
    scheduleNotificationSync() {},
    overviewResolutionScope: host => host,
    globalNeedItems: () => [item],
    workflowOwner: () => 'owner',
    openArtifactLink() {},
    dropArtifactLink() {},
    target: sid => ({
      id: sid.split('/')[1],
      client: saveClient,
    }),
  });
  // Intentionally do NOT populate store.threads['chat/bot'].
  assert.equal(store.threads['chat/bot'], undefined);

  [item.request] = kit.waitingOpenRequests([{ id, kind: 'genui', genUi }]);
  store.setPendingAskState('chat/bot', {
    resolutionScope: 'chat',
    requests: [item.request],
    readKey: 'current',
    answeredHere: false,
    loading: false,
  });
  const pendingStateBefore = store.pendingAsksBySession['chat/bot'];
  const pendingReqBefore = pendingStateBefore.requests[0];
  const pendingEntryBefore = pendingReqBefore.entry;
  const pendingGenUiBefore = pendingEntryBefore.genUi;

  const openSheet = () => {
    let visible = true;
    const page = open(scope.RequestSheet, {
      ...ui,
      store,
      pagerCurrent: () => true,
      getUIContext: () => ({}),
      onDismiss: () => { visible = false; },
      onOpenArtifactLink() {},
      onOpenSession() {},
      onRevise() {},
      build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
    });
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    textOn(page);
    return {
      page,
      card: () => mountedComponent(page, GenUiCard),
      unmount: () => {
        visible = false;
        textOn(page);
        page.aboutToDisappear();
      },
    };
  };

  const first = openSheet();
  all(first.page, 'TextInput')[0].onChange[0]('hello');
  t.mock.timers.tick(350);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(wireCalls.length, 1);
  assert.deepEqual(wireCalls[0].state, { first: 'hello' });

  // AppStore.genUiSaveState must replace pendingAsksBySession entry with new objects (no in-place mutation).
  const pendingStateAfter = store.pendingAsksBySession['chat/bot'];
  const pendingReqAfter = pendingStateAfter.requests[0];
  const pendingEntryAfter = pendingReqAfter.entry;
  const pendingGenUiAfter = pendingEntryAfter.genUi;
  assert.notEqual(pendingStateAfter, pendingStateBefore);
  assert.notEqual(pendingReqAfter, pendingReqBefore);
  assert.notEqual(pendingEntryAfter, pendingEntryBefore);
  assert.notEqual(pendingGenUiAfter, pendingGenUiBefore);
  assert.equal(pendingGenUiBefore.stateJson, '{}');
  assert.deepEqual(JSON.parse(pendingGenUiAfter.stateJson), { first: 'hello' });

  first.unmount();

  // Reopen RequestSheet directly from pendingAsksBySession (thread still absent): saved draft stays visible.
  item.request = pendingReqAfter;
  const reopened = openSheet();
  assert.deepEqual(JSON.parse(reopened.card().stateJson), { first: 'hello' });
  reopened.unmount();
});

test('#2387 round3: terminal status in store.threads stops saves in RequestSheet and YuyuInboxDetailPage', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const status of ['submitted', 'dismissed', 'expired']) {
    for (const surface of ['sheet', 'overview']) {
      const h = terminalSubmitHarness(t);
      const id = `r3-term-${surface}-${status}`;
      const view = surface === 'sheet'
        ? h.mountSheet(h.blockingForm(id, '{}'))
        : h.mountInbox(h.blockingForm(id, '{}'));

      all(view.page, 'TextInput')[0].onChange[0]('alpha');

      // Thread copy transitions to terminal while pendingAsksBySession still says waiting.
      const settled = { ...h.blockingForm(id, '{}'), status };
      h.store.activeSessionId = 'chat/bot';
      h.store.readySession = 'chat/bot';
      h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: settled }] };

      assert.equal(view.card().isSettled(), true, `${surface}/${status}`);
      t.mock.timers.tick(350);
      await Promise.resolve();
      view.unmount();
      assert.equal(h.saves.length, 0, `${surface}/${status}`);
    }
  }
});

test('#2387 round3: YuyuInboxDetailPage locks form and clears owed draft when submit or dismiss returns gone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const action of ['submit', 'dismiss']) {
    const h = terminalSubmitHarness(t);
    const id = `r3-overview-gone-${action}`;
    h.setNextSaveOk(false);
    if (action === 'submit') {
      h.setSubmitImpl(async () => ({ gone: true }));
    } else {
      h.setDismissImpl(async () => ({ gone: true }));
    }

    const first = h.mountInbox(h.blockingForm(id, '{}'));
    all(first.page, 'TextInput')[0].onChange[0]('alpha');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, false]], action);

    if (action === 'submit') {
      await first.card().triggerSubmit('submit');
      assert.equal(h.submits.length, 1, action);
    } else {
      await first.card().triggerDismiss();
      assert.equal(h.dismisses.length, 1, action);
    }

    // Form must be locked immediately after gone reply.
    all(first.page, 'TextInput')[1].onChange[0]('beta');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha' }, action);

    first.unmount();

    // Reopening must not bring back old draft or retry saving it.
    h.setNextSaveOk(true);
    const reopened = h.mountInbox(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.equal(reopened.card().stateJson, '{}', action);
    assert.equal(h.saves.length, 1, action);
    reopened.unmount();
  }
});


test('#2387 round4: saving a GenUI draft keeps RequestSheet identity stable and only redraws on request or status change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const inlineItemRequest of [true, false]) {
    const GenUiCard = interactiveCard();
    const securityLock = { isLocked: false, lockCount: 0 };
    const accountSession = { sessionGeneration: 1 };
    const scope = {
      ...parts,
      ...requests,
      ...requestFeedback,
      botAsksText,
      pendingErrorMessage,
      yuyuUiCopy,
      needCardIdentity,
      securityLock,
      accountSession,
      accountScopeKey: () => 'test-account',
      GenUiCard,
      ArtifactViewerPage: () => {},
      showSwitchedTitle: () => {},
      showAppToast() {},
      HOST_FOREGROUND_KEY: 'hostForeground',
    };
    for (const file of [
      'theme/OverviewStrings',
      'theme/ProjectStrings',
      'theme/BotStrings',
      'theme/SessionStrings',
      'components/RequestCopy',
      'components/ArtifactLinkHosts',
      'components/ReviewItemTitle',
      'components/RequestDock',
      'components/RequestSheet',
    ]) {
      Object.assign(scope, load(file + '.ets', scope));
    }

    const id = `r4-sheet-stable-${inlineItemRequest ? 'with-req' : 'fallback-req'}`;
    const makeGenUi = (overrides = {}) => ({
      id,
      title: 'Choose',
      status: 'waiting',
      interaction: 'blocking',
      stateJson: '{}',
      initialStateJson: '{}',
      mode: 'spec',
      specBody: [{ type: 'input', bind: 'first' }, { type: 'input', bind: 'second' }],
      specFooterActions: [{ id: 'go', actionId: 'submit', label: 'Send' }],
      ...overrides,
    });
    const baseItem = () => {
      const pendingReq = store.pendingAsksBySession['chat/bot']?.requests?.[0];
      return {
        id: 'need',
        kind: 'session',
        title: 'Design',
        sessionId: 'chat/bot',
        hostId: 'chat',
        hostName: 'Chat',
        hostOnline: true,
        projectName: 'Design',
        folder: '',
        askedAt: 0,
        agentIds: [],
        request: inlineItemRequest ? pendingReq : undefined,
      };
    };

    const wireCalls = [];
    const saveClient = {
      wire: { genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }) },
      call: async req => {
        wireCalls.push(req);
        return {};
      },
    };
    const store = Object.assign(openApp(new Map(), requests).store, {
      textSizeIndex: 2,
      foreground: true,
      requestSheetOpen: true,
      requestSheetVisit: 1,
      isHostConnected: () => true,
      hostOnline: () => true,
      hostPairingKey: host => `pair-${host}`,
      hostConnectionGeneration: () => 1,
      refreshPendingAsks() {},
      swarmCoordinatorIdFor: () => null,
      scheduleNotificationSync() {},
      overviewResolutionScope: host => host,
      globalNeedItems: () => [baseItem()],
      workflowOwner: () => 'owner',
      openArtifactLink() {},
      dropArtifactLink() {},
      target: sid => ({
        id: sid.split('/')[1],
        client: saveClient,
      }),
    });

    const initialReq = kit.waitingOpenRequests([{ id, kind: 'genui', genUi: makeGenUi() }])[0];
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [initialReq],
      readKey: 'current',
      answeredHere: false,
      loading: false,
    });

    let visible = true;
    const page = open(scope.RequestSheet, {
      ...ui,
      store,
      getUIContext: () => ({}),
      onDismiss: () => { visible = false; },
      onOpenArtifactLink() {},
      onOpenSession() {},
      onRevise() {},
      build() { if (visible) scope.RequestSheet.struct.prototype.build.call(this); },
    });
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    textOn(page);

    const cardBefore = mountedComponent(page, GenUiCard);
    const redrawsBefore = page.redraws;
    const pagerGuardBefore = page.pagerCurrent;
    assert.equal(typeof pagerGuardBefore, 'function', String(inlineItemRequest));
    assert.equal(pagerGuardBefore(), true, String(inlineItemRequest));

    // Auto-save updates pendingAsksBySession with new stateJson.
    all(page, 'TextInput')[0].onChange[0]('hello');
    t.mock.timers.tick(350);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(wireCalls.length, 1, String(inlineItemRequest));
    const savedStateJson = store.pendingAsksBySession['chat/bot'].requests[0].entry.genUi.stateJson;
    assert.deepEqual(JSON.parse(savedStateJson), { first: 'hello' }, String(inlineItemRequest));

    // Trigger @ObjectLink @Watch('onItemsChanged') -> protectPager() -> ForEach redraw check.
    textOn(page);
    assert.equal(page.redraws, redrawsBefore, `save must not redraw RequestSheet (${inlineItemRequest})`);
    assert.equal(page.pagerCurrent, pagerGuardBefore, `save must not invalidate pagerCurrent (${inlineItemRequest})`);
    assert.equal(pagerGuardBefore(), true, `concurrent submit check must stay valid (${inlineItemRequest})`);
    assert.equal(mountedComponent(page, GenUiCard), cardBefore, `GenUiCard must not rebuild (${inlineItemRequest})`);
    // needCardIdentity must not mutate original request objects.
    assert.equal(store.pendingAsksBySession['chat/bot'].requests[0].entry.genUi.stateJson, savedStateJson);

    // Replacing the request with a changed status or form content MUST redraw and invalidate the old guard.
    const changedEntry = { id, kind: 'genui', genUi: makeGenUi({ stateJson: savedStateJson, title: 'Updated' }) };
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [kit.waitingOpenRequests([changedEntry])[0]],
      readKey: 'next-title',
      answeredHere: false,
      loading: false,
    });
    textOn(page);
    assert.equal(page.redraws, redrawsBefore + 1, `title change must redraw (${inlineItemRequest})`);
    assert.equal(pagerGuardBefore(), false, `title change must invalidate old pager guard (${inlineItemRequest})`);

    const guardAfterTitle = page.pagerCurrent;
    const redrawsAfterTitle = page.redraws;
    const expiredReq = {
      ...store.pendingAsksBySession['chat/bot'].requests[0],
      entry: { id, kind: 'genui', genUi: makeGenUi({ stateJson: savedStateJson, title: 'Updated', status: 'expired' }) },
    };
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [expiredReq],
      readKey: 'expired',
      answeredHere: false,
      loading: false,
    });
    textOn(page);
    assert.equal(page.redraws, redrawsAfterTitle + 1, `status change must redraw (${inlineItemRequest})`);
    assert.equal(guardAfterTitle(), false, `status change must invalidate old pager guard (${inlineItemRequest})`);

    visible = false;
    textOn(page);
    page.aboutToDisappear();
  }
});

test('#2387 round4: closed or stale session thread does not mask newer pendingAsksBySession content', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const surface of ['sheet', 'overview']) {
    const h = terminalSubmitHarness(t);
    const id = `r4-closed-thread-${surface}`;

    // 1. User visits the session while the form has {"first":"v1"}, then closes the session.
    h.store.activeSessionId = 'chat/bot';
    h.store.readySession = 'chat/bot';
    const threadView = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'v1' })));
    assert.deepEqual(JSON.parse(threadView.card().stateJson), { first: 'v1' }, surface);
    threadView.unmount();
    h.store.closeSession();
    assert.equal(h.store.activeSessionId, null, surface);
    assert.equal(h.store.readySession, null, surface);
    assert.ok(h.store.threads['chat/bot'], 'closed session keeps cached thread in store.threads');

    // 2. Host updates the form to {"first":"v2"}, which arrives in pendingAsksBySession.
    const view = surface === 'sheet'
      ? h.mountSheet(h.blockingForm(id, JSON.stringify({ first: 'v2' })))
      : h.mountInbox(h.blockingForm(id, JSON.stringify({ first: 'v2' })));
    assert.deepEqual(JSON.parse(view.card().stateJson), { first: 'v2' }, surface);

    // 3. Typing the second field saves {"first":"v2","second":"world"}, not stale v1.
    all(view.page, 'TextInput')[1].onChange[0]('world');
    t.mock.timers.tick(350);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'v2', second: 'world' }, true]], surface);
    view.unmount();
  }

  // Also check unready active session and staleAskThreads (e.g. after re-pairing same hostId).
  for (const mode of ['not-ready', 'stale-thread']) {
    const h = terminalSubmitHarness(t);
    const id = `r4-thread-guard-${mode}`;
    const staleEntry = h.blockingForm(id, JSON.stringify({ first: 'old-pair' }));
    h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: staleEntry }] };
    h.store.activeSessionId = 'chat/bot';
    h.store.readySession = mode === 'not-ready' ? null : 'chat/bot';
    if (mode === 'stale-thread') {
      h.store.forgetRequestScope('chat');
    }

    const view = h.mountSheet(h.blockingForm(id, JSON.stringify({ first: 'fresh' })));
    assert.deepEqual(JSON.parse(view.card().stateJson), { first: 'fresh' }, mode);
    view.unmount();
  }
});

test('#2387 round4: gone reply in YuyuInboxDetailPage disables controls and blocks repeat submit/dismiss/reset without showing settled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const action of ['submit', 'dismiss']) {
    const h = terminalSubmitHarness(t);
    const id = `r4-overview-lock-${action}`;
    if (action === 'submit') {
      h.setSubmitImpl(async () => ({ gone: true }));
    } else {
      h.setDismissImpl(async () => ({ gone: true }));
    }

    const richForm = {
      id,
      title: 'Review',
      status: 'waiting',
      interaction: 'blocking',
      stateJson: '{}',
      initialStateJson: '{}',
      mode: 'spec',
      specBody: [
        { type: 'input', bind: 'first' },
        { type: 'textarea', bind: 'notes' },
        { type: 'toggle', bind: 'agree', label: 'Agree' },
        { type: 'slider', bind: 'score', label: 'Score', min: 0, max: 10 },
        { type: 'button', label: 'Inline send', actionId: 'inline' },
      ],
      specFooterActions: [
        { id: 'send', actionId: 'submit', label: 'Send now' },
      ],
    };

    const view = h.mountInbox(richForm);
    all(view.page, 'TextInput')[0].onChange[0]('alpha');
    assert.equal(all(view.page, 'TextInput')[0].enabled?.[0], true, action);

    if (action === 'submit') {
      await view.card().triggerSubmit('submit');
      assert.equal(h.submits.length, 1, action);
    } else {
      await view.card().triggerDismiss();
      assert.equal(h.dismisses.length, 1, action);
    }

    // Must NOT mark isSettled() (otherwise build() would render RequestDoneLine as submitted/dismissed).
    assert.equal(view.card().isSettled(), false, action);

    // Every input control and every button (inline + Dismiss + Reset + footer submit) must be disabled.
    assert.equal(all(view.page, 'TextInput').every(n => n.enabled?.[0] === false), true, `${action}: TextInput disabled`);
    assert.equal(all(view.page, 'TextArea').every(n => n.enabled?.[0] === false), true, `${action}: TextArea disabled`);
    assert.equal(all(view.page, 'Toggle').every(n => n.enabled?.[0] === false), true, `${action}: Toggle disabled`);
    assert.equal(all(view.page, 'Slider').every(n => n.enabled?.[0] === false), true, `${action}: Slider disabled`);
    const buttons = all(view.page, 'Button');
    assert.ok(buttons.length >= 4, `${action}: expected inline + dismiss + reset + footer buttons`);
    assert.equal(buttons.every(n => n.enabled?.[0] === false), true, `${action}: all buttons disabled`);

    // Repeat submit, dismiss, and reset must be no-ops.
    await view.card().triggerSubmit('submit');
    await view.card().triggerDismiss();
    view.card().resetState();
    assert.equal(h.submits.length, action === 'submit' ? 1 : 0, `${action}: no repeat submit`);
    assert.equal(h.dismisses.length, action === 'dismiss' ? 1 : 0, `${action}: no repeat dismiss`);
    assert.deepEqual(JSON.parse(view.card().stateJson), { first: 'alpha' }, `${action}: reset blocked`);

    // A second view opening the same still-mounted locked card initializes locked too.
    const secondView = h.mountSheet(richForm);
    assert.equal(all(secondView.page, 'TextInput')[0].enabled?.[0], false, `${action}: second mount starts locked`);
    secondView.unmount();

    // Switching the same card component to another open card clears the lock.
    const card = view.card();
    card.entry = h.blockingForm(`${id}-other`, '{}');
    card.syncFromEntry();
    assert.equal(all(card, 'TextInput')[0].enabled?.[0], true, `${action}: switched card unlocked`);

    view.unmount();
  }

  // HTML mode form must also render readOnly=true after gone while keeping isSettled() === false.
  const h = terminalSubmitHarness(t);
  const htmlId = 'r4-overview-lock-html';
  h.setSubmitImpl(async () => ({ gone: true }));
  const htmlForm = {
    id: htmlId,
    title: 'Web form',
    status: 'waiting',
    interaction: 'blocking',
    stateJson: '{}',
    initialStateJson: '{}',
    mode: 'html',
    html: '<form><input /></form>',
  };
  const view = h.mountInbox(htmlForm);
  assert.match(view.card().preparedHtml(), /var readOnly=false;/);
  await view.card().triggerSubmit('submit');
  assert.equal(view.card().isSettled(), false);
  assert.match(view.card().preparedHtml(), /var readOnly=true;/);
  await view.card().triggerSubmit('submit');
  await view.card().triggerDismiss();
  assert.equal(h.submits.length, 1);
  assert.equal(h.dismisses.length, 0);
  view.unmount();
});

test('#2387 round4: AppStore.genUiSaveState skips pendingAsksBySession writeback when pending state, client, or status changed in flight', async () => {
  const id = 'r4-save-guard';
  const makeReq = (stateJson, status = 'waiting') => ({
    id,
    kind: 'genui',
    entryId: id,
    calm: false,
    answeredInline: true,
    closesOnExpire: true,
    entry: {
      id,
      kind: 'genui',
      genUi: {
        id,
        title: 'Choose',
        status,
        interaction: 'blocking',
        stateJson,
        initialStateJson: '{}',
        mode: 'spec',
      },
    },
  });

  // Case 1: pendingAsksBySession updated while save is in flight -> must not overwrite newer snapshot.
  {
    const { store } = openApp(new Map(), requests);
    store.swarmCoordinatorIdFor = () => null;
    store.scheduleNotificationSync = () => {};
    let resolveCall;
    const clientA = {
      wire: { genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }) },
      call: () => new Promise(resolve => { resolveCall = resolve; }),
    };
    store.target = () => ({ id: 'bot', client: clientA });
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [makeReq('{}')],
      readKey: 'v1',
      answeredHere: false,
      loading: false,
    });

    const saving = store.genUiSaveState('chat/bot', id, { first: 'old-save' });
    const newerPending = {
      resolutionScope: 'chat',
      requests: [makeReq(JSON.stringify({ first: 'remote-new' }))],
      readKey: 'v2',
      answeredHere: false,
      loading: false,
    };
    store.setPendingAskState('chat/bot', newerPending);
    resolveCall({});
    assert.equal(await saving, true);
    assert.equal(store.pendingAsksBySession['chat/bot'], newerPending);
    assert.deepEqual(JSON.parse(store.pendingAsksBySession['chat/bot'].requests[0].entry.genUi.stateJson), { first: 'remote-new' });
  }

  // Case 2: host connection/client changed while save is in flight -> must not write back.
  {
    const { store } = openApp(new Map(), requests);
    store.swarmCoordinatorIdFor = () => null;
    store.scheduleNotificationSync = () => {};
    let resolveCall;
    const clientA = {
      wire: { genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }) },
      call: () => new Promise(resolve => { resolveCall = resolve; }),
    };
    const clientB = {
      wire: { genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }) },
      call: async () => ({}),
    };
    let activeClient = clientA;
    store.target = () => ({ id: 'bot', client: activeClient });
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [makeReq('{}')],
      readKey: 'v1',
      answeredHere: false,
      loading: false,
    });
    const pendingBefore = store.pendingAsksBySession['chat/bot'];

    const saving = store.genUiSaveState('chat/bot', id, { first: 'from-client-a' });
    activeClient = clientB;
    resolveCall({});
    assert.equal(await saving, true);
    assert.equal(store.pendingAsksBySession['chat/bot'], pendingBefore);
    assert.equal(store.pendingAsksBySession['chat/bot'].requests[0].entry.genUi.stateJson, '{}');
  }

  // Case 3: request is no longer waiting/active -> must not write back.
  {
    const { store } = openApp(new Map(), requests);
    store.swarmCoordinatorIdFor = () => null;
    store.scheduleNotificationSync = () => {};
    const clientA = {
      wire: { genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }) },
      call: async () => ({}),
    };
    store.target = () => ({ id: 'bot', client: clientA });
    store.setPendingAskState('chat/bot', {
      resolutionScope: 'chat',
      requests: [makeReq('{}', 'submitted')],
      readKey: 'v1',
      answeredHere: false,
      loading: false,
    });
    const pendingBefore = store.pendingAsksBySession['chat/bot'];
    assert.equal(await store.genUiSaveState('chat/bot', id, { first: 'late' }), true);
    assert.equal(store.pendingAsksBySession['chat/bot'], pendingBefore);
    assert.equal(store.pendingAsksBySession['chat/bot'].requests[0].entry.genUi.stateJson, '{}');
  }
});


test('#2414: HTML direct submit preserves draft on failure/offline, clears on success, and locked card ignores writes while accepting resize', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());
  const settleAsync = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  const makeHtmlEntry = (id, stateJson = '{}', status = 'waiting') => ({
    id,
    title: 'HTML Form',
    status,
    interaction: 'blocking',
    stateJson,
    initialStateJson: '{}',
    mode: 'html',
    html: '<html><body><form></form></body></html>',
  });

  // 1. Direct HTML submit (no prior saveState) times out online -> backs up immediately once without disconnecting;
  // if backup also fails, background/lock flushes owed draft once (deduped across signals), and retry submit succeeds without trailing saves.
  {
    const h = terminalSubmitHarness(t);
    const id = 'html-submit-fail';
    h.setSubmitImpl(async () => ({ failure: 'Timed out', failureCode: 'timeout' }));
    h.setNextSaveOk(false);

    const view = h.mountSheet(makeHtmlEntry(id));
    const card = view.card();
    card.handleBridgeMessage(JSON.stringify({
      type: 'submit',
      action: 'approve',
      state: { note: 'filled-in-html' },
      label: 'Approve',
    }));
    await settleAsync();

    assert.equal(h.submits.length, 1);
    assert.deepEqual(h.submits[0][3], { note: 'filled-in-html' });
    // Immediate backup save ran right after online timeout (and failed here -> stays owed).
    assert.deepEqual(h.saves, [['chat/bot', id, { note: 'filled-in-html' }, false]]);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), true);
    assert.deepEqual(JSON.parse(card.stateJson), { note: 'filled-in-html' });
    assert.equal(card.isLocked(), false);

    // Background + lock signals back-to-back flush the owed draft exactly once.
    h.setNextSaveOk(true);
    card.appInactive = true;
    card.onForegroundChanged();
    card.hostForeground = false;
    card.onForegroundChanged();
    await settleAsync();
    assert.deepEqual(h.saves, [
      ['chat/bot', id, { note: 'filled-in-html' }, false],
      ['chat/bot', id, { note: 'filled-in-html' }, true],
    ]);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), false);

    // Return to foreground, retry submit succeeds -> card locks and never saves again.
    card.appInactive = false;
    card.hostForeground = true;
    card.onForegroundChanged();
    h.setSubmitImpl(async () => ({}));
    card.handleBridgeMessage(JSON.stringify({
      type: 'submit',
      action: 'approve',
      state: { note: 'filled-in-html' },
    }));
    await settleAsync();
    assert.equal(h.submits.length, 2);
    assert.equal(card.isLocked(), true);
    assert.equal(h.saves.length, 2);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), false);
    view.unmount();
  }

  // 2. Direct HTML submit while offline records draft and flushes once when back online.
  {
    const h = terminalSubmitHarness(t);
    const id = 'html-submit-offline';
    h.setConnected(false);
    const view = h.mountThread(makeHtmlEntry(id), { online: false });
    view.card().handleBridgeMessage(JSON.stringify({
      type: 'submit',
      action: 'ship',
      state: { note: 'offline-note' },
    }));
    await Promise.resolve();
    assert.equal(h.submits.length, 0);
    assert.equal(h.saves.length, 0);
    assert.deepEqual(JSON.parse(view.card().stateJson), { note: 'offline-note' });

    h.setConnected(true);
    view.page.online = true;
    textOn(view.page);
    await Promise.resolve();
    assert.deepEqual(h.saves, [['chat/bot', id, { note: 'offline-note' }, true]]);
    view.unmount();
  }

  // 3. Successful HTML direct submit settles card: reconnect never saves, locked card ignores saveState/submit/dismiss but accepts resize.
  {
    const h = terminalSubmitHarness(t);
    const id = 'html-submit-ok-and-locked';
    const view = h.mountInbox(makeHtmlEntry(id));
    const card = view.card();
    h.setSubmitImpl(async () => ({ gone: true }));

    card.handleBridgeMessage(JSON.stringify({
      type: 'submit',
      action: 'confirm',
      state: { note: 'final-answer' },
    }));
    await settleAsync();

    assert.equal(h.submits.length, 1);
    assert.equal(card.isLocked(), true);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), false);

    // Locked card ignores saveState, submit, and dismiss without mutating stateJson.
    card.handleBridgeMessage(JSON.stringify({ type: 'saveState', state: { note: 'clobber' } }));
    card.handleBridgeMessage(JSON.stringify({ type: 'submit', action: 'confirm', state: { note: 'clobber2' } }));
    card.handleBridgeMessage(JSON.stringify({ type: 'dismiss' }));
    t.mock.timers.tick(500);
    await Promise.resolve();
    assert.deepEqual(JSON.parse(card.stateJson), { note: 'final-answer' });
    assert.equal(h.submits.length, 1);
    assert.equal(h.dismisses.length, 0);
    assert.equal(h.saves.length, 0);

    // Resize is still accepted while locked.
    card.handleBridgeMessage(JSON.stringify({ type: 'resize', height: 420 }));
    assert.equal(card.htmlDynamicHeight, 420);

    // Reconnect does not trigger trailing saveState.
    h.setConnected(false);
    card.online = false;
    card.onOnlineChanged();
    h.setConnected(true);
    card.online = true;
    card.onOnlineChanged();
    await Promise.resolve();
    assert.equal(h.saves.length, 0);
    view.unmount();
  }
});

test('#2414: HTML card pushes external and sibling-view state updates over hostPort without echoing its own messages or unchanged state', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());

  const ports = [];
  class MockWebController {
    createWebMessagePorts() {
      const sent = [];
      let handler = null;
      const host = {
        sent,
        closed: false,
        onMessageEvent(fn) { handler = fn; },
        postMessageEvent(raw) { sent.push(JSON.parse(raw)); },
        close() { host.closed = true; },
        receive(msg) { handler?.(JSON.stringify(msg)); },
      };
      ports.push(host);
      return [host, {}];
    }
    postMessage() {}
    loadUrl() {}
  }

  const GenUiCard = interactiveCard({ webview: { WebviewController: MockWebController } });
  const saves = [];
  const makeEntry = (stateJson = '{}') => ({
    id: 'html-sync',
    title: 'Sync Form',
    status: 'waiting',
    interaction: 'blocking',
    stateJson,
    initialStateJson: '{}',
    mode: 'html',
    html: '<html><body></body></html>',
  });

  const viewA = open(GenUiCard, {
    ...ui,
    hostId: 'h1',
    sessionId: 'h1/s1',
    entry: makeEntry(JSON.stringify({ a: '1', b: '2' })),
    online: true,
    onSaveState: async (entryId, state) => { saves.push([entryId, state]); return true; },
  });
  const viewB = open(GenUiCard, {
    ...ui,
    hostId: 'h1',
    sessionId: 'h1/s1',
    entry: makeEntry(JSON.stringify({ a: '1', b: '2' })),
    online: true,
    onSaveState: async (entryId, state) => { saves.push([entryId, state]); return true; },
  });
  viewA.attachGenUiPort();
  viewB.attachGenUiPort();
  const [portA, portB] = ports;

  // Initial attach with unchanged state does not send a redundant message.
  assert.deepEqual(portA.sent, []);
  assert.deepEqual(portB.sent, []);

  // WebView A reports saveState: A must NOT echo back to portA, while sibling view B receives it on portB.
  portA.receive({ type: 'saveState', state: { b: '2', a: 'from-A' } });
  assert.deepEqual(portA.sent, []);
  assert.deepEqual(portB.sent, [{ type: 'state', state: { a: 'from-A', b: '2' } }]);

  // Re-sending equivalent state with reordered keys sends nothing to either port.
  portA.receive({ type: 'saveState', state: { a: 'from-A', b: '2' } });
  assert.deepEqual(portA.sent, []);
  assert.equal(portB.sent.length, 1);

  t.mock.timers.tick(300);
  await Promise.resolve();
  assert.deepEqual(saves, [['html-sync', { a: 'from-A', b: '2' }]]);

  // Remote update from host with changed state pushes to both HTML views.
  viewA.entry = makeEntry(JSON.stringify({ a: 'from-host', b: '2' }));
  viewA.syncFromEntry();
  assert.deepEqual(portA.sent, [{ type: 'state', state: { a: 'from-host', b: '2' } }]);
  assert.deepEqual(portB.sent, [
    { type: 'state', state: { a: 'from-A', b: '2' } },
    { type: 'state', state: { a: 'from-host', b: '2' } },
  ]);

  // Duplicate remote sync with same canonical state (reordered keys) does not re-post.
  viewA.entry = makeEntry(JSON.stringify({ b: '2', a: 'from-host' }));
  viewA.syncFromEntry();
  assert.equal(portA.sent.length, 1);
  assert.equal(portB.sent.length, 2);

  viewA.aboutToDisappear();
  viewB.aboutToDisappear();
});

test('#2414: switching the same GenUiCard instance from Card A to Card B flushes Card A to its original target even when props already belong to Card B', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());

  const GenUiCard = interactiveCard();
  const saves = [];
  const liveByKey = new Map();
  const connectedByHost = { hA: true, hB: false };
  const store = {
    isHostConnected: hostId => connectedByHost[hostId] === true,
    liveThreadGenUiEntry: (sid, eid) => liveByKey.get(`${sid}:${eid}`),
  };

  const entryA = {
    id: 'card-A',
    title: 'Card A',
    status: 'waiting',
    interaction: 'blocking',
    stateJson: '{}',
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }],
  };
  const entryB = {
    id: 'card-B',
    title: 'Card B',
    status: 'waiting',
    interaction: 'blocking',
    stateJson: JSON.stringify({ first: 'initial-B' }),
    initialStateJson: JSON.stringify({ first: 'initial-B' }),
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }],
  };
  liveByKey.set('hA/sessA:card-A', entryA);
  liveByKey.set('hB/sessB:card-B', entryB);

  const card = open(GenUiCard, {
    ...ui,
    store,
    hostId: 'hA',
    sessionId: 'hA/sessA',
    entry: entryA,
    online: true,
    readLiveEntry: (sid, eid) => liveByKey.get(`${sid}:${eid}`),
    onSaveState: async (entryId, state) => { saves.push(['hA/sessA', entryId, state]); return true; },
  });

  // Edit Card A inside the 350ms debounce window (not flushed yet).
  card.writeKey('first', 'unsaved-A');
  t.mock.timers.tick(100);
  assert.equal(saves.length, 0);

  // Swap props in-place to Card B (different session, offline host B, different onSaveState) before syncFromEntry fires.
  card.hostId = 'hB';
  card.sessionId = 'hB/sessB';
  card.entry = entryB;
  card.online = false;
  card.onSaveState = async (entryId, state) => { saves.push(['hB/sessB', entryId, state]); return true; };
  // Even if onOnlineChanged fires before syncFromEntry, it must not flip Card A offline.
  card.onOnlineChanged();
  card.syncFromEntry();
  await Promise.resolve();

  // Card A's pending draft must flush immediately to hA/sessA + card-A, NEVER to hB/sessB or card-B.
  assert.deepEqual(saves, [['hA/sessA', 'card-A', { first: 'unsaved-A' }]]);
  assert.deepEqual(JSON.parse(card.stateJson), { first: 'initial-B' });

  // No duplicate save fires when the original 350ms timer window elapses.
  t.mock.timers.tick(500);
  await Promise.resolve();
  assert.equal(saves.length, 1);

  card.aboutToDisappear();
});

test('#2414: late submit or dismiss replies from Card A do not lock, spin, or toast on Card B after switching cards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());

  const toasts = [];
  const GenUiCard = interactiveCard({
    showAppToast: (...args) => { toasts.push(args); },
  });

  const makeEntry = (id) => ({
    id,
    title: id,
    status: 'waiting',
    interaction: 'blocking',
    stateJson: '{}',
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'first' }],
  });

  // Case 1: Late successful submit on Card A must settle Card A without locking Card B.
  {
    let resolveSubmitA;
    const card = open(GenUiCard, {
      ...ui,
      hostId: 'h1',
      sessionId: 'h1/s1',
      entry: makeEntry('late-ok-A'),
      online: true,
      onSubmitAction: () => new Promise(resolve => { resolveSubmitA = resolve; }),
    });
    card.writeKey('first', 'from-A');
    const pendingSubmit = card.triggerSubmit('submit');
    t.mock.timers.tick(350);
    assert.equal(card.isBusy(), true);
    assert.equal(card.isSpinning('submit:submit'), true);

    // Switch to Card B while Card A's submit is still in flight.
    card.entry = makeEntry('late-ok-B');
    card.onSubmitAction = async () => true;
    card.syncFromEntry();

    // Card B must immediately be unlocked and not spinning.
    assert.equal(card.isBusy(), false);
    assert.equal(card.isSpinning('submit:submit'), false);
    assert.equal(card.isLocked(), false);

    // Card A's submit now resolves true: Card B remains editable and unlocked, while Card A settled.
    resolveSubmitA(true);
    await pendingSubmit;
    assert.equal(card.isLocked(), false);
    card.writeKey('first', 'still-editable-B');
    assert.deepEqual(JSON.parse(card.stateJson), { first: 'still-editable-B' });
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('h1/s1', 'late-ok-A')), false);
    card.aboutToDisappear();
  }

  // Case 2: Late failing dismiss on Card A must not toast on Card B or lock Card B.
  {
    let rejectDismissA;
    const card = open(GenUiCard, {
      ...ui,
      hostId: 'h1',
      sessionId: 'h1/s1',
      entry: makeEntry('late-err-A'),
      online: true,
      onDismiss: () => new Promise((_res, rej) => { rejectDismissA = rej; }),
    });
    const pendingDismiss = card.triggerDismiss();
    card.entry = makeEntry('late-err-B');
    card.syncFromEntry();

    rejectDismissA(new Error('network lost'));
    await pendingDismiss;
    assert.equal(toasts.length, 0);
    assert.equal(card.isLocked(), false);
    card.aboutToDisappear();
  }
});

test('#2414: backgrounding or locking screen flushes pending 350ms GenUI draft immediately once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());

  const GenUiCard = interactiveCard();
  const saves = [];
  const card = open(GenUiCard, {
    ...ui,
    hostId: 'h1',
    sessionId: 'h1/s1',
    entry: {
      id: 'bg-flush',
      title: 'Form',
      status: 'waiting',
      interaction: 'blocking',
      stateJson: '{}',
      initialStateJson: '{}',
      mode: 'spec',
      specBody: [{ type: 'input', bind: 'first' }],
    },
    online: true,
    onSaveState: async (entryId, state) => { saves.push([entryId, state]); return true; },
  });

  // 1. Screen lock / inactive flushes within the 350ms window; subsequent background transition does not duplicate.
  card.writeKey('first', 'before-lock');
  t.mock.timers.tick(50);
  assert.equal(saves.length, 0);

  card.appInactive = true;
  card.onForegroundChanged();
  card.hostForeground = false;
  card.onForegroundChanged();
  await Promise.resolve();
  assert.deepEqual(saves, [['bg-flush', { first: 'before-lock' }]]);

  t.mock.timers.tick(500);
  await Promise.resolve();
  assert.equal(saves.length, 1);

  // 2. Return to foreground, edit again, then background directly -> flushes immediately once.
  card.appInactive = false;
  card.hostForeground = true;
  card.onForegroundChanged();
  card.writeKey('first', 'before-bg');
  t.mock.timers.tick(50);
  assert.equal(saves.length, 1);

  card.hostForeground = false;
  card.onForegroundChanged();
  await Promise.resolve();
  assert.deepEqual(saves, [
    ['bg-flush', { first: 'before-lock' }],
    ['bg-flush', { first: 'before-bg' }],
  ]);

  card.aboutToDisappear();
});

test('#2414: AppStore clears GenUI drafts on session delete, host removal, and server switch, but keeps them on archive, sign-out, and account switch', async () => {
  kit.clearAllGenUiDrafts();
  try {
    const app = openApp(new Map(), {
      ...requests,
      LiveHost: {
        pairingKey: id => JSON.stringify(['official', id, 0]),
        forgetHost: async () => true,
        loadScopeHosts: async () => [],
      },
      accountSession: { state: { status: 'signedIn', reading: { account: { id: 'acct-1' } } } },
    });
    const { store } = app;
    store.clients.get('h1').close = () => {};
    store.connections.get('h1').disconnect = () => {};
    store.restoreHosts = async () => {};
    store.refreshDevices = async () => {};
    store.refreshFileDraftOwner = () => {};
    store.syncCacheOwner = () => {};
    store.closeUsage = () => {};
    store.clearAllPairingRequests = () => {};
    store.publishDeviceJoins = () => {};
    store.stopAllReadAheads = () => {};
    store.clearMcpInstalls = () => {};
    store.selectNewSessionDraft = () => {};
    store.shareArtifactTitles = () => {};

    const seedOwedDraft = (sessionId, entryId, value) => {
      const s = kit.sharedGenUiStateCoordinator.open({
        key: kit.genUiDraftKey(sessionId, entryId),
        initialState: {},
        status: 'waiting',
        online: false,
      });
      s.attach();
      s.editField('note', value);
      s.dispose(false);
    };

    const hasDraft = (sessionId, entryId) =>
      kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey(sessionId, entryId));

    seedOwedDraft('h1/s-archive', 'c1', 'keep-archived');
    seedOwedDraft('h1/s-del', 'c2', 'drop-deleted');
    seedOwedDraft('h1/s-stay', 'c3', 'drop-with-host');
    seedOwedDraft('h2/s-other', 'c4', 'keep-until-switch');

    // 1. Archive session must NOT clear GenUI drafts.
    store.sessions = [
      { id: 'h1/s-archive', hostId: 'h1', rawId: 's-archive', title: 'Arc', projectPath: '/p', updatedAt: 1 },
      { id: 'h1/s-del', hostId: 'h1', rawId: 's-del', title: 'Del', projectPath: '/p', updatedAt: 1 },
    ];
    await store.archiveSession('h1/s-archive');
    assert.equal(hasDraft('h1/s-archive', 'c1'), true);

    // 2. Sign-out and account switch do not clear GenUI drafts.
    store.signedInAccount = undefined;
    store.signedInAccount = 'acct-2';
    assert.equal(hasDraft('h1/s-archive', 'c1'), true);
    assert.equal(hasDraft('h1/s-del', 'c2'), true);

    // 3. True session delete clears ONLY that session's draft.
    const deleted = await store.deleteSession('h1/s-del');
    assert.equal(deleted, true);
    assert.equal(hasDraft('h1/s-del', 'c2'), false);
    assert.equal(hasDraft('h1/s-archive', 'c1'), true);
    assert.equal(hasDraft('h1/s-stay', 'c3'), true);
    assert.equal(hasDraft('h2/s-other', 'c4'), true);

    // 4. Removing computer (forgetPairing -> releaseHostDrafts) clears ONLY h1's drafts, keeping h2 intact.
    const forgotten = await store.forgetPairing('h1');
    assert.equal(forgotten, true);
    assert.equal(hasDraft('h1/s-archive', 'c1'), false);
    assert.equal(hasDraft('h1/s-stay', 'c3'), false);
    assert.equal(hasDraft('h2/s-other', 'c4'), true);

    // 5. Switching server (handleInstanceSwitched) clears all remaining drafts.
    await store.handleInstanceSwitched(null);
    assert.equal(hasDraft('h2/s-other', 'c4'), false);
    assert.equal(kit.sharedGenUiStateCoordinator.trackedCount(), 0);
  } finally {
    kit.clearAllGenUiDrafts();
  }
});


test('#2414 round2: cleared draft on still-mounted native GenUiCard reopens cleanly, skips stale flush on close, and ignores late pre-clear submit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());
  const settleAsync = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  // 1. Closing a cleared card that was never edited again must not flush the cleared draft.
  {
    const h = terminalSubmitHarness(t);
    const id = 'clear-native-close';
    const view = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'host-v1' })));
    all(view.page, 'TextInput')[0].onChange[0]('old-cleared');
    kit.clearGenUiDraftsForHost('chat');
    view.unmount();
    t.mock.timers.tick(500);
    await settleAsync();
    assert.equal(h.saves.length, 0);
  }

  // 2. Staying mounted after clear: remote update, edit, save, and submit all work without old-cleared text.
  {
    const h = terminalSubmitHarness(t);
    const id = 'clear-native-continue';
    const view = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'host-v1' })));
    const card = view.card();
    all(view.page, 'TextInput')[0].onChange[0]('old-cleared');
    kit.clearGenUiDraftsForHost('chat');

    // Host pushes new state after re-pair.
    const freshEntry = h.blockingForm(id, JSON.stringify({ first: 'host-v2' }));
    h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: freshEntry }] };
    card.entry = freshEntry;
    card.syncFromEntry();
    assert.deepEqual(JSON.parse(card.stateJson), { first: 'host-v2' });

    // User types second field -> saves fresh host value + new typing, never old-cleared.
    card.writeKey('second', 'fresh-typed');
    t.mock.timers.tick(350);
    await settleAsync();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'host-v2', second: 'fresh-typed' }, true]]);

    // User submits -> sends only fresh state and locks.
    await card.triggerSubmit('submit');
    assert.equal(h.submits.length, 1);
    assert.deepEqual(h.submits[0][3], { first: 'host-v2', second: 'fresh-typed' });
    assert.equal(card.isLocked(), true);
    view.unmount();
  }

  // 3. Direct submit right after clear (before syncFromEntry) submits host state, never old-cleared draft.
  {
    const h = terminalSubmitHarness(t);
    const id = 'clear-native-direct-submit';
    const view = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'host-clean' })));
    const card = view.card();
    card.writeKey('first', 'old-cleared');
    kit.clearGenUiDraftsForHost('chat');

    await card.triggerSubmit('submit');
    assert.equal(h.submits.length, 1);
    assert.deepEqual(h.submits[0][3], { first: 'host-clean' });
    assert.equal(h.saves.length, 0);
    view.unmount();
  }

  // 4. Submit in flight when cleared: late success or failure cannot lock, toast, or corrupt the reopened record.
  {
    const h = terminalSubmitHarness(t);
    const id = 'clear-native-inflight-submit';
    let resolveOldSubmit;
    h.setSubmitImpl(() => new Promise(resolve => { resolveOldSubmit = resolve; }));

    const view = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'host-v1' })));
    const card = view.card();
    card.writeKey('first', 'old-cleared');
    const oldSubmit = card.triggerSubmit('submit');
    await Promise.resolve();

    // Re-pair clears the draft while oldSubmit is still hanging.
    kit.clearGenUiDraftsForHost('chat');

    // User edits again -> reopens clean record from host-v1 and clears old spinner.
    card.writeKey('second', 'fresh-after-clear');
    assert.equal(card.isBusy(), false);
    assert.equal(card.isLocked(), false);
    assert.deepEqual(JSON.parse(card.stateJson), { first: 'host-v1', second: 'fresh-after-clear' });

    // Late resolution of pre-clear submit must not lock the reopened card or clear its owed draft.
    resolveOldSubmit({});
    await oldSubmit;
    await settleAsync();
    assert.equal(card.isLocked(), false);
    assert.equal(h.toasts.length, 0);

    t.mock.timers.tick(350);
    await settleAsync();
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'host-v1', second: 'fresh-after-clear' }, true]]);

    h.setSubmitImpl(async () => ({}));
    await card.triggerSubmit('submit');
    assert.equal(h.submits.length, 2);
    assert.deepEqual(h.submits[1][3], { first: 'host-v1', second: 'fresh-after-clear' });
    assert.equal(card.isLocked(), true);
    view.unmount();
  }
});

test('#2414 round2: cleared draft on still-mounted HTML GenUiCard reopens cleanly, syncs WebView, and never sends old draft', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());
  const settleAsync = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  const ports = [];
  class MockWebController {
    createWebMessagePorts() {
      const sent = [];
      let handler = null;
      const host = {
        sent,
        closed: false,
        onMessageEvent(fn) { handler = fn; },
        postMessageEvent(raw) { sent.push(JSON.parse(raw)); },
        close() { host.closed = true; },
        receive(msg) { handler?.(JSON.stringify(msg)); },
      };
      ports.push(host);
      return [host, {}];
    }
    postMessage() {}
    loadUrl() {}
  }

  const GenUiCard = interactiveCard({ webview: { WebviewController: MockWebController } });
  const makeHtml = (id, stateJson) => ({
    id,
    title: 'HTML Form',
    status: 'waiting',
    interaction: 'blocking',
    stateJson,
    initialStateJson: '{}',
    mode: 'html',
    html: '<html><body></body></html>',
  });

  // 1. After clear, remote update pushes clean state to WebView; subsequent edit, save, and submit work without stale text.
  {
    const saves = [];
    const submits = [];
    const card = open(GenUiCard, {
      ...ui,
      hostId: 'h1',
      sessionId: 'h1/s1',
      entry: makeHtml('clear-html-1', JSON.stringify({ note: 'host-v1' })),
      online: true,
      onSaveState: async (entryId, state) => { saves.push([entryId, state]); return true; },
      onSubmitAction: async (entryId, action, state) => { submits.push([entryId, action, state]); return true; },
    });
    card.attachGenUiPort();
    const port = ports.at(-1);

    port.receive({ type: 'saveState', state: { note: 'old-web' } });
    assert.deepEqual(JSON.parse(card.stateJson), { note: 'old-web' });

    kit.clearGenUiDraftsForHost('h1');

    // Remote sync after clear reopens clean record and pushes fresh host state to WebView.
    card.entry = makeHtml('clear-html-1', JSON.stringify({ note: 'host-v2' }));
    card.syncFromEntry();
    assert.deepEqual(JSON.parse(card.stateJson), { note: 'host-v2' });
    assert.deepEqual(port.sent, [{ type: 'state', state: { note: 'host-v2' } }]);

    // New WebView edit saves cleanly after 300ms, then submit sends only new value.
    port.receive({ type: 'saveState', state: { note: 'fresh-web' } });
    t.mock.timers.tick(300);
    await settleAsync();
    assert.deepEqual(saves, [['clear-html-1', { note: 'fresh-web' }]]);

    port.receive({ type: 'submit', action: 'approve', state: { note: 'fresh-web-final' } });
    await settleAsync();
    assert.deepEqual(submits, [['clear-html-1', 'approve', { note: 'fresh-web-final' }]]);
    assert.equal(card.isLocked(), true);
    card.aboutToDisappear();
  }

  // 2. Direct HTML submit without state right after clear submits host state (never old-web) and syncs WebView.
  {
    const saves = [];
    const submits = [];
    const card = open(GenUiCard, {
      ...ui,
      hostId: 'h1',
      sessionId: 'h1/s1',
      entry: makeHtml('clear-html-2', JSON.stringify({ note: 'host-clean' })),
      online: true,
      onSaveState: async (entryId, state) => { saves.push([entryId, state]); return true; },
      onSubmitAction: async (entryId, action, state) => { submits.push([entryId, action, state]); return true; },
    });
    card.attachGenUiPort();
    const port = ports.at(-1);

    port.receive({ type: 'saveState', state: { note: 'old-web' } });
    kit.clearGenUiDraftsForHost('h1');

    port.receive({ type: 'submit', action: 'approve' });
    await settleAsync();
    assert.deepEqual(port.sent, [{ type: 'state', state: { note: 'host-clean' } }]);
    assert.deepEqual(submits, [['clear-html-2', 'approve', { note: 'host-clean' }]]);
    assert.equal(saves.length, 0);
    card.aboutToDisappear();
  }
});

test('#2414 round2: online submit timeout backs up once immediately, background/lock flushes owed once, offline never marks saved, and reconnect submit refreshes online state', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());
  const settleAsync = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  // 1. Native edit inside 350ms window -> online submit timeout -> immediate backup; if backup fails, background/lock flushes once (deduped) and offline does not mark saved.
  {
    const h = terminalSubmitHarness(t);
    const id = 'native-timeout-backup';
    h.setSubmitImpl(async () => ({ failure: 'Timed out', failureCode: 'timeout' }));
    h.setNextSaveOk(false);

    const view = h.mountThread(h.blockingForm(id, '{}'));
    const card = view.card();
    card.writeKey('first', 'typed-before-timeout');
    t.mock.timers.tick(100);
    assert.equal(h.saves.length, 0);

    await card.triggerSubmit('submit');
    await settleAsync();
    assert.equal(h.submits.length, 1);
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'typed-before-timeout' }, false]]);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), true);

    // Offline background/lock must NOT attempt save or clear owedSave.
    h.setConnected(false);
    card.appInactive = true;
    card.onForegroundChanged();
    card.hostForeground = false;
    card.onForegroundChanged();
    await settleAsync();
    assert.equal(h.saves.length, 1);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), true);

    // Return to foreground, reconnect without firing onOnlineChanged yet, then lock + background while online -> flushes owed once (not twice).
    card.appInactive = false;
    card.hostForeground = true;
    card.onForegroundChanged();
    h.setConnected(true);
    h.setNextSaveOk(true);
    card.appInactive = true;
    card.onForegroundChanged();
    await settleAsync();
    card.hostForeground = false;
    card.onForegroundChanged();
    await settleAsync();
    assert.deepEqual(h.saves, [
      ['chat/bot', id, { first: 'typed-before-timeout' }, false],
      ['chat/bot', id, { first: 'typed-before-timeout' }, true],
    ]);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), false);
    view.unmount();
  }

  // 2. HTML card edited offline -> host reconnects -> immediate direct submit before onOnlineChanged fires -> timeout still backs up immediately because online state is synced around submit.
  {
    const h = terminalSubmitHarness(t);
    const id = 'html-reconnect-immediate-submit';
    h.setConnected(false);
    const htmlEntry = {
      id,
      title: 'HTML Form',
      status: 'waiting',
      interaction: 'blocking',
      stateJson: '{}',
      initialStateJson: '{}',
      mode: 'html',
      html: '<html><body></body></html>',
    };
    const view = h.mountThread(htmlEntry, { online: false });
    const card = view.card();
    card.handleBridgeMessage(JSON.stringify({ type: 'saveState', state: { note: 'offline-edit' } }));
    t.mock.timers.tick(350);
    await settleAsync();
    assert.equal(h.saves.length, 0);

    // Reconnect and immediately submit before onOnlineChanged runs.
    h.setConnected(true);
    card.online = true;
    h.setSubmitImpl(async () => ({ failure: 'Timed out', failureCode: 'timeout' }));
    card.handleBridgeMessage(JSON.stringify({
      type: 'submit',
      action: 'send',
      state: { note: 'offline-edit-plus' },
    }));
    await settleAsync();

    assert.equal(h.submits.length, 1);
    assert.deepEqual(h.saves, [['chat/bot', id, { note: 'offline-edit-plus' }, true]]);
    assert.equal(kit.sharedGenUiStateCoordinator.hasOwedSave(kit.genUiDraftKey('chat/bot', id)), false);
    view.unmount();
  }
});

test('#2414 round2: late waiting snapshot after terminal status never unlocks GenUiCard', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => kit.clearAllGenUiDrafts());

  const h = terminalSubmitHarness(t);
  const id = 'terminal-no-regress';
  const view = h.mountThread(h.blockingForm(id, JSON.stringify({ first: 'v1' })));
  const card = view.card();

  // Host marks card submitted.
  const submittedEntry = { ...h.blockingForm(id, JSON.stringify({ first: 'final' })), status: 'submitted' };
  h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: submittedEntry }] };
  card.entry = submittedEntry;
  card.syncFromEntry();
  assert.equal(card.isLocked(), true);
  assert.deepEqual(JSON.parse(card.stateJson), { first: 'final' });

  // Late out-of-order waiting packet arrives: card stays locked and retains final state.
  const staleWaiting = h.blockingForm(id, JSON.stringify({ first: 'v1' }));
  h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: staleWaiting }] };
  card.entry = staleWaiting;
  card.syncFromEntry();
  assert.equal(card.isLocked(), true);
  assert.deepEqual(JSON.parse(card.stateJson), { first: 'final' });

  card.writeKey('first', 'attempt-edit');
  await card.triggerSubmit('submit');
  assert.deepEqual(JSON.parse(card.stateJson), { first: 'final' });
  assert.equal(h.submits.length, 0);
  view.unmount();
});
