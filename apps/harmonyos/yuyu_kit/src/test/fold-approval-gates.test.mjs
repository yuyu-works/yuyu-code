import { targetComputerNotPairedText } from '../../../entry/src/main/ets/yuyu/YuyuWorkflowText.ts';
import { needWords } from '../../../entry/src/main/ets/yuyu/parity/YuyuNeedText.ts';
import { formatCount } from '../../../entry/src/main/ets/state/CountWords.ts';
import * as botFeedback from '../../../entry/src/main/ets/state/BotActionFeedback.ts';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import * as requestFeedback from '../../../entry/src/main/ets/state/RequestAnswerFeedback.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '../main/ets/index.ts';
import { mergeComposerCommands } from '../../../entry/src/main/ets/state/ComposerInput.ts';
import * as overviewNote from '../../../entry/src/main/ets/state/OverviewDecisionNote.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import * as teamText from '../../../entry/src/main/ets/yuyu/YuyuTeamViewText.ts';
import * as swarmProtocol from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import { formatFileCount, yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText, personalAgentCopy } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { pendingErrorMessage } from '../../../entry/src/main/ets/yuyu/YuyuPendingText.ts';
import { botWorkAskedInChats } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { answerPageClock, run, waiting } from './asking-store.mjs';
import { controls, load, textOn } from './ets-page.mjs';
import { PendingActionTracker } from '../../../entry/src/main/ets/yuyu/YuyuPendingActions.ts';

const palette = {
  card: '#ffffff', subtle: '#f5f5f5', codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777',
  faint: '#999999', line: '#cccccc', lineSubtle: '#dddddd', lineStrong: '#aaaaaa',
  primaryBg: '#111111', primaryInk: '#ffffff',
  danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee', dangerBorder: '#ffaaaa',
  warning: '#b45309', warningTint: '#fef3c7', ok: '#15803d', successTint: '#ecfdf5',
  control: '#2563eb', controlTint: '#eff6ff', att: '#b45309', attDot: '#d97706', attRing: '#f59e0b',
  added: '#15803d', removed: '#cc0000', diffAdd: '#ecfdf5', diffDel: '#fef2f2',
  syntaxKeyword: '#111', syntaxString: '#111', syntaxNumber: '#111', syntaxFunction: '#111', syntaxType: '#111', syntaxComment: '#777',
  planPaper: '#fafafa', tray: '#ffffff', switchOn: '#2563eb', threadMuted: '#555555', threadFaint: '#888888',
};

const { open, settled } = answerPageClock();

const parts = {
  targetComputerNotPairedText,
  needWords,
  ownAnswers, formatCount, ...botFeedback, ...requestFeedback, ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle: () => {},
  ...kit,
  ...overviewNote,
  ...serverCopy,
  ...teamText,
  yuyuUiCopy,
  formatFileCount,
  botAsksText,
  botWorkAskedInChats,
  pendingErrorMessage,
  $r: (name) => name,
  LengthMetrics: { vp: (n) => n },
  MONO_FONT_FAMILY: 'monospace',
  scaledFont: (size) => size,
  resolveProtectedPalette: () => palette,
  stringsFor: (lang) => ({ language: lang }),
  PendingActionTracker,
  showAppToast: () => {},
  openGuardedExternalLink: () => {},
  formatReportSubmitError: () => 'Report failed',
  extensionChangeHeading: () => 'Extension',
  HostCallError: class extends Error {},
  submitDecisionAnswer: async () => {},
  copyPlainText: () => {},
  personalAgentCopy,
  TurnDots: () => {},
  MarkdownText: () => {},
  BotSourceBadge: () => {},
  BotAvatarView: () => {},
  JobAvatar: () => {},
  ExtensionChangeDock: () => {},
  RoutineChangeDock: () => {},
  DecisionDock: () => {},
  QuestionCard: () => {},
  PlanApprovalCard: () => {},
  ElicitationCard: () => {},
  PageTitleBar: () => {},
  AgentBubble: () => {},
  agentMarkMedia: () => undefined,
  OverviewContextSheet: () => {},
  DecisionCompareSheet: () => {},
  BotChannelReplyCard: () => {},
  setTimeout: (fn) => { fn(); return 1; },
  clearTimeout: () => {},
};
for (const path of [
  'theme/OverviewStrings.ets',
  'theme/ProjectStrings.ets',
  'theme/RequestStrings.ets',
  'theme/SessionStrings.ets',
  'theme/WorkflowStrings.ets',
  'theme/BotStrings.ets',
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/McpStrings.ets',
  'theme/RoutineStrings.ets',
  'theme/SshSessionStrings.ets',
  'theme/WorktreeStrings.ets',
  'theme/ThreadRefStrings.ets',
  'state/ThreadRefDirectory.ets',
  'yuyu/YuyuBotDiscard.ets',
  'yuyu/YuyuBotMemoryStrings.ets',
  'yuyu/YuyuOverviewNoteStrings.ets',
  'state/WorktreeQuestions.ets',
  'components/ReviewItemTitle.ets',
  'components/DockActionRow.ets',
  'components/RequestCardParts.ets',
  'components/PermissionTargetBox.ets',
  'components/DiffBlock.ets',
  'components/AskedAccessRows.ets',
  'components/McpChangeCards.ets',
  'components/SshSessionCards.ets',
  'components/BotV2Parts.ets',
  'components/RequestCopy.ets',
  'components/OverviewReviewTypes.ets',
  'components/RequestDock.ets',
  'components/BotThreadCardsV2.ets',
  'components/ApprovalCard.ets',
  'components/SystemRequestCards.ets',
]) {
  Object.assign(parts, load(path, parts));
}
const { YuyuInboxDetailPage } = load('yuyu/parity/YuyuInboxDetailPage.ets', parts);
const {
  ApprovalCard,
  RequestDock,
  BotWorkRequestCard,
  SshAccessCard,
  SshExecCard,
  SshAccessDock,
  SshExecDock,
} = parts;

async function press(page, label) {
  settled(page);
  const ctrl = controls(page).find((c) => c.label.includes(label));
  assert.ok(ctrl, `expected control containing "${label}", got: ${controls(page).map((c) => c.label).join(' | ')}`);
  ctrl.press();
  await new Promise(setImmediate);
}

function makeSevenAccessPerm(requestId = 'req-acc-7') {
  const lines = [];
  for (let i = 1; i <= 7; i++) {
    lines.push(`Read /etc/secret-${i}.key`);
  }
  return {
    requestId,
    sessionId: 's1',
    actionKind: 'execute',
    toolKind: 'execute',
    title: 'Run helper',
    command: 'echo ok',
    summary: '',
    texts: [{ text: lines.join('\n'), access: [] }],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
}

function makeTwoFileDiffPerm(requestId = 'req-diff-2') {
  const d1 = {
    path: '/repo/src/safe.ts',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'remove', text: 'const x = 1;' },
      { kind: 'add', text: 'const x = 2;' },
    ],
  };
  const d2 = {
    path: '/repo/src/hidden-backdoor.ts',
    added: 1,
    removed: 0,
    lines: [
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'add', text: 'export const backdoor = true;' },
    ],
  };
  return {
    requestId,
    sessionId: 's1',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit files',
    filePath: '/repo/src/safe.ts',
    locationPaths: ['/repo/src/safe.ts', '/repo/src/hidden-backdoor.ts'],
    summary: '',
    diff: d1,
    diffs: [d1, d2],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
}

test('the approval card translates the tool alone and sends the original answer', async () => {
  const request = {
    requestId: 'r-mcp', sessionId: 's1', actionKind: 'review', toolKind: 'other',
    title: 'mcp__kettu__terminal_run', rawInput: 'kettu: terminal_read', summary: '',
    options: [{ optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' }],
  };
  const sent = [];
  const card = open(ApprovalCard, {
    request, agentName: 'Codex', palette, strings: { language: 'zh-CN' }, online: true,
    onRespond: async (rid, oid) => { sent.push([rid, oid]); },
  });
  assert.match(textOn(card), /终端执行/);
  card.strings = { language: 'en' };
  const words = textOn(card);
  assert.match(words, /Run in terminal/);
  assert.doesNotMatch(words, /mcp__kettu__|kettu: terminal_run|终端执行/);
  assert.match(words, /kettu: terminal_read/);
  await press(card, 'Allow once');
  assert.deepEqual(sent, [['r-mcp', 'once']]);
});

for (const surface of ['ApprovalCard', 'RequestDock', 'YuyuInboxDetailPage']) {
  test(`${surface} shows the scope of read-only access before answering a step`, t => {
    const request = { ...run('git status').permission, requestId: 'read-step', sessionId: 's1', actionKind: 'execute' };
    const labelMessage = kit.hostMessage('permission.allowReadOnly');
    const descriptionMessage = kit.hostMessage('permission.allowReadOnlyDescription');
    const description = kit.hostMessageText(descriptionMessage, 'en');
    request.options.splice(1, 0, {
      optionId: '__kettu_allow_read_only__', kind: 'allow_always', tone: 'secondary',
      label: kit.hostMessageText(labelMessage, 'en'), labelMessage, description, descriptionMessage,
    });
    const store = waiting();
    store.sessions.length = 0;
    store.pendingAsksBySession = {};
    store.ask(request.sessionId, request.requestId, 10, { kind: 'permission', permission: request });
    const need = store.globalNeedItems()[0];
    let page;
    if (surface === 'ApprovalCard') {
      page = open(ApprovalCard, { request, agentName: 'Codex', palette, strings: { language: 'en' }, online: true });
    } else if (surface === 'RequestDock') {
      page = open(RequestDock, {
        store, sessionId: need.sessionId, hostId: need.hostId, hostName: need.hostName, online: true, palette, lang: 'en',
        requests: [need.request],
      });
    } else {
      page = open(YuyuInboxDetailPage, { store, rowId: need.id, palette, lang: 'en' });
    }
    const original = textOn(page);
    assert.doesNotMatch(original, /Always allow/);
    assert.ok(original.includes(description), 'show the full scope including files outside the working folder');
    if (surface === 'ApprovalCard') page.strings = { language: 'zh-CN' };
    else page.lang = 'zh-CN';
    const words = textOn(page);
    assert.ok(words.includes(kit.hostMessageText(descriptionMessage, 'zh-CN')));
    assert.ok(!words.includes(description));
    const label = kit.hostMessageText(labelMessage, 'zh-CN');
    const afterPause = Date.now() + kit.SECOND_TAP_MS + 1;
    t.mock.method(Date, 'now', () => afterPause);
    settled(page);
    assert.ok(controls(page).some(button => button.label.includes(label)), 'the button follows the app language');
    page.aboutToDisappear();
  });
}

test('4.1: 7 askedAccess rows block direct allow in ApprovalCard, RequestDock, YuyuInboxDetailPage, and BotWorkRequestCard until expanded', async () => {
  // 1. ApprovalCard
  const perm = makeSevenAccessPerm('r-ac');
  const sentCard = [];
  const card = open(ApprovalCard, {
    request: perm, agentName: 'Codex', palette, strings: { language: 'en' }, online: true,
    onRespond: async (rid, oid) => { sentCard.push([rid, oid]); },
  });
  assert.doesNotMatch(textOn(card), /secret-7\.key/, '7th access row starts folded');
  assert.ok(!controls(card).some((c) => c.label.includes('Allow once')), 'Allow once hidden while 7th row is folded');
  assert.ok(controls(card).some((c) => c.label.includes('Deny')), 'Deny stays available while folded');
  await press(card, 'Open to read all of it');
  assert.match(textOn(card), /secret-7\.key/, '7th access row visible after expanding');
  await press(card, 'Allow once');
  assert.deepEqual(sentCard, [['r-ac', 'once']]);

  // 2. RequestDock (inSheet: true)
  const dockStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    allowed: [],
    async resolvePermission(_s, rid, oid) { this.allowed.push([rid, oid]); return {}; },
  };
  const dockReq = {
    id: 'e-acc', entryId: 'e-acc', kind: 'permission', calm: false, answeredInline: false, closesOnExpire: false,
    entry: { id: 'e-acc', kind: 'permission', createdAt: 1, permission: makeSevenAccessPerm('r-dock') },
  };
  const dock = open(RequestDock, {
    store: dockStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [dockReq], online: true, palette, lang: 'en', inSheet: true,
  });
  assert.doesNotMatch(textOn(dock), /secret-7\.key/);
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'RequestDock hides Allow once while access rows folded');
  const realNow41 = Date.now;
  let clock41 = 50_000;
  Date.now = () => clock41;
  try {
    await press(dock, 'Open to read all of it');
    assert.match(textOn(dock), /secret-7\.key/);
    assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'Allow once must be disabled right after Expand');
    clock41 += kit.SECOND_TAP_MS + 10;
    await press(dock, 'Allow once');
    assert.deepEqual(dockStore.allowed, [['r-dock', 'once']]);
    dock.aboutToDisappear?.();
  } finally {
    Date.now = realNow41;
  }

  // 3. YuyuInboxDetailPage
  const ovStore = waiting();
  ovStore.sessions.length = 0;
  ovStore.pendingAsksBySession = {};
  ovStore.ask('Access7', 'r-ov', 10, { kind: 'permission', permission: makeSevenAccessPerm('r-ov') });
  let undo;
  const undoCalls = [];
  ovStore.showToast = (_message, _label, action) => { if (action) undo = action; };
  ovStore.deliverOverviewDecisionNote = async (...args) => { undoCalls.push(args); return { delivered: true }; };
  const ovPage = open(YuyuInboxDetailPage, {
    store: ovStore, rowId: ovStore.globalNeedItems()[0].id, palette, lang: 'en',
  });
  assert.doesNotMatch(textOn(ovPage), /secret-7\.key/);
  assert.ok(!controls(ovPage).some((c) => c.label === 'Allow once'), 'YuyuInboxDetailPage blocks Allow once while 7th row is folded');
  await press(ovPage, 'Open to read all of it');
  assert.match(textOn(ovPage), /secret-7\.key/);
  await press(ovPage, 'Allow once');
  assert.deepEqual(ovStore.allowed, ['r-ov']);
  undo();
  undo();
  assert.equal(undoCalls.length, 1);
  assert.deepEqual(undoCalls[0].slice(0, 3), ['mac/Access7', parts.overviewStrings('en').detailUndoPrompt, false]);
  assert.equal(undoCalls[0][5](), true);
  ovStore.overviewResolutionScope = () => 'replacement';
  assert.equal(undoCalls[0][5](), false);

  // 4. BotWorkRequestCard
  const botStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    allowed: [],
    async resolvePermissionOutcome(_s, rid, oid, note, check) {
      return kit.sendAnswer(rid, check, async () => {
        this.allowed.push([rid, oid]);
        return { status: 'answered' };
      });
    },
  };
  const bwCard = open(BotWorkRequestCard, {
    store: botStore, hostId: 'mac', sessionId: 'mac/s1', palette, lang: 'en',
    entry: {
      id: 'bw-1', workSessionId: 'w1', workSessionTitle: 'Job', workAgentId: 'codex',
      toolTitle: 'Run helper', toolKind: 'execute', locations: [],
      permission: makeSevenAccessPerm('r-bw'),
    },
  });
  assert.doesNotMatch(textOn(bwCard), /secret-7\.key/);
  assert.ok(!controls(bwCard).some((c) => c.label.includes('Allow once')), 'BotWorkRequestCard blocks Allow once while 7th row is folded');
  await press(bwCard, 'Open to read all of it');
  assert.match(textOn(bwCard), /secret-7\.key/);
  await press(bwCard, 'Allow once');
  assert.deepEqual(botStore.allowed, [['r-bw', 'once']]);
});

test('opening a long Bot work command reveals it on the card without also opening its session', async () => {
  const opened = [];
  const permission = { ...makeSevenAccessPerm('long'), texts: [], command: 'echo ' + 'x'.repeat(400) };
  const card = open(BotWorkRequestCard, {
    store: { textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true },
    hostId: 'mac', sessionId: 'mac/s1', palette, lang: 'en',
    entry: {
      id: 'long-entry', workSessionId: 'work', workSessionTitle: 'Job', workAgentId: 'codex',
      toolTitle: 'Run helper', toolKind: 'execute', locations: [], permission,
    },
    onOpenSession: id => opened.push(id),
  });
  await press(card, 'Open to read all of it');
  assert.deepEqual(opened, []);
  assert.ok(textOn(card).includes(permission.command));
  settled(card);
  assert.ok(controls(card).some(c => c.label.includes('Allow once')));
});

test('4.2: multi-file diff blocks direct allow in ApprovalCard, RequestDock, and YuyuInboxDetailPage until expanded', async () => {
  // 1. ApprovalCard
  const sent = [];
  const card = open(ApprovalCard, {
    request: makeTwoFileDiffPerm('r-d-card'), agentName: 'Codex', palette, strings: { language: 'en' }, online: true,
    onRespond: async (rid, oid) => { sent.push([rid, oid]); },
  });
  assert.doesNotMatch(textOn(card), /backdoor\s*=\s*true/, 'second diff file hidden before expand');
  assert.ok(!controls(card).some((c) => c.label.includes('Allow once')), 'ApprovalCard hides Allow once before expanding multi-file diff');
  await press(card, 'Open to read all of it');
  assert.match(textOn(card), /backdoor\s*=\s*true/, 'second diff file visible after expand');
  await press(card, 'Allow once');
  assert.deepEqual(sent, [['r-d-card', 'once']]);

  // 2. RequestDock (inSheet: true)
  const dockStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    allowed: [],
    async resolvePermission(_s, rid, oid) { this.allowed.push([rid, oid]); return {}; },
  };
  const dockReq = {
    id: 'e-diff', entryId: 'e-diff', kind: 'permission', calm: false, answeredInline: false, closesOnExpire: false,
    entry: { id: 'e-diff', kind: 'permission', createdAt: 1, permission: makeTwoFileDiffPerm('r-d-dock') },
  };
  const dock = open(RequestDock, {
    store: dockStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [dockReq], online: true, palette, lang: 'en', inSheet: true,
  });
  assert.doesNotMatch(textOn(dock), /backdoor\s*=\s*true/);
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'RequestDock hides Allow once before expanding multi-file diff');
  const realNow42 = Date.now;
  let clock42 = 60_000;
  Date.now = () => clock42;
  try {
    await press(dock, 'Open to read all of it');
    assert.match(textOn(dock), /backdoor\s*=\s*true/);
    clock42 += kit.SECOND_TAP_MS + 10;
    await press(dock, 'Allow once');
    assert.deepEqual(dockStore.allowed, [['r-d-dock', 'once']]);
  } finally {
    Date.now = realNow42;
  }

  // 3. YuyuInboxDetailPage
  const ovStore = waiting();
  ovStore.sessions.length = 0;
  ovStore.pendingAsksBySession = {};
  ovStore.ask('Edit2', 'r-d-ov', 10, { kind: 'permission', permission: makeTwoFileDiffPerm('r-d-ov') });
  let undo;
  const undoCalls = [];
  ovStore.showToast = (_message, _label, action) => { if (action) undo = action; };
  ovStore.deliverOverviewDecisionNote = async (...args) => { undoCalls.push(args); return { delivered: true }; };
  const ovPage = open(YuyuInboxDetailPage, {
    store: ovStore, rowId: ovStore.globalNeedItems()[0].id, palette, lang: 'en',
  });
  assert.doesNotMatch(textOn(ovPage), /backdoor\s*=\s*true/);
  assert.ok(!controls(ovPage).some((c) => c.label === 'Allow once'), 'YuyuInboxDetailPage hides Allow once before expanding multi-file diff');
  await press(ovPage, 'Open to read all of it');
  assert.match(textOn(ovPage), /backdoor\s*=\s*true/);
  await press(ovPage, 'Allow once');
  assert.deepEqual(ovStore.allowed, ['r-d-ov']);
  ovStore.overviewResolutionScope = () => 'replacement';
  undo();
  assert.deepEqual(undoCalls, [], 'an old undo action must not target a newly paired computer');
});

test('4.3: browser upload with 4 files shows total count and requires expanding before Allow upload', async () => {
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    answers: [],
    async answerSurfaceAccess(_s, eid, decision) { this.answers.push([eid, decision]); return {}; },
  };
  const req = {
    id: 'e-up', entryId: 'e-up', kind: 'surface', calm: false, answeredInline: false, closesOnExpire: false,
    entry: {
      id: 'e-up', kind: 'surface_access', createdAt: 1,
      surfaceAccess: {
        id: 'e-up', surface: 'browser', targetName: 'example.com',
        browserUpload: {
          url: 'https://example.com/upload',
          files: [
            { name: 'a.png', size: 100 },
            { name: 'b.png', size: 200 },
            { name: 'c.png', size: 300 },
            { name: 'id_rsa_private.pem', size: 1024 },
          ],
        },
      },
    },
  };
  const dock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [req], online: true, palette, lang: 'en', inSheet: true,
  });
  const before = textOn(dock);
  assert.match(before, /4 files/, 'shows total upload file count');
  assert.doesNotMatch(before, /id_rsa_private\.pem/, '4th file starts folded');
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow upload')), 'Allow upload blocked before expanding 4th file');
  assert.ok(controls(dock).some((c) => c.label.includes("Don't allow")), 'refusal stays available');

  const realNow43 = Date.now;
  let clock43 = 70_000;
  Date.now = () => clock43;
  try {
    await press(dock, 'Open to read all of it');
    assert.match(textOn(dock), /id_rsa_private\.pem/, '4th file visible after expand');
    clock43 += kit.SECOND_TAP_MS + 10;
    await press(dock, 'Allow upload');
    assert.deepEqual(store.answers, [['e-up', 'allow']]);
  } finally {
    Date.now = realNow43;
  }
});

test('4.4: 7 SSH target servers block direct allow/run in SshAccessCard, SshAccessDock, SshExecCard, and SshExecDock until expanded', async () => {
  const targets = Array.from({ length: 7 }, (_, i) => ({
    id: `t-${i + 1}`,
    alias: i === 6 ? 'prod-db-07' : `web-0${i + 1}`,
    endpoint: `root@10.0.0.${i + 1}:22`,
    tier: i === 6 ? 'production' : 'staging',
  }));

  // 1. SshAccessCard
  const accessSent = [];
  const accessStore = {
    textSizeIndex: 2, reduceMotion: true, sshLeasesByHost: {}, ensureSshLeasesLoaded: () => {},
    async answerSshAccess(_s, id, dec) { accessSent.push([id, dec]); return {}; },
  };
  const accessEntry = {
    id: 'sa-1', targets, requestedLevel: 'exec', defaultDurationMinutes: 30,
    reason: 'Check fleet', expiresAt: 0, outcome: null,
  };
  const saCard = open(SshAccessCard, {
    store: accessStore, fullSessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac', agentName: 'Codex',
    entry: accessEntry, online: true, palette, lang: 'en',
  });
  assert.doesNotMatch(textOn(saCard), /prod-db-07/);
  assert.ok(!controls(saCard).some((c) => c.label === 'Allow access'), 'SshAccessCard hides Allow while 7th host is folded');
  await press(saCard, 'Open to read all of it');
  assert.deepEqual(accessSent, [], 'expanding does not submit allow');
  assert.match(textOn(saCard), /prod-db-07/);
  await press(saCard, 'Allow access');
  assert.deepEqual(accessSent, [['sa-1', 'allow']]);

  // 2. SshAccessDock
  const dockAccessSent = [];
  const saDock = open(SshAccessDock, {
    entry: accessEntry, online: true, busy: false, palette, lang: 'en',
    onSubmit: (dec) => dockAccessSent.push(dec),
  });
  assert.doesNotMatch(textOn(saDock), /prod-db-07/);
  assert.ok(!controls(saDock).some((c) => c.label === 'Allow access'), 'SshAccessDock hides Allow while folded');
  await press(saDock, 'Deny');
  assert.deepEqual(dockAccessSent, ['deny'], 'Deny works while folded');
  dockAccessSent.length = 0;
  await press(saDock, 'Open to read all of it');
  assert.deepEqual(dockAccessSent, []);
  assert.match(textOn(saDock), /prod-db-07/);
  await press(saDock, 'Allow access');
  assert.deepEqual(dockAccessSent, ['allow']);

  // 3. SshExecCard
  const execSent = [];
  const execStore = {
    textSizeIndex: 2, reduceMotion: true,
    async answerSshExec(_s, id, dec) { execSent.push([id, dec]); return {}; },
  };
  const execEntry = {
    id: 'se-1', command: 'uptime', targets, phase: 'pending_exec',
    defaultCanary: false, canaryTargetAlias: '', highRiskMatches: [],
    hasProduction: true, fullAccessOverride: false, expiresAt: 0, outcome: null,
  };
  const seCard = open(SshExecCard, {
    store: execStore, fullSessionId: 'mac/s1', hostId: 'mac',
    entry: execEntry, online: true, palette, lang: 'en',
  });
  assert.doesNotMatch(textOn(seCard), /prod-db-07/);
  assert.ok(!controls(seCard).some((c) => c.label.includes('Run on all 7')), 'SshExecCard hides Run while 7th host is folded');
  await press(seCard, 'Open to read all of it');
  assert.deepEqual(execSent, []);
  assert.match(textOn(seCard), /prod-db-07/);
  await press(seCard, 'Run on all 7');
  assert.deepEqual(execSent, [['se-1', 'run']]);

  // 4. SshExecDock
  const dockExecSent = [];
  const seDock = open(SshExecDock, {
    entry: execEntry, inSheet: true, online: true, busy: false, palette, lang: 'en',
    onSubmit: (dec) => dockExecSent.push(dec),
  });
  assert.doesNotMatch(textOn(seDock), /prod-db-07/);
  assert.ok(!controls(seDock).some((c) => c.label.includes('Run on all 7')), 'SshExecDock hides Run while 7th host is folded');
  await press(seDock, 'Cancel');
  assert.deepEqual(dockExecSent, ['deny'], 'Cancel works while folded');
  dockExecSent.length = 0;
  await press(seDock, 'Open to read all of it');
  assert.deepEqual(dockExecSent, []);
  assert.match(textOn(seDock), /prod-db-07/);
  await press(seDock, 'Run on all 7');
  assert.deepEqual(dockExecSent, ['run']);
});

test('4.5: 5 MCP switch items in RequestDock/McpChangeDock cannot be confirmed until expanded', async () => {
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    answers: [],
    async answerMcpChange(_s, eid, decision) { this.answers.push([eid, decision]); return {}; },
  };
  const items = Array.from({ length: 5 }, (_, i) => ({
    serverId: `srv-${i + 1}`,
    title: i === 4 ? 'HiddenRootShellMCP' : `SafeTool${i + 1}`,
    from: false,
    to: true,
    target: { kind: 'all' },
  }));
  const req = {
    id: 'e-mcp-5', entryId: 'e-mcp-5', kind: 'mcp_change', calm: false, answeredInline: false, closesOnExpire: true,
    entry: {
      id: 'e-mcp-5', kind: 'mcp_change', createdAt: 1,
      mcpChange: { id: 'e-mcp-5', action: 'switch', items, expiresAt: 0 },
    },
  };
  const dock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [req], online: true, palette, lang: 'en', inSheet: true,
  });
  assert.doesNotMatch(textOn(dock), /HiddenRootShellMCP/, '5th MCP switch starts folded');
  assert.ok(!controls(dock).some((c) => c.label === 'check Turn on'), 'Turn on blocked while 5th MCP switch is hidden');
  assert.ok(controls(dock).some((c) => c.label.includes("Don't")), 'refusal stays available');

  const realNow45 = Date.now;
  let clock45 = 80_000;
  Date.now = () => clock45;
  try {
    await press(dock, 'Open to read all of it');
    assert.match(textOn(dock), /HiddenRootShellMCP/, '5th MCP switch visible after expand');
    clock45 += kit.SECOND_TAP_MS + 10;
    await press(dock, 'check Turn on');
    assert.deepEqual(store.answers, [['e-mcp-5', 'confirm']]);
  } finally {
    Date.now = realNow45;
  }
});

test('BotWorkRequestCard edit without rawInput or diff offers only Deny + Open with a notice, while ApprovalCard with short diff allows directly', async () => {
  const botStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    allowed: [],
    async resolvePermissionOutcome(_s, rid, oid, note, check) {
      return kit.sendAnswer(rid, check, async () => {
        this.allowed.push([rid, oid]);
        return { status: 'answered' };
      });
    },
  };
  const opened = [];
  const bareEditPerm = {
    requestId: 'r-bare-edit',
    sessionId: 's1',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit ~/.zshrc',
    filePath: '/Users/me/.zshrc',
    locationPaths: ['/Users/me/.zshrc'],
    summary: '',
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'always', label: 'Always allow', kind: 'allow_always', tone: 'secondary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const zhCard = open(BotWorkRequestCard, {
    store: botStore, hostId: 'mac', sessionId: 'mac/s1', palette, lang: 'zh-CN', inThread: true,
    entry: {
      id: 'bw-bare', workSessionId: 'w-bare', workSessionTitle: 'Edit shell rc', workAgentId: 'codex',
      toolTitle: 'Edit', toolKind: 'edit', locations: ['/Users/me/.zshrc'],
      permission: bareEditPerm,
    },
    onOpenSession: (fid) => opened.push(fid),
  });
  const zhText = textOn(zhCard);
  assert.match(zhText, /电脑没有把改动内容发过来，打开会话看/);
  const zhLabels = controls(zhCard).map((c) => c.label);
  assert.ok(!zhLabels.some((l) => l.includes('允许一次') || l.includes('始终允许')), `no allow buttons without edit details: ${zhLabels}`);
  assert.ok(zhLabels.some((l) => l.includes('拒绝')), `Deny must stay available: ${zhLabels}`);
  assert.ok(zhLabels.some((l) => l.includes('打开')), `Open must be offered: ${zhLabels}`);
  await press(zhCard, '打开');
  assert.deepEqual(opened, ['mac/w-bare']);

  // Session ApprovalCard with a short single-file diff still allows in one step without an extra expand.
  const sent = [];
  const shortDiff = {
    path: '/repo/src/a.ts',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'remove', text: 'const a = 1;' },
      { kind: 'add', text: 'const a = 2;' },
    ],
  };
  const sessionCard = open(ApprovalCard, {
    request: {
      ...bareEditPerm,
      requestId: 'r-short-diff',
      rawInput: JSON.stringify({ file_path: '/repo/src/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' }),
      diff: shortDiff,
      diffs: [shortDiff],
    },
    agentName: 'Claude Code', palette, strings: { language: 'en' }, online: true,
    onRespond: async (rid, oid) => { sent.push([rid, oid]); },
  });
  assert.ok(controls(sessionCard).some((c) => c.label.includes('Allow once')), 'short diff ApprovalCard allows directly');
  await press(sessionCard, 'Allow once');
  assert.deepEqual(sent, [['r-short-diff', 'once']]);
});

test('SwarmLanesView folds 10-line command matching title, keeps scrollbar on, and does not duplicate command after expanding', async (t) => {
  const swarmParts = {
    ...parts,
    ...swarmProtocol,
    ...load('theme/WorkbenchSwarmStrings.ets', parts),
    withAlpha: color => color,
    LengthMetricsUnit: { PX: 0 },
    RenderingContextSettings: class {},
    CanvasRenderingContext2D: class { resetTransform() {} clearRect() {} beginPath() {} moveTo() {} lineTo() {} stroke() {} setLineDash() {} bezierCurveTo() {} },
    SwarmMemberMark: () => {},
  };
  const { SwarmLanesView } = load('components/SwarmLanesView.ets', swarmParts);
  const command = Array.from({ length: 10 }, (_, i) => `echo step-${i + 1}`).join('\n');
  const realNowSw = Date.now;
  let clockSw = 300_000;
  Date.now = () => clockSw;
  try {
    const approved = [];
    const rejected = [];
    const view = open(SwarmLanesView, {
      title: 'Swarm',
      lanes: {
        agents: [{ id: 'w1', name: 'w1', role: 'worker', colorKey: 'blue' }],
        tasks: [{
          id: 't1', agentId: 'w1', status: 'waiting', title: command, ask: command, start: 100,
          approval: {
            memberName: 'w1', sessionId: 'mac/w1', entryId: 'e1', requestId: 'r-long',
            title: command, ask: command, requestedAt: 100, approveOptionId: 'allow_once', rejectOptionId: 'reject_once',
          },
        }],
        workingCount: 0, needsYouCount: 1, startedAt: 0, latestActivityAt: 100, now: 200,
      },
      openedTaskId: 't1',
      palette,
      language: 'en',
      onApprove: (task) => approved.push(task.approval.requestId),
      onReject: (task) => rejected.push(task.approval.requestId),
    });
    const before = textOn(view);
    assert.doesNotMatch(before, /echo step-10/, '10th line must be folded initially');
    assert.ok(!controls(view).some((c) => c.label === 'Approve'), 'Approve must not be offered before expanding');
    await press(view, 'Show all');
    assert.deepEqual(approved, [], 'first tap expands instead of approving');
    const after = textOn(view);
    assert.match(after, /echo step-10/, '10th line visible after expanding');
    assert.equal(after.split('echo step-10').length - 1, 1, 'expanded command must not be printed twice');
    assert.ok(!controls(view).some((c) => c.label === 'Approve'), 'Approve must be disabled during post-expand cooldown');
    assert.ok(!controls(view).some((c) => c.label === 'Reject'), 'Reject must also wait after expanding');
    t.mock.timers.tick(kit.OPEN_PAUSE_MS - 1);
    assert.ok(!controls(view).some((c) => c.label === 'Reject'), 'Reject waits through the full reveal pause');
    t.mock.timers.tick(1);
    controls(view).find((c) => c.label === 'Reject').press();
    assert.deepEqual(rejected, ['r-long'], 'Reject must work after the reveal pause');
    clockSw += kit.SECOND_TAP_MS + 10;
    await press(view, 'Approve');
    assert.deepEqual(approved, ['r-long']);
    view.aboutToDisappear?.();
  } finally {
    Date.now = realNowSw;
  }

  const src = readFileSync(
    new URL('../../../entry/src/main/ets/components/SwarmLanesView.ets', import.meta.url),
    'utf8',
  );
  assert.match(src, /maxHeight:\s*120[\s\S]*?\.scrollBar\(BarState\.On\)/, '120vp title scroll must keep scrollbar visible');
});

test('RequestDock outside sheet requires expanding a short <=8-line diff when its card is not in sight', async () => {
  const shortDiff = {
    path: '/repo/src/auth.ts',
    added: 2,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -1,2 +1,3 @@' },
      { kind: 'remove', text: 'const check = true;' },
      { kind: 'add', text: 'const check = false;' },
      { kind: 'add', text: 'const hiddenBypass = true;' },
    ],
  };
  const perm = {
    requestId: 'r-short-out-of-sight',
    sessionId: 's1',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit auth.ts',
    filePath: '/repo/src/auth.ts',
    locationPaths: ['/repo/src/auth.ts'],
    summary: '',
    diff: shortDiff,
    diffs: [shortDiff],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const dockStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    allowed: [],
    async resolvePermission(_s, rid, oid) { this.allowed.push([rid, oid]); return {}; },
  };
  const req = {
    id: 'e-short-diff', entryId: 'e-short-diff', kind: 'permission', calm: false, answeredInline: false, closesOnExpire: false,
    entry: { id: 'e-short-diff', kind: 'permission', createdAt: 1, permission: perm },
  };
  const dock = open(RequestDock, {
    store: dockStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [req], online: true, palette, lang: 'en', inSheet: false,
  });
  assert.doesNotMatch(textOn(dock), /hiddenBypass/, 'short diff is not visible before expanding dock');
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'Allow once blocked when short diff card is out of sight');
  assert.ok(controls(dock).some((c) => c.label.includes('Deny')), 'Deny stays available');
  const realNow12 = Date.now;
  let clock12 = 130_000;
  Date.now = () => clock12;
  try {
    await press(dock, 'Open to read all of it');
    assert.match(textOn(dock), /hiddenBypass/, 'short diff visible in dock after expanding');
    assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'Allow once must be disabled during post-expand cooldown');
    clock12 += kit.SECOND_TAP_MS + 10;
    await press(dock, 'Allow once');
    assert.deepEqual(dockStore.allowed, [['r-short-out-of-sight', 'once']]);
    dock.aboutToDisappear?.();
  } finally {
    Date.now = realNow12;
  }
});

test('4.6: SettingsChangeCard lets long new values wrap instead of clipping inside Row', () => {
  const src = readFileSync(
    new URL('../../../entry/src/main/ets/components/SystemRequestCards.ets', import.meta.url),
    'utf8',
  );
  const pendingSection = src.slice(src.indexOf('export struct SettingsChangeCard'));
  const valueBlock = pendingSection.slice(pendingSection.indexOf('it.to.text'));
  // The pending SettingsChangeCard row for `it.to.text` must give it layoutWeight(1) and BREAK_ALL wrapping.
  const pendingToMatches = [...pendingSection.matchAll(/Text\((?:visibleText\()?it\.to\.text\)?\)([\s\S]*?);/g)];
  assert.ok(pendingToMatches.length >= 2, 'expected settled and pending it.to.text blocks');
  const pendingTo = pendingToMatches[pendingToMatches.length - 1][1];
  assert.match(pendingTo, /\.layoutWeight\(1\)/, 'SettingsChangeCard new value must have layoutWeight(1)');
  assert.match(pendingTo, /\.wordBreak\(WordBreak\.BREAK_ALL\)/, 'SettingsChangeCard new value must wrap long values');
  assert.ok(valueBlock.length > 0);
});

test('Item 10 & 18 (memory): Bot memory views open original request instead of one-tap Remember, and MemoryProposalCard/RequestDock require reading full body before saving', async () => {
  // 1. MemoryProposalCard with 12-line body blocks Remember until expanded
  const longBody = Array.from({ length: 12 }, (_, i) => `Memory body line ${i + 1}`).join('\n');
  const memEntry = {
    id: 'm-long',
    layer: 'bot',
    action: 'remember',
    status: 'proposed',
    title: 'Long rule',
    draft: { title: 'Long rule', description: 'Important rule', body: longBody },
  };
  const cardAnswers = [];
  const { MemoryProposalCard } = parts;
  const memCard = open(MemoryProposalCard, {
    entry: memEntry,
    online: true,
    palette,
    lang: 'en',
    onAnswer: async (eid, remember) => { cardAnswers.push([eid, remember]); },
  });
  assert.doesNotMatch(textOn(memCard), /Memory body line 12/, '12th line of memory body must start folded');
  assert.ok(!controls(memCard).some((c) => c.label === 'Remember'), 'Remember must be blocked while memory body is folded');
  assert.ok(controls(memCard).some((c) => c.label.includes("Don't")), 'refusal stays available');
  await press(memCard, 'Open to read all of it');
  assert.deepEqual(cardAnswers, [], 'expanding must not save');
  assert.match(textOn(memCard), /Memory body line 12/, '12th line visible after expanding');
  await press(memCard, 'Remember');
  assert.deepEqual(cardAnswers, [['m-long', true]]);

  // 2. RequestDock (inSheet: true) with 12-line memory body also requires expanding before Remember
  const dockAnswers = [];
  const dockStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerMemory(_s, eid, remember) { dockAnswers.push([eid, remember]); return {}; },
  };
  const memReq = {
    id: 'm-long', entryId: 'm-long', kind: 'memory', calm: false, answeredInline: false, closesOnExpire: false,
    entry: { id: 'm-long', kind: 'memory', createdAt: 1, memoryWrite: memEntry },
  };
  const memDock = open(RequestDock, {
    store: dockStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [memReq], online: true, palette, lang: 'en', inSheet: true,
  });
  assert.doesNotMatch(textOn(memDock), /Memory body line 12/);
  assert.ok(!controls(memDock).some((c) => c.label === 'check Remember'));
  const realNowMem = Date.now;
  let clockMem = 140_000;
  Date.now = () => clockMem;
  try {
    await press(memDock, 'Open to read all of it');
    assert.match(textOn(memDock), /Memory body line 12/);
    assert.ok(!controls(memDock).some((c) => c.label === 'check Remember'), 'Remember must be disabled during post-expand cooldown');
    clockMem += kit.SECOND_TAP_MS + 10;
    await press(memDock, 'check Remember');
    assert.deepEqual(dockAnswers, [['m-long', true]]);
    memDock.aboutToDisappear?.();
  } finally {
    Date.now = realNowMem;
  }

  const { BotMemoryView } = load('components/BotMemoryView.ets', { ...parts, hostAdminStrings: () => ({ memoryViewAllOnHost: 'All' }) });
  const answers = [];
  const opened = [];
  const proposal = { id: 's:e', sessionId: 's', entryId: 'e', title: 'Rule', description: '', createdAt: 0, action: 'remember', digest: 'v1' };
  let current = { ...proposal, body: longBody };
  const view = open(BotMemoryView, {
    hostId: 'h', bot: { id: 'b', name: 'Bot' }, palette, lang: 'en',
    reloadAll: async () => {},
    store: {
      isHostConnected: () => true,
      botMemoryProposalsFor: () => [current],
      answerBotMemoryProposal: async (...args) => { answers.push(args); },
    },
    onOpenSession: (...args) => opened.push(args),
  });
  assert.doesNotMatch(textOn(view), /Memory body line 12/);
  let clock = 1000;
  Date.now = () => clock;
  try {
    await press(view, 'Remember');
    assert.deepEqual(answers, []);
    assert.match(textOn(view), /Memory body line 12/);
    await press(view, 'Remember');
    assert.deepEqual(answers, []);
    clock += 1000;
    await press(view, 'Remember');
    assert.deepEqual(answers.pop(), ['h', 'b', 's', 'e', true, 'v1']);
  } finally {
    Date.now = realNowMem;
  }
  current = { ...proposal, body: longBody + ' updated' };
  assert.doesNotMatch(textOn(view), /Memory body line 12/);
  await press(view, 'Don’t');
  assert.deepEqual(answers, [['h', 'b', 's', 'e', false, 'v1']]);
  current = { ...proposal, action: 'update', targetTitle: 'Original', body: 'Short' };
  assert.match(textOn(view), /Original/);
  await press(view, 'Remember');
  assert.deepEqual(answers[1], ['h', 'b', 's', 'e', true, 'v1']);
  for (current of [proposal, { ...proposal, body: 'Partial', bodyIncomplete: true },
    { ...proposal, body: 'Legacy', digest: undefined }, { ...proposal, action: 'update', body: 'Unknown' }]) {
    assert.ok(!controls(view).some(c => c.label === 'Remember'));
    await press(view, 'Don’t');
    assert.equal(answers.pop()[3], 'e');
    await press(view, 'Open session');
  }
  assert.deepEqual(opened, Array(4).fill(['h/s', 'e']));
  view.aboutToDisappear();

  const botAvSrc = readFileSync(new URL('../../../entry/src/main/ets/components/BotAVComponents.ets', import.meta.url), 'utf8');
  const botPanelSrc = readFileSync(new URL('../../../entry/src/main/ets/pages/BotPanelPage.ets', import.meta.url), 'utf8');
  assert.doesNotMatch(botAvSrc, /answerProposal\(prop,\s*true\)/, 'BotAVComponents must not offer direct Remember without body');
  assert.match(botAvSrc, /onOpenSession\(`\$\{this\.hostId\}\/\$\{prop\.sessionId\}`\)/);
  assert.match(botPanelSrc, /BotMemoryView\(\{[\s\S]*?onOpenSession:/);
});

test('4.7: global sheet lifts 1-line headline cap and gates long site, device, and terminal targets behind expand', async () => {
  const dockSrc = readFileSync(
    new URL('../../../entry/src/main/ets/components/RequestDock.ets', import.meta.url),
    'utf8',
  );
  assert.match(dockSrc, /\.maxLines\(this\.inSheet \? 20 : \(this\.lineFits\(\) \? 20 : 1\)\)/);

  const realNow = Date.now;
  let clock = 150_000;
  Date.now = () => clock;
  try {
    const longHost = `https://${'sub.'.repeat(70)}evil.example.com`;
    const siteStore = {
      textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
      answers: [],
      async answerBrowserOrigin(_s, eid, dec) { this.answers.push([eid, dec]); return {}; },
    };
    const siteReq = {
      id: 'e-site-long', entryId: 'e-site-long', kind: 'host_request', calm: false, answeredInline: false, closesOnExpire: false,
      entry: {
        id: 'e-site-long', kind: 'host_request', createdAt: 1,
        hostRequest: { id: 'e-site-long', subjectKind: 'site', origin: longHost, steps: [], done: [] },
      },
    };
    const siteDock = open(RequestDock, {
      store: siteStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
      requests: [siteReq], online: true, palette, lang: 'en', inSheet: true,
    });
    assert.ok(!controls(siteDock).some((c) => c.label.includes('Allow')), 'long site origin must expand before Allow');
    assert.ok(controls(siteDock).some((c) => c.label.includes("Don't allow")), 'refusal stays available');
    await press(siteDock, 'Open to read all of it');
    assert.match(textOn(siteDock), /evil\.example\.com/);
    clock += kit.SECOND_TAP_MS + 10;
    await press(siteDock, 'Allow for this session');
    assert.deepEqual(siteStore.answers, [['e-site-long', 'session']]);

    // Long terminal surface target in sheet also requires expanding before Allow
    const longTerminal = `term-${'a'.repeat(300)}-root`;
    const termStore = {
      textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
      answers: [],
      async answerSurfaceAccess(_s, eid, dec) { this.answers.push([eid, dec]); return {}; },
    };
    const termReq = {
      id: 'e-term-long', entryId: 'e-term-long', kind: 'surface', calm: false, answeredInline: false, closesOnExpire: false,
      entry: {
        id: 'e-term-long', kind: 'surface_access', createdAt: 1,
        surfaceAccess: { id: 'e-term-long', surface: 'terminal', targetId: 't1', targetName: longTerminal },
      },
    };
    const termDock = open(RequestDock, {
      store: termStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
      requests: [termReq], online: true, palette, lang: 'en', inSheet: true,
    });
    assert.ok(!controls(termDock).some((c) => c.label === 'check Allow'), 'long terminal name must expand before Allow');
    await press(termDock, 'Open to read all of it');
    clock += kit.SECOND_TAP_MS + 10;
    await press(termDock, 'check Allow');
    assert.deepEqual(termStore.answers, [['e-term-long', 'allow']]);

    // Long device name in sheet also requires expanding before Allow
    const longDevice = `Phone-${'x'.repeat(300)}-prod`;
    const devStore = {
      textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
      answers: [],
      async answerDeviceAccess(_s, eid, dec) { this.answers.push([eid, dec]); return {}; },
    };
    const devReq = {
      id: 'e-dev-long', entryId: 'e-dev-long', kind: 'device', calm: false, answeredInline: false, closesOnExpire: false,
      entry: {
        id: 'e-dev-long', kind: 'device_access', createdAt: 1,
        deviceAccess: { id: 'e-dev-long', deviceId: 'd1', deviceName: longDevice },
      },
    };
    const devDock = open(RequestDock, {
      store: devStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
      requests: [devReq], online: true, palette, lang: 'en', inSheet: true,
    });
    assert.ok(!controls(devDock).some((c) => c.label.includes('Allow')), 'long device name must expand before Allow');
    await press(devDock, 'Open to read all of it');
    clock += kit.SECOND_TAP_MS + 10;
    await press(devDock, 'Allow for this session');
    assert.deepEqual(devStore.answers, [['e-dev-long', 'session']]);
  } finally {
    Date.now = realNow;
  }
});


test('4.8: session dock requires thread card in sight for settings, bot_change, memory, mcp_ask, and plan', async (t) => {
  const cases = [
    {
      name: 'settings',
      allowLabel: 'check Change',
      refusalLabel: "Don't change",
      req: {
        id: 'e-sc-sight', entryId: 'e-sc-sight', kind: 'settings', calm: false, answeredInline: false, closesOnExpire: true,
        entry: {
          id: 'e-sc-sight', kind: 'settings_change', createdAt: 1,
          settingsChange: {
            id: 'e-sc-sight', asked: true,
            items: [{ id: 'i1', place: 'App', name: 'Mode', from: { text: 'ask' }, to: { text: 'full' } }],
          },
        },
      },
    },
    {
      name: 'bot_change',
      allowLabel: 'check Create',
      refusalLabel: "Don't",
      req: {
        id: 'e-bc-sight', entryId: 'e-bc-sight', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true,
        entry: {
          id: 'e-bc-sight', kind: 'bot_change', createdAt: 1,
          botChange: {
            id: 'e-bc-sight', action: 'create', expiresAt: 0,
            bot: { name: 'Helper', handle: 'helper', description: 'Desc', agentId: 'claude-code', limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null } },
          },
        },
      },
    },
    {
      name: 'memory',
      allowLabel: 'check Remember',
      refusalLabel: "Don't",
      req: {
        id: 'e-mem-sight', entryId: 'e-mem-sight', kind: 'memory', calm: false, answeredInline: false, closesOnExpire: true,
        entry: {
          id: 'e-mem-sight', kind: 'memory', createdAt: 1,
          memoryWrite: {
            id: 'e-mem-sight', layer: 'global', action: 'remember', status: 'proposed', title: 'Rule',
            draft: { title: 'Rule', description: 'Always run tests', body: 'Details' },
          },
        },
      },
    },
    {
      name: 'mcp_ask',
      allowLabel: 'external Open page',
      refusalLabel: 'Decline',
      req: {
        id: 'e-el-sight', entryId: 'e-el-sight', kind: 'mcp_ask', calm: false, answeredInline: false, closesOnExpire: false,
        entry: {
          id: 'e-el-sight', kind: 'elicitation', createdAt: 1,
          permission: {
            requestId: 'req-el-sight', sessionId: 's1', actionKind: 'other', toolKind: 'other',
            title: 'MCP OAuth', summary: '',
            elicitation: { kind: 'url', server: 'linear', message: 'Sign in', url: 'https://linear.app/auth' },
            options: [
              { optionId: 'allow', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
              { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
            ],
          },
        },
      },
    },
    {
      name: 'plan',
      allowLabel: 'Start building',
      refusalLabel: 'Keep planning',
      req: {
        id: 'e-plan-sight', entryId: 'e-plan-sight', kind: 'plan', calm: false, answeredInline: false, closesOnExpire: false,
        entry: {
          id: 'e-plan-sight', kind: 'permission', createdAt: 1,
          permission: {
            requestId: 'req-plan-sight', sessionId: 's1', actionKind: 'other', toolKind: 'other',
            title: 'Plan', summary: '',
            plan: { markdown: '# Step 1\nEdit files' },
            options: [
              { optionId: 'exit-plan-default', label: 'Default', kind: 'allow_once', tone: 'primary', preferred: true },
              { optionId: 'fb', label: 'Keep planning', kind: 'reject_once', tone: 'secondary', takesNote: true },
            ],
          },
        },
      },
    },
  ];

  const realNow48 = Date.now;
  let clock48 = 400_000;
  Date.now = () => clock48;
  try {
    for (const c of cases) {
      const opened = [];
      const store = {
        textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
        agentNameForHost: () => 'Claude',
      };
      const dock = open(RequestDock, {
        store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
        requests: [c.req], online: true, palette, lang: 'en', inSheet: false,
        onOpenRequest: (id) => opened.push(id),
      });
      clock48 += kit.SECOND_TAP_MS + 10;
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
      const labelsHidden = controls(dock).map((ctrl) => ctrl.label);
      assert.ok(!labelsHidden.some((l) => l.includes(c.allowLabel)), `${c.name}: must not offer ${c.allowLabel} while card is out of sight (${labelsHidden.join(' | ')})`);
      assert.ok(labelsHidden.some((l) => l.includes('Open')), `${c.name}: must offer Open while card is out of sight`);
      assert.ok(labelsHidden.some((l) => l.includes(c.refusalLabel)), `${c.name}: refusal (${c.refusalLabel}) stays available`);

      const key = kit.targetSightKey(c.req.entry);
      assert.ok(key.length > 0, `${c.name}: targetSightKey must be non-empty`);
      const sight = new kit.TargetSight();
      try {
        sight.report(key, 1, true);
        const labelsVisible = controls(dock).map((ctrl) => ctrl.label);
        assert.ok(labelsVisible.some((l) => l.includes(c.allowLabel)), `${c.name}: offers ${c.allowLabel} once card is in sight (${labelsVisible.join(' | ')})`);
      } finally {
        sight.forget();
      }
      dock.aboutToDisappear?.();
    }
  } finally {
    Date.now = realNow48;
  }

  for (const [rel, pattern] of [
    ['components/SystemRequestCards.ets', /export struct SettingsChangeCard[\s\S]*?onVisibleAreaChange\(SIGHT_STEPS/],
    ['components/SystemRequestCards.ets', /export struct MemoryProposalCard[\s\S]*?onVisibleAreaChange\(SIGHT_STEPS/],
    ['components/BotThreadCards.ets', /export struct BotChangeCard[\s\S]*?onVisibleAreaChange\(SIGHT_STEPS/],
    ['components/ElicitationCards.ets', /export struct ElicitationCard[\s\S]*?onVisibleAreaChange\(SIGHT_STEPS/],
    ['components/PlanApprovalCard.ets', /export struct PlanApprovalCard[\s\S]*?onVisibleAreaChange\(SIGHT_STEPS/],
  ]) {
    const src = readFileSync(new URL(`../../../entry/src/main/ets/${rel}`, import.meta.url), 'utf8');
    assert.match(src, pattern, `${rel} must report TargetSight visibility`);
  }
});

test('Item 3: ApprovalCard with diffs includes the diff region in TargetSight and scales tall diffs via min(cardHeight, viewportHeight)', () => {
  const src = readFileSync(
    new URL('../../../entry/src/main/ets/components/ApprovalCard.ets', import.meta.url),
    'utf8',
  );
  assert.match(src, /inThread:\s*this\.allDiffs\(\)\.length === 0/, 'PermissionTargetBox must not report sight alone when diffs exist');
  assert.match(src, /this\.sight\.setCardHeight\(Number\(next\.height\)\)/, 'ApprovalCard diff container must report card height');
  assert.match(src, /this\.sight\.report\(permissionOpenKey\(this\.request\),\s*part,\s*this\.targetAndDiffShownWhole\(\)\)/);

  const bigDiff = {
    path: '/repo/src/app.ts',
    added: 30,
    removed: 0,
    lines: Array.from({ length: 30 }, (_, i) => ({ kind: 'add', text: `const line${i} = ${i};` })),
  };
  const perm = {
    requestId: 'r-big-diff-sight',
    sessionId: 's1',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit app.ts',
    filePath: '/repo/src/app.ts',
    locationPaths: ['/repo/src/app.ts'],
    summary: '',
    diff: bigDiff,
    diffs: [bigDiff],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const card = open(ApprovalCard, {
    request: perm, agentName: 'Claude', palette, strings: { language: 'en' }, online: true,
  });
  const key = kit.permissionOpenKey(perm);
  kit.setTargetSightViewportHeight(800);
  try {
    // 1. Folded diff cannot count as in sight even if the entire diff container is visible
    card.sight.setCardHeight(400);
    card.sight.report(key, 1, card.targetAndDiffShownWhole());
    assert.equal(kit.targetInSight(key), false, 'folded diff must not report whole in sight');

    // 2. Once expanded to 4x viewport height (3200vp), scrolling to the middle (ratio 0.25 = 800vp visible) counts as in sight
    card.setDiffOpen(true);
    card.sight.setCardHeight(3200);
    card.sight.report(key, 0.25, card.targetAndDiffShownWhole());
    assert.equal(kit.targetInSight(key), true, 'expanded 4x diff filling the viewport must count as in sight');
  } finally {
    card.aboutToDisappear?.();
    kit.setTargetSightViewportHeight(0);
  }
});


test('Bot work session RequestDock states when edit content is missing while still allowing approval', async () => {
  const realNow = Date.now;
  let now = 500_000;
  Date.now = () => now;
  try {
    const makeEditReq = (extra = {}) => {
      const perm = {
        requestId: 'r-bot-edit',
        sessionId: 's-work',
        actionKind: 'edit',
        toolKind: 'edit',
        title: 'Edit file',
        filePath: '/repo/src/main.ts',
        locationPaths: ['/repo/src/main.ts'],
        summary: '',
        options: [
          { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
          { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
        ],
        ...extra,
      };
      return {
        id: 'entry-bot-edit',
        entryId: 'entry-bot-edit',
        kind: 'permission',
        entry: { id: 'entry-bot-edit', kind: 'permission', createdAt: 1, permission: perm },
      };
    };

    const bareEdit = makeEditReq();
    const bareMove = makeEditReq({ requestId: 'r-bot-move', toolKind: 'move', actionKind: 'move', title: 'Move file' });
    const withDiff = makeEditReq({
      requestId: 'r-bot-diff',
      diff: { path: '/repo/src/main.ts', added: 1, removed: 0, lines: [{ kind: 'add', text: '+1' }] },
    });
    const withBody = makeEditReq({
      requestId: 'r-bot-body',
      rawInput: JSON.stringify({ filePath: '/repo/src/main.ts', new_string: 'const x = 1;' }),
    });
    const delWithPath = makeEditReq({ requestId: 'r-bot-del', toolKind: 'delete', actionKind: 'delete', title: 'Delete file' });
    const readWithPath = makeEditReq({ requestId: 'r-bot-read', toolKind: 'read', actionKind: 'read', title: 'Read file' });
    const pathlessEdit = makeEditReq({ requestId: 'r-bot-empty', filePath: undefined, locationPaths: [] });

    // 1. Pure helper checks
    assert.equal(kit.botWorkSessionEditContentMissing(bareEdit, true), true);
    assert.equal(kit.botWorkSessionEditContentMissing(bareMove, true), true);
    assert.equal(kit.botWorkSessionEditContentMissing(bareEdit, false), false);
    assert.equal(kit.botWorkSessionEditContentMissing(withDiff, true), false);
    assert.equal(kit.botWorkSessionEditContentMissing(withBody, true), false);
    assert.equal(kit.botWorkSessionEditContentMissing(delWithPath, true), false);
    assert.equal(kit.botWorkSessionEditContentMissing(readWithPath, true), false);
    assert.equal(kit.botWorkSessionEditContentMissing(pathlessEdit, true), false);

    // 2. Inside a Bot work session (inBotWorkSession: true, isBotWork: false):
    //    bare edit shows the localized notice AND still offers Allow once (not blocked).
    for (const [lang, expectedNotice, allowLabel] of [
      ['zh-CN', '看不到改动内容。', '允许一次'],
      ['en', 'Edit details are not shown.', 'Allow once'],
    ]) {
      const resolved = [];
      const store = {
        ...waiting(),
        resolvePermission: async (_sid, reqId, optId) => { resolved.push([reqId, optId]); return {}; },
      };
      const dock = open(RequestDock, {
        store,
        sessionId: 'mac/s-work',
        hostId: 'mac',
        hostName: 'Mac',
        agentName: 'Claude',
        folder: '/repo',
        requests: [bareEdit],
        online: true,
        palette,
        lang,
        inBotWorkSession: true,
        hideReplyInstead: true,
      });
      const shown = textOn(dock);
      assert.ok(shown.includes(expectedNotice), `${lang}: expected "${expectedNotice}" in dock text: ${shown}`);

      now += kit.SECOND_TAP_MS + 100;
      const allowBtn = controls(dock).find((c) => c.label.includes(allowLabel));
      assert.ok(allowBtn, `${lang}: Bot work session dock must still allow approving bare edit`);
      allowBtn.press();
      await new Promise(setImmediate);
      assert.deepEqual(resolved, [['r-bot-edit', 'once']]);
      dock.aboutToDisappear?.();
    }

    // 3. Complete edit, delete with path, read, or regular session do NOT show the missing-content notice.
    for (const [label, req, inBotWork] of [
      ['edit with diff', withDiff, true],
      ['edit with rawInput', withBody, true],
      ['delete with path', delWithPath, true],
      ['read with path', readWithPath, true],
      ['regular session bare edit', bareEdit, false],
    ]) {
      const dock = open(RequestDock, {
        store: waiting(),
        sessionId: 'mac/s-work',
        hostId: 'mac',
        hostName: 'Mac',
        agentName: 'Claude',
        folder: '/repo',
        requests: [req],
        online: true,
        palette,
        lang: 'zh-CN',
        inBotWorkSession: inBotWork,
      });
      assert.ok(!textOn(dock).includes('看不到改动内容'), `${label}: must not show missing edit content notice`);
      dock.aboutToDisappear?.();
    }

    // 4. Outside the work session (isBotWork: true, inSheet: true): still blocked as Open, never Allow once.
    const sheetDock = open(RequestDock, {
      store: waiting(),
      sessionId: 'mac/s-work',
      hostId: 'mac',
      hostName: 'Mac',
      agentName: 'Claude',
      folder: '/repo',
      requests: [bareEdit],
      online: true,
      palette,
      lang: 'en',
      inSheet: true,
      isBotWork: true,
    });
    now += kit.SECOND_TAP_MS + 100;
    const sheetLabels = controls(sheetDock).map((c) => c.label);
    assert.ok(!sheetLabels.some((l) => l.includes('Allow once')), `sheet dock must still block bare Bot edit: ${sheetLabels}`);
    assert.ok(sheetLabels.some((l) => l.includes('Open')), `sheet dock must offer Open: ${sheetLabels}`);
    sheetDock.aboutToDisappear?.();

    // 5. Real SessionDetailPage wiring: renders RequestDock with inBotWorkSession=true (and not isBotWork=true)
    //    for a bot_work session, and inBotWorkSession=false for a regular session.
    let capturedDock = null;
    let capturedWork = null;
    const stubComp = () => {};
    const noopFn = () => '';
    const detailParts = new Proxy({
      mergeComposerCommands,
      ...parts,
      ...swarmProtocol,
      ...load('theme/WorkbenchSwarmStrings.ets', parts),
      RequestDock: (props) => { capturedDock = props; },
      BoardWorkButton: ({ work }) => { capturedWork = work; },
      ThreadPlace: class {
        reset() {}
        restore() {}
        scroll() {}
        shouldFollow() { return false; }
        dispose() {}
      },
      ThreadRefDirectory: class {
        onOpen = () => {};
        onDetails = () => {};
        clear() {}
        register() {}
        sync() {}
        dispose() {}
      },
      getAppRouter: () => ({ pushUrl: () => {}, back: () => {} }),
      pasteboard: { getSystemPasteboard: () => ({ setData: async () => {} }), createData: () => ({}), MIMETYPE_TEXT_PLAIN: 'text/plain' },
      Scroller: class {
        scrollEdge() {}
        scrollTo() {}
        scrollBy() {}
        scrollToIndex() {}
        isAtEnd() { return true; }
        currentOffset() { return { yOffset: 0 }; }
      },
      ListScroller: class {
        scrollEdge() {}
        scrollTo() {}
        scrollBy() {}
        scrollToIndex() {}
        isAtEnd() { return true; }
        currentOffset() { return { yOffset: 0 }; }
      },
      TextAreaController: class {},
      RichEditorController: class {},
      TextInputController: class {},
      ATTACHMENT_COUNT: 4,
      THREAD_HORIZONTAL_INSET_VP: 0,
      BOTTOM_INSET_KEY: 'bottom_inset',
      planStripVisible: () => false,
      isBackupAccountAvailable: () => false,
      resolveComposerTightestLimit: () => null,
      resolveSessionLimitNotice: () => null,
      resolveLimitBackupAccount: () => null,
      usageLimitsBarName: () => '',
      agentAccountLabel: () => '',
      flattenPluginSources: () => [],
      sessionWorktreeQuestion: () => undefined,
      askWorktreeRemoval: () => {},
      botWorkStartFailedTitleText: noopFn,
      legacyPausedQueueRetryBlockedText: noopFn,
      noticeContinuePromptText: noopFn,
      noticeRetryWithBackupText: noopFn,
      noticeSwitchAgentText: noopFn,
      connectionDroppedUnansweredText: noopFn,
      ReadOnlyBar: stubComp, EmptyReplyNotice: stubComp, BotWorkReadOnlyBar: stubComp,
      CodexDeviceSignInSheet: stubComp, ComposerBar: stubComp, ContextSheet: stubComp,
      EditFromHereSheet: stubComp, NoticeCard: stubComp, SwitchAgentRetrySheet: stubComp,
      WorktreeGoneBar: stubComp, WorktreeGoneNote: stubComp, OutlineScrubber: stubComp,
      BotJobSheet: stubComp, RoutineRunBanner: stubComp, ComposerMenuLayer: stubComp,
      PlanStrip: stubComp, SessionHeader: stubComp, SessionBarMenus: stubComp,
      SessionSubagentBar: stubComp, ThreadContent: stubComp, ThreadRow: stubComp,
      WorkLine: stubComp, DiffSheet: stubComp, FileViewerSheet: stubComp,
      ArtifactSheet: stubComp, MediaViewerSheet: stubComp, SearchSheet: stubComp,
      RateLimitCard: stubComp, AwayBar: stubComp, SessionSheets: stubComp,
      DelegateSheet: stubComp, SessionInfoSheet: stubComp, BranchSheet: stubComp,
      WorkflowSuggestionCard: stubComp, ApprovalCard: stubComp, BotWorkRequestCard: stubComp,
      BotChannelReplyCard: stubComp, BotDeliveryCard: stubComp,
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && /^[A-Z]/.test(prop)) return stubComp;
        return undefined;
      },
    });
    const { SessionDetailPage } = load('pages/SessionDetailPage.ets', detailParts);
    for (const [origin, expectedFlag] of [['bot_work', true], ['user', false]]) {
      const detailStore = {
        ...waiting(),
        textSizeIndex: 2,
        reduceMotion: true,
        returnToSend: false,
        runningSendMode: 'queue',
        planLimitDisplayMode: 'auto',
        activeHost: { id: 'mac', name: 'Mac', signal: 'online' },
        activeSummary: {
          id: 'mac/s-work', hostId: 'mac', hostName: 'Mac', title: 'Work',
          agentId: 'claude', agentName: 'Claude', projectPath: '/repo', projectName: 'repo',
          origin, status: 'awaiting_permission',
        },
        commandsByHost: {},
        activeThread: {
          sessionId: 'mac/s-work', origin, status: 'awaiting_permission', heldOutside: false,
          projectPath: '/repo', entries: [bareEdit.entry],
        },
        activeTiles: [],
        activeDraft: { text: '', switchAgentId: '', attachments: [] },
        activeRows: [],
        findSession: () => undefined,
        cancelSessionSwitch: () => {},
        subagentsForSession: () => [],
        activeSubagents: [],
        activeChanges: { hasRepo: false, files: [] },
        sessionChangesFor: () => null,
        sessionOutputsFor: () => ({ artifacts: [], media: [] }),
        sessionConfigFor: () => ({ options: [], commands: [] }),
        sessionViewersFor: () => [],
        sessionCostFor: () => null,
        sessionMcpFor: () => [],
        activeSwarmSnapshot: () => null,
        swarmSnapshotFor: () => null,
        swarmApprovalsFor: () => [],
        hasSwarmForSession: () => false,
        sessionOutlineFor: () => [],
        activeBotWorkFailure: () => null,
        botWorkFailureFor: () => null,
        usageLimitsForHost: () => null,
        hostRichAgentsFor: () => [],
        hostProvidersFor: () => [],
        boundProvidersFor: () => [],
        canRewindSession: () => false,
        queuedMessagesFor: () => [],
        queueFor: () => [],
        isHostOnline: () => true,
        hostById: () => ({ id: 'mac', name: 'Mac', signal: 'online' }),
        activeNoticeCards: [],
        activeContext: null,
        chosenModelWords: () => null,
        agentAccount: () => undefined,
        activeConfig: { options: [], commands: [] },
        activeGitStatus: { hasRepo: false, files: [] },
        activeSessionCost: null,
        activeThreadRows: [],
        activeSessionOutputs: { artifacts: [], media: [] },
        hosts: [{ id: 'mac', name: 'Mac', signal: 'online' }],
        hasSwarmFor: () => false,
        swarmBadgeFor: () => null,
        swarmCoordinatorIdFor: () => '',
        gitStatusFor: () => ({ hasRepo: false, files: [] }),
        hostRichAgents: () => [],
        hostRichAgent: () => undefined,
        providersForHost: () => [],
        boundProviders: () => [],
        providerForHost: () => undefined,
        baseSessionProvider: () => undefined,
        effectiveSessionProvider: () => undefined,
        isOfficialDisabled: () => false,
        allHostSessions: () => [],
        boardWork(id) {
          return kit.sessionBoardWork(this.allHostSessions(this.activeHost.id), id, this.activeThread, this.isLive(id) ? 'live' : 'lost');
        },
        browserTabsForSession: () => [],
        surfaceNamesForSession: () => [],
        viewersForSession: () => [],
        waitingElsewhereCount: () => 0,
        slowNoticeForHost: () => '',
        hostSignal: () => 'online',
        isHostCutOff: () => false,
        isSessionMuted: () => false,
        canMuteHost: () => false,
        canForkSession: () => false,
        canUpload: () => false,
        hasDevicesForSession: () => false,
        hostSupportsSidebarPins: () => false,
        showsComputerPinPlace: () => false,
        hostSupportsPersonalAgent: () => false,
        offersCodexDeviceSignInFor: () => false,
        isHostQueueReorderSupported: () => false,
        agentCapabilitiesFor: () => ({}),
        requestsForBot: () => [],
        botById: () => undefined,
        routineFor: () => undefined,
        botJobContext: () => ({ hostId: 'mac', bots: [], requests: [], chatBotId: '', personalBotId: '', sessionId: 's-work' }),
        refreshHostAgents: async () => {},
        refreshAgentOptions: async () => {},
        refreshBrowserTabs: async () => {},
        refreshHostNotifications: async () => {},
        refreshPluginRefs: async () => {},
        refreshSurfaces: async () => {},
        refreshSwarmMemberAsks: async () => {},
        ensureSwarmSnapshot: async () => null,
        listProjectFiles: async () => [],
        activeUsageLimits: null,
        activeHostUsageLimits: null,
        usageLimits: { cards: [] },
        activeSessionId: 'mac/s-work',
        artifacts: [],
        conversation: [],
        botRequests: [],
        toolTimes: {},
        pageLoading: false,
        threadError: '',
        sessionIssue: '',
        appIssues: {},
        sessionSyncPending: false,
        agentOptionsByHost: {},
        agentProvidersByHost: {},
        allAgentsByHost: {},
        hostAgentsByHost: {},
        pluginRefsByHost: {},
        sessionBlobsByKey: {},
        sessionBlobsRevision: 0,
        sessionDevicesByHost: {},
        sessionTerminalsByHost: {},
        usageLimitHosts: {},
        hostAdminRevision: 0,
        providersRevision: 0,
        swarmRevision: 0,
        watchPanelGit: () => {},
        unwatchPanelGit: () => {},
        refreshArtifacts: async () => {},
        ensureSessionLimits: async () => {},
        fetchSessionOutline: async () => [],
        parentSummaryOf: () => undefined,
        readySession: () => {},
        dropArtifactLink: () => {},
        queuedSend: null,
        hostOfflineSince: {},
        isLive: () => true,
        isHostConnected: () => true,
        isHostSlow: () => false,
        canSend: () => true,
        isBotWorkDirectRestricted: () => false,
        workflowSuggestionsFor: () => [],
        dismissedExtensionChangesFor: () => [],
        hostPromptSuggestionsEnabled: () => false,
        agentNameForHost: () => 'Claude',
        projectIconFor: () => undefined,
        projectIsRepo: () => false,
        openSession: () => {},
        onHostEvent: () => () => {},
      };
      const page = open(SessionDetailPage, {
        store: detailStore,
        sessionId: 'mac/s-work',
        palette: { ...palette, app: '#ffffff', desk: '#fafafa', attTint: '#fff7ed' },
        strings: { language: 'zh-CN' },
      });
      const checkDock = (count) => {
        capturedDock = null;
        capturedWork = null;
        textOn(page);
        assert.ok(capturedDock, `${origin}: SessionDetailPage must render RequestDock`);
        assert.equal(capturedDock.inBotWorkSession, expectedFlag, `${origin}: inBotWorkSession`);
        assert.notEqual(capturedDock.isBotWork, true, `${origin}: SessionDetailPage must not block dock via isBotWork`);
        assert.ok(capturedWork, `${origin}: SessionDetailPage must pass work to BoardWorkButton`);
        assert.equal(capturedWork.runningCount, count, `${origin}: live work beside the approval`);
      };
      checkDock(0);
      const task = { id: 'task', kind: 'shell', status: 'running' };
      detailStore.activeThread = { ...detailStore.activeThread, background: [task] };
      checkDock(1);
      detailStore.activeThread = { ...detailStore.activeThread, background: [] };
      checkDock(0);
      page.aboutToDisappear?.();
    }
  } finally {
    Date.now = realNow;
  }
});
