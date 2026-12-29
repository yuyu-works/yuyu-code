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



test('#2334: GenUiCard flushes on normal leave, never on remote update or RequestSheet disconnect', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const genUi = {
    id: 'form',
    title: 'Choose',
    status: 'waiting',
    stateJson: '{}',
    initialStateJson: '{}',
    mode: 'spec',
    specBody: [{ type: 'input', bind: 'user' }],
  };

  // 1. Normal leave while online and host state unchanged flushes exactly once.
  {
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi });
    all(f.page, 'TextInput')[0].onChange[0]('typed fast');
    assert.equal(f.saves.length, 0);
    f.page.onDismiss();
    textOn(f.page);
    assert.deepEqual(f.saves, [['chat/bot', 'form', { user: 'typed fast' }]]);
    t.mock.timers.tick(500);
    assert.equal(f.saves.length, 1);
  }

  // 2. Remote update before leave (another device saved newer state) must NOT flush stale local state.
  {
    const GenUiCard = interactiveCard();
    const saves = [];
    const store = {
      isHostConnected: () => true,
      threads: {
        'chat/bot': {
          entries: [{ id: 'entry', kind: 'genui', genUi: { ...genUi, stateJson: '{}' } }],
        },
      },
      pendingAsksBySession: {},
    };
    const card = open(GenUiCard, {
      store,
      hostId: 'chat',
      sessionId: 'chat/bot',
      entry: { ...genUi, stateJson: '{}' },
      online: true,
      palette: {},
      onSaveState: async (id, state) => { saves.push([id, state]); },
    });
    card.writeKey('user', 'local edit');
    assert.equal(saves.length, 0);
    // Host pushes remote edit from another device before old card instance unmounts.
    store.threads['chat/bot'].entries[0].genUi = { ...genUi, stateJson: JSON.stringify({ user: 'remote edit' }) };
    card.aboutToDisappear();
    t.mock.timers.tick(500);
    assert.deepEqual(saves, []);
  }

  // 3. Disconnect inside RequestSheet unmounts GenUiCard while its @Prop online is still true: must NOT flush.
  {
    const f = requestPanel(t, { id: 'entry', kind: 'genui', genUi });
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
