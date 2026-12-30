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
    return load('components/WorkflowGenUiCards.ets', {
      ...parts,
      showAppToast() {},
      pendingErrorMessage,
      yuyuUiCopy,
      webview: { WebviewController: class {} },
    }).GenUiCard;
  } finally {
    for (const name of embedded) delete globalThis[name];
  }
}

function requestPanel(t, entry) {
  let viewer;
  const scope = { ...parts, ...requests, botAsksText, GenUiCard: interactiveCard(),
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
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', { ...parts, GenUiCard });
  const scope = {
    ...parts,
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
    YuyuIcon: () => {},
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
    'components/OverviewReviewTypes',
    'pages/OverviewDetailPage',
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

  const mountOverview = (genUi, { sessionId = 'chat/bot', online = connected } = {}) => {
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
    const reviewItem = scope.buildUnifiedReviewItems(store, null, 0)[0];
    assert.ok(reviewItem, 'expected blocking UnifiedReviewItem for GenUiCard');
    let visible = true;
    const page = open(scope.OverviewDetailPage, {
      ...ui,
      store,
      rowId: reviewItem.key,
      lang: 'en',
      getUIContext: () => ({}),
      onBack: () => { visible = false; },
      onOpenSession() {},
      build() { if (visible) scope.OverviewDetailPage.struct.prototype.build.call(this); },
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
    mountOverview,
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

    // Form must remain editable after a failed submit/dismiss.
    all(first.page, 'TextInput')[1].onChange[0]('beta');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha', second: 'beta' }, mode);

    // Go offline and close: draft stays owed without flushing offline.
    h.setConnected(false);
    first.unmount();
    assert.equal(h.saves.length, 0, mode);

    // Reopen while still offline: draft is preserved.
    const offlineView = h.mountThread(h.blockingForm(id, '{}'), { online: false });
    assert.deepEqual(JSON.parse(offlineView.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.equal(h.saves.length, 0, mode);
    offlineView.unmount();

    // Reconnect and reopen sheet: draft is still there and owed save flushes to host.
    h.setConnected(true);
    const reopened = h.mountSheet(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.deepEqual(JSON.parse(reopened.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha', second: 'beta' }, true]], mode);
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

test('#2387: failed GenUiCard submit or dismiss in OverviewDetailPage keeps form editable and retries owed draft', async (t) => {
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

    const first = h.mountOverview(h.blockingForm(id));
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

    all(first.page, 'TextInput')[1].onChange[0]('beta');
    assert.deepEqual(JSON.parse(first.card().stateJson), { first: 'alpha', second: 'beta' }, mode);

    h.setConnected(false);
    first.unmount();
    assert.equal(h.saves.length, 0, mode);

    h.setConnected(true);
    const reopened = h.mountOverview(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.deepEqual(JSON.parse(reopened.card().stateJson), { first: 'alpha', second: 'beta' }, mode);
    assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha', second: 'beta' }, true]], mode);
    reopened.unmount();
  }

  // Accepted submit in OverviewDetailPage clears owed draft without retrying saves.
  const h = terminalSubmitHarness(t);
  const id = 'overview-ok-submit';
  h.setNextSaveOk(false);
  const first = h.mountOverview(h.blockingForm(id));
  all(first.page, 'TextInput')[0].onChange[0]('alpha');
  t.mock.timers.tick(350);
  await Promise.resolve();
  assert.deepEqual(h.saves, [['chat/bot', id, { first: 'alpha' }, false]]);

  await first.card().triggerSubmit('submit');
  assert.equal(h.submits.length, 1);
  first.unmount();

  h.setNextSaveOk(true);
  const reopened = h.mountOverview(h.blockingForm(id, '{}'));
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

test('#2387 round3: opening RequestSheet and OverviewDetailPage after thread save keeps saved draft in all views', async (t) => {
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

  const overviewView = h.mountOverview(h.blockingForm(id, '{}'));
  assert.deepEqual(JSON.parse(overviewView.card().stateJson), { first: 'hello' });
  assert.deepEqual(JSON.parse(sheetView.card().stateJson), { first: 'hello' });
  assert.deepEqual(JSON.parse(threadView2.card().stateJson), { first: 'hello' });

  overviewView.unmount();
  sheetView.unmount();
  threadView2.unmount();

  // Even after all views unmount (clean record evicted), reopening RequestSheet/OverviewDetailPage reads thread state.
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
      client: {
        wire: {
          genUiSaveState: (rawId, entryId, state) => ({ rawId, entryId, state }),
        },
        call: async req => {
          wireCalls.push(req);
          return {};
        },
      },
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

test('#2387 round3: terminal status in store.threads stops saves in RequestSheet and OverviewDetailPage', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const status of ['submitted', 'dismissed', 'expired']) {
    for (const surface of ['sheet', 'overview']) {
      const h = terminalSubmitHarness(t);
      const id = `r3-term-${surface}-${status}`;
      const view = surface === 'sheet'
        ? h.mountSheet(h.blockingForm(id, '{}'))
        : h.mountOverview(h.blockingForm(id, '{}'));

      all(view.page, 'TextInput')[0].onChange[0]('alpha');

      // Thread copy transitions to terminal while pendingAsksBySession still says waiting.
      const settled = { ...h.blockingForm(id, '{}'), status };
      h.store.threads['chat/bot'] = { entries: [{ id, kind: 'genui', genUi: settled }] };

      assert.equal(view.card().isSettled(), true, `${surface}/${status}`);
      t.mock.timers.tick(350);
      await Promise.resolve();
      view.unmount();
      assert.equal(h.saves.length, 0, `${surface}/${status}`);
    }
  }
});

test('#2387 round3: OverviewDetailPage locks form and clears owed draft when submit or dismiss returns gone', async (t) => {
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

    const first = h.mountOverview(h.blockingForm(id, '{}'));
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
    const reopened = h.mountOverview(h.blockingForm(id, '{}'));
    await Promise.resolve();
    assert.equal(reopened.card().stateJson, '{}', action);
    assert.equal(h.saves.length, 1, action);
    reopened.unmount();
  }
});
