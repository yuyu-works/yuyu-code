import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { openApp } from './app-store.mjs';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { worktreeSetupText } from '../main/ets/yuyu/YuyuWorktreeText.ts';
import { voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import { projectWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { homeData } from '../main/ets/form/HomeData.ts';
import { workflowParts } from './workflow-parts.mjs';

const parts = { ...kit, scaledFont: n => n, $r: name => name, LengthMetrics: { vp: n => n } };
for (const file of ['Strings', 'SessionStrings', 'RequestStrings', 'ProjectStrings', 'OverviewStrings', 'HomeNewSessionStrings']) {
  Object.assign(parts, load('theme/' + file + '.ets', parts));
}

/** Home with the rows it is made of. */
function homeRows() {
  const deps = {
    ...workflowParts(), ...parts, projectWaitingCount, ...load('components/RequestCopy.ets', parts),
    PersistentStorage: { persistProp() {} }, emptyInstanceSnapshot: () => ({}),
    YuyuType: { facts: { size: 12 } }, formatClockTime: () => '',
  };
  const rows = load('components/HomeTreeRows.ets', deps);
  return { ...deps, ...rows, ...load('pages/HomeSessionsTab.ets', { ...deps, homeWorkflowLine: rows.homeWorkflowLine }) };
}

test('session cards and project rows translate known reasons and hide unknown ones', () => {
  const { HomeSessionNodeCard, HomeSessionsTab } = homeRows();
  const store = { onPhoneClock: (_hostId, at) => at, homeFolds: {}, tasks: [], pendingAsksBySession: {}, isSessionMuted: () => false, subSessionStats: () => undefined,
    swarmSidebarMembersFor: () => [], isHostConnected: () => true };
  for (const [needsYouReason, en, zh] of [
    ['awaiting_permission', 'Needs approval', '等待批准'],
    ['awaiting_question', 'Waiting for your answer', '等待你的回答'],
    ['plan_approval', 'Plan ready', '计划已就绪'],
    ['auth_required', 'Sign in required', '需要登录'],
    ['future_reason', 'Needs you', '等你处理'],
  ]) {
    for (const language of ['en', 'zh-CN']) {
      const node = { id: 's', needsYou: true, children: [], session: { id: 's', title: 'Notes', updatedAt: 0, needsYouReason } };
      const props = { palette: {}, node, store, strings: parts.stringsFor(language) };
      const card = open(HomeSessionNodeCard, props);
      const tab = Object.assign(new HomeSessionsTab.struct(), props);
      tab.SessionFullContextMenu = () => {};
      tab.build = () => tab.TreeSessionItemRow(node, true);
      for (const page of [card, tab]) {
        const words = textOn(page);
        assert.ok(words.includes(language === 'en' ? en : zh), words);
        assert.ok(!words.includes(needsYouReason), words);
      }
    }
  }
});

for (const homeProjectStyle of ['tree', 'drilldown']) {
  test(`a pinned row on the ${homeProjectStyle} Home says where a workflow stands`, () => {
    const { HomeSessionsTab, TaskMark } = homeRows();
    const at = Date.now() - 5 * 60_000;
    const project = { hostId: 'mac', projectName: 'demo', projectPath: '/demo', createdAt: at, updatedAt: at };
    const row = { id: 'row', hostId: 'mac', hostName: 'Mac', updatedAt: at, children: [] };
    const task = (status, state) => ({
      ...project, id: 'ship', title: 'Ship it', status, from: { sessionId: 'chat' },
      ...status === 'running' ? {} : { endedAt: at },
      steps: [{ id: 'build', name: 'Build', state: 'done', rounds: 1 }, { id: 'review', name: 'Review', state, rounds: 1 }],
    });
    const show = (node, { away = false, tasks = [] } = {}) => {
      const store = {
        homeProjectStyle, tasks, taskViews: {}, pendingAsksBySession: {}, hostOfflineSince: { mac: at },
        onPhoneClock: (_hostId, time) => time, isHostCutOff: () => away, isHostConnected: () => !away,
        isSessionMuted: () => false, swarmSidebarMembersFor: () => [], agentDotColor: () => '',
      };
      const tab = Object.assign(new HomeSessionsTab.struct(), {
        palette: { attDot: 'orange' }, store, strings: parts.stringsFor('en'),
      });
      tab.SessionFullContextMenu = () => {};
      tab.build = () => tab.PinnedNodeRow({ ...row, ...node }, true, true);
      return {
        words: textOn(tab).replace(/\s+/g, ' '), ring: mountedComponent(tab, TaskMark)?.statesKey,
        works: all(tab, 'TurnDots').length,
        waits: all(tab, 'Column').filter(set => set.backgroundColor?.[0] === 'orange').length,
      };
    };
    const running = { kind: 'task', task: task('running', 'running'), running: true };
    const waiting = { kind: 'task', task: task('running', 'needs_you'), needsYou: true };

    const atWork = show(running);
    assert.match(atWork.words, /Running · Review · 2\/2 · demo · Mac/);
    assert.deepEqual([atWork.ring, atWork.works, atWork.waits], ['done,running', 1, 0]);
    const asks = show(waiting);
    assert.match(asks.words, /Needs you · Review · 2\/2 · demo · Mac/);
    assert.deepEqual([asks.ring, asks.works, asks.waits], ['done,needs_you', 0, 1]);
    // Nobody knows how it goes on a computer out of reach, so nothing moves or asks.
    for (const node of [running, waiting]) {
      const unseen = show(node, { away: true });
      assert.match(unseen.words, /Progress unknown · 5m ago · demo · Mac/);
      assert.deepEqual([unseen.ring, unseen.works, unseen.waits], ['done,waiting', 0, 0]);
    }
    const stopped = task('cancelled', 'not_reached');
    assert.match(show({ kind: 'task', task: stopped }).words, /Workflow stopped · 5m ago · demo · Mac/);

    // The conversation it came from says so as well. Any other names its project and branch.
    const chat = { kind: 'session', session: { ...project, id: 'mac/chat', title: 'Notes', branch: 'main' } };
    assert.match(show(chat, { tasks: [stopped] }).words, /Workflow stopped · 5m ago · demo · Mac/);
    assert.match(show(chat).words, /demo · main · Mac/);
  });
}

test('the home menu stops an unopened session and reports a failed stop', async () => {
  const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
    ...parts, ...load('theme/PinStrings.ets', parts), PersistentStorage: { persistProp() {} }, emptyInstanceSnapshot: () => ({}),
    primaryPullRequestOf: () => undefined, userSubSessionsOf: () => [],
  });
  const { store, calls } = openApp();
  const session = { id: 'h1/work', hostId: 'h1', phase: 'running' };
  store.sessions = [session];
  store.readySession = 'h1/other';
  const alerts = [];
  store.showToast = message => alerts.push(message);
  const tab = Object.assign(new HomeSessionsTab.struct(), { store, strings: parts.stringsFor('en') });
  tab.build = () => tab.SessionFullContextMenu({ id: session.id, hostId: 'h1', session, children: [] });
  const stop = async () => {
    controls(tab).find(item => item.label === parts.homeNewSessionStrings('en').stopAction).press();
    await new Promise(resolve => setImmediate(resolve));
  };
  await stop();
  assert.deepEqual(calls.map(c => [c.method, c.params.sessionId]), [['sessions.cancel', 'work']]);
  assert.equal(store.readySession, 'h1/other');
  assert.deepEqual(alerts, []);
  store.clients.get('h1').call = async () => { throw new Error('disconnected'); };
  await stop();
  assert.deepEqual(alerts, [parts.sessionStrings('en').actionFailed]);
});

test('home cards give up title space before splitting a status or count', () => {
  const { HomeCard } = load('form/HomeCard.ets', parts);
  const title = 'Long project title '.repeat(12);
  const waiting = [{ title: 'Session '.repeat(30), state: 'waiting', id: 's' }];
  const project = { title, needs: 12, working: 3, unread: 0, rows: waiting };
  const data = { picks: [], projects: [project], bots: [{ title, state: 'done' }], limits: [], waiting };
  for (const zh of [true, false]) {
    for (const dimension of [2, 3, 4]) {
      const cards = dimension === 2 ? ['Project', 'Bot'] : ['Project', 'Projects', 'Overview'];
      for (const name of cards) {
        const view = homeData(name, data, zh, 0, dimension, 1.3);
        const texts = textNodes(open(HomeCard, view));
        assert.ok(view.rows.length);
        for (const { title, label } of view.rows) {
          const status = texts.find(t => t.text === label).set;
          assert.equal(status.flexShrink[0], 0, label);
          assert.deepEqual(status.maxLines, [1], label);
          assert.equal(status.textOverflow, undefined);
          const heading = texts.find(t => t.text === title).set;
          assert.deepEqual(heading.flexShrink, [1]);
          assert.equal(heading.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
        }
      }
    }
  }
});

test('panorama distinguishes no computers from offline and pending readings', () => {
  const { OverviewPanoramaView } = load('components/OverviewPanoramaView.ets', parts);
  for (const lang of ['en', 'zh-CN']) {
    const page = Object.assign(new OverviewPanoramaView.struct(), { palette: {}, lang });
    const cluster = { total: 0, online: 0, offline: 0, peakCpu: null, peakMem: null };
    page.build = () => page.PulseHostsCard(cluster);
    const reading = parts.overviewStrings(lang).pulseLoadReading;
    assert.ok(textOn(page).includes(parts.stringsFor(lang).homeNoComputers));
    assert.ok(!textOn(page).includes(reading));
    cluster.total = cluster.offline = 2;
    assert.ok(textOn(page).includes(lang === 'en' ? '2 offline' : '2 台离线'));
    cluster.offline = 0;
    cluster.online = 2;
    assert.ok(textOn(page).includes(reading));
  }
});

test('settings rows can wrap the value and keep the full title at large text sizes', () => {
  const { SettingsCardRow } = load('pages/SettingsPage.ets', parts);
  for (const props of [
    { icon: 'mic', title: 'Voice input', value: 'System recognition' },
    { title: 'Name', value: 'A very long device name', expandValue: true },
    { title: 'About', subtitle: 'Version', tail: 'none' },
  ]) {
    const row = open(SettingsCardRow, { palette: {}, textSizeIndex: 5, ...props });
    const labels = textNodes(row);
    assert.equal(labels.find(n => n.text === props.title).set.maxLines, undefined);
    if (props.value) {
      const value = labels.find(n => n.text === props.value);
      assert.equal(value.set.maxLines, undefined);
      assert.equal(value.set.constraintSize, undefined);
      assert.deepEqual(all(row, 'Flex')[0].layoutWeight, [1]);
    } else {
      assert.ok(textOn(row).includes(props.subtitle));
    }
  }
});

test('a long GitHub title takes only the space left by the repository and state', () => {
  const { GitHubReferenceChip } = load('components/GitHubReferenceChip.ets', parts);
  const reference = { kind: 'pr', label: 'owner/very-long-repository-name#123' };
  const detail = { ref: reference, state: 'merged', title: 'Very long change title '.repeat(30) };
  for (const fallback of [true, false]) {
    const page = open(GitHubReferenceChip, { reference, fallback, palette: {}, textSizeIndex: 5,
      references: { hide() {}, lookup: () => detail } });
    const [row] = all(page, 'Row');
    assert.deepEqual(row.width, ['100%']);
    if (fallback) assert.ok(Number.isFinite(row.constraintSize[0].maxWidth));
    const [, title, state] = textNodes(page);
    assert.deepEqual(title.set.layoutWeight, [1]);
    assert.deepEqual(title.set.maxLines, [1]);
    assert.equal(title.set.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
    assert.equal(state.text, kit.pullRequestStateLabel('merged', 'en'));
    assert.equal(state.set.textOverflow, undefined);
    assert.deepEqual(state.set.flexShrink, [0]);
  }
});

test('voice inputs follow the app theme, including legacy and custom resource fields', () => {
  const { VoiceSettings } = load('pages/VoiceSettings.ets', {
    ...parts, voiceText, allowsVolcengine: () => true, supportsVoiceInput: () => true,
  });
  for (const legacy of [true, false]) {
    const page = Object.assign(new VoiceSettings.struct(), {
      language: 'en', palette: { ink2: '#ddd' }, isDark: true, editing: true, legacy, resource: 'custom',
    });
    assert.equal(all(page, 'WithTheme').length, 1);
    const fields = all(page, 'TextInput');
    assert.equal(fields.length, legacy ? 3 : 2);
    for (const field of fields) assert.deepEqual(field.placeholderColor, [page.palette.ink2]);
  }
});

test('the native Skip dialog chooses its own cancel color without losing the destructive tint', () => {
  const { WorktreeSetupCard } = load('components/WorktreeSetupCard.ets', { worktreeSetupText });
  let dialog;
  const card = Object.assign(new WorktreeSetupCard.struct(), {
    lang: 'en', palette: { ink2: '#ddd', dangerStrong: '#d00' },
    getUIContext: () => ({ showAlertDialog: options => { dialog = options; } }),
  });
  card.askSkip();
  assert.equal(dialog.primaryButton.fontColor, undefined);
  assert.equal(dialog.secondaryButton.fontColor, card.palette.dangerStrong);
  dialog.primaryButton.action();
  assert.equal(card.asking, false);
});

test('pairing and welcome paste buttons use opaque backgrounds in light and dark themes', () => {
  const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
  const deps = { ...parts, ...load('theme/SystemTabletStrings.ets'), ...load('theme/Typography.ets') };
  const { PairingSheet } = load('pages/PairingSheet.ets', { ...deps, canScanQr: () => true });
  const { WelcomeView } = load('pages/WelcomeView.ets', { ...deps, emptyNotificationSnapshot: () => ({}) });
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const props = {
      palette, isDark: palette === DARK_PALETTE, strings: parts.stringsFor('zh-CN'),
      store: { pairing: { kind: 'link' }, textSizeIndex: 2 },
    };
    const welcome = Object.assign(new WelcomeView.struct(), props);
    welcome.build = () => welcome.PasteCard();
    for (const page of [open(PairingSheet, props), welcome]) {
      const [paste] = all(page, 'PasteButton');
      assert.deepEqual(paste.backgroundColor, [palette.subtle]);
      assert.match(paste.backgroundColor[0], /^#[0-9a-f]{6}$/i);
      assert.deepEqual(paste.fontColor, [palette.primaryInk]);
    }
  }
});
