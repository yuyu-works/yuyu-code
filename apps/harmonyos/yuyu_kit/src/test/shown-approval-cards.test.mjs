import { targetComputerNotPairedText } from '../../../entry/src/main/ets/yuyu/YuyuWorkflowText.ts';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { PendingActionTracker } from '../../../entry/src/main/ets/yuyu/YuyuPendingActions.ts';
import * as choiceMenu from '../../../entry/src/main/ets/state/ChoiceMenuModel.ts';
import * as botFeedback from '../../../entry/src/main/ets/state/BotActionFeedback.ts';
import { needCardIdentity } from '../../../entry/src/main/ets/yuyu/parity/YuyuNeedModel.ts';
import { shouldLeaveOverviewDetail } from '../../../entry/src/main/ets/state/OverviewDecisionNote.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { HostSessions, ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import * as requestFeedback from '../../../entry/src/main/ets/state/RequestAnswerFeedback.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '../main/ets/index.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import * as removalText from '../../../entry/src/main/ets/yuyu/YuyuBotRemovalText.ts';
import * as extText from '../../../entry/src/main/ets/yuyu/YuyuExtensionChangeText.ts';
import { formatFileCount, yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText, personalAgentCopy } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { pendingErrorMessage } from '../../../entry/src/main/ets/yuyu/YuyuPendingText.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  parseManagedSshServer,
  parseBotChangeEntry,
  parseBotChannelReplyEntry,
  parseBotSshAccessEntry,
  parseBotTargetAccessEntry,
  parseBotView,
} from '../../../entry/src/main/ets/state/BotProtocol.ts';
import { parseProjectMcpEntry } from '../../../entry/src/main/ets/state/RequestProtocol.ts';
import { all, controls, load, open, textOn } from './ets-page.mjs';

const botActions = {
  isBotActionBusy: () => false,
  async runBotAction(_key, _lead, _lang, action) { await action(); return true; },
};

const palette = {
  card: '#ffffff', subtle: '#f5f5f5', codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777',
  faint: '#999999', line: '#cccccc', lineSubtle: '#dddddd', lineStrong: '#aaaaaa',
  primaryBg: '#111111', primaryInk: '#ffffff',
  danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee', dangerBorder: '#ffaaaa',
  warning: '#b45309', warningTint: '#fef3c7', ok: '#15803d', successTint: '#ecfdf5',
  control: '#2563eb', controlTint: '#eff6ff', att: '#b45309', attTint: '#fef3c7', attDot: '#d97706', attRing: '#f59e0b', info: '#0369a1', infoTint: '#e0f2fe',
  planPaper: '#fafafa', tray: '#ffffff', threadMuted: '#555555', threadFaint: '#888888',
};

const parts = {
  targetComputerNotPairedText,
  ...kit, ownAnswers, ...requestFeedback,
  ...serverCopy, ...botFeedback,
  ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle: () => {},
  ...extText,
  ...removalText,
  yuyuUiCopy,
  formatFileCount,
  botAsksText,
  pendingErrorMessage,
  MONO_FONT_FAMILY: 'monospace',
  scaledFont: (size) => size,
  resolveProtectedPalette: () => palette,
  stringsFor: (lang) => ({ language: lang }),
  PendingActionTracker,
  ...load('components/ChoiceMenu.ets', choiceMenu),
  showAppToast: () => {},
  openGuardedExternalLink: () => {},
  formatReportSubmitError: () => 'Report failed',
  HostCallError: class extends Error {},
  submitDecisionAnswer: async () => {},
  copyPlainText: () => {},
  personalAgentCopy,
  TurnDots: () => {},
  MarkdownText: () => {},
  BotSourceBadge: () => {},
  BotMiniTag: () => {},
  BotAvatarView: () => {},
  BotDeliverableList: () => {},
  BotRequestStatusPill: () => {},
  JobAvatar: () => {},
  RoutineChangeDock: () => {},
  DecisionDock: () => {},
  SshAccessDock: () => {},
  SshExecDock: () => {},
  SshRolloutDock: () => {},
  AskedAccessRows: () => {},
  showsAskedAccess: () => false,
  DiffBlock: () => {},
  QuestionCard: () => {},
  PlanApprovalCard: () => {},
  ElicitationCard: () => {},
  agentMarkMedia: () => undefined,
  setTimeout: (fn) => { fn(); return 1; },
  clearTimeout: () => {},
};
for (const path of [
  'theme/OverviewStrings.ets',
  'theme/ProjectStrings.ets',
  'theme/RequestStrings.ets',
  'theme/SessionStrings.ets',
  'theme/BotStrings.ets',
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/McpStrings.ets',
  'theme/RoutineStrings.ets',
  'theme/SshSessionStrings.ets',
  'components/RequestCardParts.ets',
  'components/PermissionTargetBox.ets',
  'components/BotV2Parts.ets',
  'components/McpChangeCards.ets',
  'components/ExtensionChangeCards.ets',
  'components/BotThreadCards.ets',
  'components/BotThreadCardsV2.ets',
  'components/SystemRequestCards.ets',
  'components/RequestDock.ets',
]) {
  Object.assign(parts, load(path, parts));
}

const {
  BotChannelReplyCard,
  BotSshAccessCard,
  BotTargetAccessCard,
  BotChangeCard,
  ProjectMcpCard,
  RequestDock,
} = parts;

async function press(page, label) {
  const ctrl = controls(page).find((c) => c.label.includes(label));
  assert.ok(ctrl, `expected control containing "${label}", got: ${controls(page).map((c) => c.label).join(' | ')}`);
  ctrl.press();
  await new Promise(setImmediate);
}

test('all 5 LiveSessions answer RPCs include shown on allow/confirm/send and omit shown on keep/decline/skip', () => {
  const wire = new LiveSessions('h1', 'Mac');

  const sendReply = wire.answerBotChannelReply('b1', 'rep-1', true, undefined, ['files']);
  assert.equal(sendReply.method, 'bots.channelReplyAnswer');
  assert.deepEqual(sendReply.params.shown, ['files']);
  const keepReply = wire.answerBotChannelReply('b1', 'rep-1', false, undefined, ['files']);
  assert.equal(keepReply.params.shown, undefined);

  const confirmBot = wire.answerBotChange('s1', 'e1', 'confirm', true, undefined, ['tools']);
  assert.equal(confirmBot.method, 'bots.answerChange');
  assert.deepEqual(confirmBot.params.shown, ['tools']);
  const declineBot = wire.answerBotChange('s1', 'e1', 'decline', true, undefined, ['tools']);
  assert.equal(declineBot.params.shown, undefined);

  const allowHandoff = wire.answerBotTargetAccess('s1', 'e2', 'allow_once', 'all_projects', [], undefined, undefined, ['handoff']);
  assert.equal(allowHandoff.method, 'sessions.answerBotTargetAccess');
  assert.deepEqual(allowHandoff.params.shown, ['handoff']);
  const declineHandoff = wire.answerBotTargetAccess('s1', 'e2', 'decline', undefined, undefined, undefined, undefined, ['handoff']);
  assert.equal(declineHandoff.params.shown, undefined);

  const trustFolder = wire.answerProjectMcp('s1', 'e3', 'use', ['folderTrust']);
  assert.equal(trustFolder.method, 'sessions.answerProjectMcp');
  assert.deepEqual(trustFolder.params.shown, ['folderTrust']);
  const skipFolder = wire.answerProjectMcp('s1', 'e3', 'skip', ['folderTrust']);
  assert.equal(skipFolder.params.shown, undefined);

  const confirmExt = wire.answerExtensionChange('s1', 'e4', 'confirm', ['allowedTools']);
  assert.equal(confirmExt.method, 'market.answerExtensionChange');
  assert.deepEqual(confirmExt.params.shown, ['allowedTools']);
  const declineExt = wire.answerExtensionChange('s1', 'e4', 'decline', ['allowedTools']);
  assert.equal(declineExt.params.shown, undefined);
});

test('files: BotChannelReplyCard decodes and lists file name, size, kind, problem, folds >4 files before Send, and sends shown=["files"]', async () => {
  const entry = parseBotChannelReplyEntry({
    id: 'cr-1',
    botId: 'b1',
    replyId: 'rep-files',
    channelKey: 'feishu',
    channelTitle: 'Feishu',
    chatTitle: 'Release Group',
    ask: { senderLabel: 'Alice', text: 'Please share the build report' },
    body: 'Here are the files.',
    state: 'waiting',
    files: [
      { name: 'chart.png', size: 2048, kind: 'image' },
      { name: 'notes.txt', size: 512, kind: 'file', problem: 'unsupported' },
      { name: 'gone.pdf', size: 4096, kind: 'file', problem: 'missing' },
      { name: 'edited.csv', size: 1024, kind: 'file', problem: 'changed' },
      { name: 'secret-5th.zip', size: 8192, kind: 'file' },
    ],
  });
  assert.ok(entry);
  assert.equal(entry.files?.length, 5);

  const sent = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true,
    async answerBotChannelReply(_h, _b, replyId, send, _text, _check, shown) {
      sent.push({ replyId, send, shown });
    },
  };
  const card = open(BotChannelReplyCard, {
    store, hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
  });
  const before = textOn(card);
  assert.match(before, /Alice: Please share the build report/);
  assert.match(before, /chart\.png/);
  assert.match(before, /图片/);
  assert.match(before, /2\.0 KB/);
  assert.match(before, /notes\.txt/);
  assert.match(before, /这个渠道还不能发文件/);
  assert.match(before, /找不到了，不会发出/);
  assert.match(before, /改过了，不会发出/);
  assert.doesNotMatch(before, /secret-5th\.zip/, '5th file must be folded initially');
  assert.ok(!controls(card).some((c) => c.label.includes('发送')), 'Send blocked while 5th file is folded');
  assert.ok(controls(card).some((c) => c.label.includes('留在')), 'Keep stays available while folded');

  await press(card, '打开看全文');
  assert.match(textOn(card), /secret-5th\.zip/, '5th file visible after expanding');
  await press(card, '发送');
  assert.deepEqual(sent, [{ replyId: 'rep-files', send: true, shown: ['files'] }]);
});

test('tools & item 11: BotChangeCard and RequestDock render before/after diff, uninstalled tools, folded roleMarkdown, block unlisted diffs, and send shown=["tools"]', async (t) => {
  const longRole = Array.from({ length: 12 }, (_, i) => `# Rule line ${i + 1}`).join('\n');
  const wireBase = {
    name: 'OpsBot', handle: 'ops', description: 'Same desc',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'codex', model: 'gpt-5', effort: 'medium',
    targets: [], scope: { kind: 'standard' },
    limits: { maxConcurrent: 2, maxDaily: 10, timeLimitMinutes: null, maxUnattendedRounds: null },
    grants: [],
    ownTools: [{ kind: 'mcp', id: 'mcp-old', name: 'old-db', title: 'Old DB', source: 'manual' }],
    installedTools: true,
    roleMarkdown: 'Old short role',
  };
  const updateEntry = parseBotChangeEntry({
    id: 'bc-upd',
    action: 'update',
    botId: 'b1',
    expiresAt: 0,
    before: wireBase,
    bot: {
      ...wireBase,
      model: 'gpt-5-pro',
      limits: { maxConcurrent: 5, maxDaily: 10, timeLimitMinutes: null, maxUnattendedRounds: null },
      ownTools: [{ kind: 'skill', id: 'sk-new', name: 'audit', title: 'Security Audit', source: 'catalog' }],
      installedTools: false,
      roleMarkdown: longRole,
    },
  });
  assert.ok(updateEntry);
  assert.equal(updateEntry.hasUnlistedChanges, undefined);

  const answers = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    hostById: () => ({ id: 'h1', name: 'Mac' }),
    ...botActions,
    botById: () => undefined,
    botAvatarUrl: () => '',
    agentNameForHost: (_h, id) => id === 'codex' ? 'Codex' : id,
    async answerBotChange(_s, entryId, decision, _keep, _created, shown) {
      answers.push({ entryId, decision, shown });
    },
  };

  // 1. BotChangeCard in thread
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry: updateEntry, online: true, palette, lang: 'zh-CN',
  });
  const cardText = textOn(card);
  assert.match(cardText, /原来: Codex · gpt-5 · medium/);
  assert.match(cardText, /现在: Codex · gpt-5-pro · medium/);
  assert.match(cardText, /同时 2/);
  assert.match(cardText, /同时 5/);
  assert.doesNotMatch(cardText, /Same desc/, 'unchanged description must not be listed');
  assert.match(cardText, /\+ 技能 · Security Audit/);
  assert.match(cardText, /- MCP · Old DB/);
  assert.match(cardText, /会从电脑上卸载/);
  assert.match(cardText, /电脑里已装的/);
  assert.match(cardText, /不用/);
  assert.doesNotMatch(cardText, /Rule line 12/, 'long roleMarkdown starts folded');
  assert.ok(!controls(card).some((c) => c.label.includes('更新')), 'Confirm blocked while role is folded');

  await press(card, '打开看全文');
  assert.match(textOn(card), /Rule line 12/);
  await press(card, '更新');
  assert.deepEqual(answers, [{ entryId: 'bc-upd', decision: 'confirm', shown: ['tools'] }]);

  // 2. RequestDock (inSheet: false) enforces BOTH in-sight gate AND folded role gate + SecondTap
  answers.length = 0;
  const dockReq = {
    id: 'bc-upd', entryId: 'bc-upd', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true,
    entry: { id: 'bc-upd', kind: 'bot_change', createdAt: 1, botChange: updateEntry },
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 200_000 });
  const bcSight = new kit.TargetSight();
  try {
    const dock = open(RequestDock, {
      store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
      requests: [dockReq], online: true, palette, lang: 'zh-CN', inSheet: false,
    });
    assert.match(textOn(dock), /会从电脑上卸载/);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    assert.doesNotMatch(textOn(dock), /Rule line 12/);
    assert.ok(!controls(dock).some((c) => c.label === 'check 更新'), 'blocked while card out of sight');
    assert.ok(controls(dock).some((c) => c.label.includes('打开')), 'offers Open while card out of sight');
    bcSight.report(kit.targetSightKey(dockReq.entry), 1, true);
    assert.ok(!controls(dock).some((c) => c.label === 'check 更新'), 'still blocked while dock roleMarkdown is folded');
    await press(dock, '打开看全文');
    assert.match(textOn(dock), /Rule line 12/);
    assert.ok(!controls(dock).some((c) => c.label === 'check 更新'), 'Confirm must be disabled during post-expand cooldown');
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    await press(dock, 'check 更新');
    assert.deepEqual(answers, [{ entryId: 'bc-upd', decision: 'confirm', shown: ['tools'] }]);
    dock.aboutToDisappear?.();
  } finally {
    bcSight.forget();
    t.mock.timers.reset();
  }

  // 3. Unlisted diff blocks confirm and warns "这台手机看不懂的内容"
  const unlistedEntry = parseBotChangeEntry({
    id: 'bc-unk',
    action: 'update',
    botId: 'b1',
    expiresAt: 0,
    before: { ...wireBase, futureFlag: false },
    bot: { ...wireBase, futureFlag: true },
  });
  assert.equal(unlistedEntry?.hasUnlistedChanges, true);
  const unkCard = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry: unlistedEntry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(unkCard), /这台手机看不懂的内容/);
  assert.ok(!controls(unkCard).some((c) => c.label.includes('更新')), 'must not offer confirm on unlisted diff');
  assert.ok(controls(unkCard).some((c) => c.label.includes('拒绝')), 'decline stays available');
  const unkDock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [{ id: 'bc-unk', entryId: 'bc-unk', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'bc-unk', kind: 'bot_change', createdAt: 1, botChange: unlistedEntry } }],
    online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  assert.match(textOn(unkDock), /这台手机看不懂的内容/);
  assert.ok(!controls(unkDock).some((c) => c.label === 'check 更新'));
  assert.ok(controls(unkDock).some((c) => c.label.includes('拒绝')));

  // 4. Create proposal with ownTools lists skills & MCP
  const createEntry = parseBotChangeEntry({
    id: 'bc-cr',
    action: 'create',
    expiresAt: 0,
    bot: {
      ...wireBase,
      ownTools: [{ kind: 'skill', id: 'sk-1', name: 'deploy', title: 'Deploy Skill', source: 'catalog' }],
    },
  });
  const createCard = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry: createEntry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(createCard), /技能 · Deploy Skill/);
});

test('handoff: BotTargetAccessCard and RequestDock render target Bot, fold long handoff text, offer only Allow once + Deny, and send shown=["handoff"]', async (t) => {
  const longText = Array.from({ length: 12 }, (_, i) => `Task detail line ${i + 1}`).join('\n');
  const entry = parseBotTargetAccessEntry({
    id: 'ta-ho',
    botId: 'b1',
    botName: 'TriageBot',
    botHandle: 'triage',
    hostId: null,
    hostName: 'Mac',
    platform: 'darwin',
    online: true,
    alreadyAuthorizedHost: false,
    availableProjects: [],
    existingProjects: [],
    reason: '',
    expiresAt: 0,
    handoff: { botId: 'b2', name: 'ReleaseBot', handle: 'release', text: longText },
  });
  assert.equal(entry?.handoff?.handle, 'release');

  const answers = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerBotTargetAccess(_s, entryId, decision, _mode, _paths, _level, _reg, shown) {
      answers.push({ entryId, decision, shown });
    },
  };

  // 1. BotTargetAccessCard
  const card = open(BotTargetAccessCard, {
    store, fullSessionId: 'h1/s1', entry, online: true, palette, lang: 'zh-CN',
  });
  const beforeCard = textOn(card);
  assert.match(beforeCard, /ReleaseBot \(@release\)/);
  assert.doesNotMatch(beforeCard, /Task detail line 12/, 'long handoff text starts folded');
  assert.ok(!controls(card).some((c) => c.label.includes('允许一次')), 'Allow once blocked while handoff text folded');
  assert.ok(!controls(card).some((c) => c.label.includes('加入授权') || c.label.includes('始终')), 'no permanent grant button on handoff');
  await press(card, '打开看全文');
  assert.match(textOn(card), /Task detail line 12/);
  assert.ok(!controls(card).some((c) => c.label.includes('加入授权') || c.label.includes('始终')));
  await press(card, '允许一次');
  assert.deepEqual(answers, [{ entryId: 'ta-ho', decision: 'allow_once', shown: ['handoff'] }]);

  // 2. RequestDock
  answers.length = 0;
  const dockReq = {
    id: 'ta-ho', entryId: 'ta-ho', kind: 'bot_target_access', calm: false, answeredInline: false, closesOnExpire: true,
    entry: { id: 'ta-ho', kind: 'bot_target_access', createdAt: 1, botTargetAccess: entry },
  };
  const dock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [dockReq], online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  assert.match(textOn(dock), /ReleaseBot \(@release\)/);
  assert.doesNotMatch(textOn(dock), /Task detail line 12/);
  assert.ok(!controls(dock).some((c) => c.label.includes('始终允许')));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 210_000 });
  try {
    await press(dock, '打开看全文');
    assert.match(textOn(dock), /Task detail line 12/);
    assert.ok(!controls(dock).some((c) => c.label.includes('允许一次')), 'Allow once must be disabled during post-expand cooldown');
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    await press(dock, '允许一次');
    assert.deepEqual(answers, [{ entryId: 'ta-ho', decision: 'allow_once', shown: ['handoff'] }]);
    dock.aboutToDisappear?.();
  } finally {
    t.mock.timers.reset();
  }
});

test('folderTrust: ProjectMcpCard and RequestDock render agent trust title/body, omit Use all, and send shown=["folderTrust"]', async () => {
  const entry = parseProjectMcpEntry({
    id: 'pm-ft',
    servers: [],
    folderTrust: true,
  });
  assert.equal(entry?.folderTrust, true);

  // 1. ProjectMcpCard
  const cardAnswers = [];
  const card = open(ProjectMcpCard, {
    entry, agentName: 'Gemini CLI', online: true, palette, lang: 'zh-CN',
    onAnswer: async (entryId, decision) => { cardAnswers.push({ entryId, decision }); },
  });
  const cardText = textOn(card);
  assert.match(cardText, /让 Gemini CLI 信任这个文件夹？/);
  assert.match(cardText, /不再每条命令都问/);
  assert.match(cardText, /Hook/);
  const cardLabels = controls(card).map((c) => c.label);
  assert.ok(cardLabels.some((l) => l === '信任'), `expected Trust button: ${cardLabels}`);
  assert.ok(cardLabels.some((l) => l === '跳过'), `expected Skip button: ${cardLabels}`);
  assert.ok(!cardLabels.some((l) => l.includes('全部使用')), `must not offer Use all on folderTrust: ${cardLabels}`);
  await press(card, '信任');
  assert.deepEqual(cardAnswers, [{ entryId: 'pm-ft', decision: 'use' }]);

  // 2. RequestDock (with ProjectSettingsDock)
  const dockAnswers = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerProjectMcp(_s, entryId, decision, shown) { dockAnswers.push({ entryId, decision, shown }); return {}; },
  };
  const dockReq = {
    id: 'pm-ft', entryId: 'pm-ft', kind: 'project_mcp', calm: true, answeredInline: false, closesOnExpire: false,
    entry: { id: 'pm-ft', kind: 'project_mcp', createdAt: 1, projectMcp: entry },
  };
  const dock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac', agentName: 'Gemini CLI',
    requests: [dockReq], online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  const dockText = textOn(dock);
  assert.match(dockText, /让 Gemini CLI 信任这个文件夹？/);
  assert.match(dockText, /Hook/);
  const dockLabels = controls(dock).map((c) => c.label);
  assert.ok(!dockLabels.some((l) => l.includes('全部使用')), `RequestDock must not offer Use all: ${dockLabels}`);
  await press(dock, 'check 信任');
  assert.deepEqual(dockAnswers, [{ entryId: 'pm-ft', decision: 'use', shown: ['folderTrust'] }]);

  // ThreadEntryView wires shown=['folderTrust'] on ProjectMcpCard
  const tev = readFileSync(new URL('../../../entry/src/main/ets/components/ThreadEntryView.ets', import.meta.url), 'utf8');
  assert.match(tev, /answerProjectMcp\(this\.sessionId,\s*entryId,\s*decision,\s*decision !== 'skip' \? \['folderTrust'\] : undefined\)/);
});

test('allowedTools: plugin extension_change renders allowedTools and sends shown=["allowedTools"] on confirm', async () => {
  const entry = kit.parseExtensionChangeEntry({
    id: 'ext-plg',
    action: 'install',
    expiresAt: 1000,
    install: {
      kind: 'plugin',
      title: 'Deployer',
      sourceLabel: 'github.com/org/deployer',
      trust: 'external',
      risk: 'high',
      runtimeTier: 1,
      allowedTools: ['Bash', 'Edit'],
    },
    items: [],
    outcome: null,
  });
  assert.ok(entry);
  const enRows = extText.extensionChangePreviewRows(entry, 'en');
  assert.ok(enRows.some((r) => r.value === 'Bash, Edit'), `plugin allowedTools missing in EN rows: ${JSON.stringify(enRows)}`);
  const zhRows = extText.extensionChangePreviewRows(entry, 'zh-CN');
  assert.ok(zhRows.some((r) => r.value === 'Bash, Edit'), `plugin allowedTools missing in ZH rows: ${JSON.stringify(zhRows)}`);

  const dockAnswers = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerExtensionChange(_s, entryId, decision, shown) {
      dockAnswers.push({ entryId, decision, shown });
      return { kind: 'ok' };
    },
  };
  const dockReq = {
    id: 'ext-plg', entryId: 'ext-plg', kind: 'extension_change', calm: false, answeredInline: false, closesOnExpire: true,
    entry: { id: 'ext-plg', kind: 'extension_change', createdAt: 1, extensionChange: entry },
  };
  const dock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [dockReq], online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  assert.match(textOn(dock), /Bash, Edit/);
  await press(dock, '打开看全文');
  await press(dock, 'check 安装');
  assert.deepEqual(dockAnswers, [{ entryId: 'ext-plg', decision: 'confirm', shown: ['allowedTools'] }]);

  const tev = readFileSync(new URL('../../../entry/src/main/ets/components/ThreadEntryView.ets', import.meta.url), 'utf8');
  assert.match(tev, /answerExtensionChange\(this\.sessionId,\s*entryId,\s*decision,\s*decision === 'confirm' \? \['allowedTools'\] : undefined\)/);
});

test('approvalCardCopy has EN/ZH parity, Chinese characters in zh-CN, and zero Kettu branding', () => {
  const en = kit.approvalCardCopy('en');
  const zh = kit.approvalCardCopy('zh-CN');
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of Object.keys(en)) {
    assert.ok(en[key].length > 0 && zh[key].length > 0, key);
    if (key !== 'botChangeMcpKind') assert.match(zh[key], /[\u4e00-\u9fff]/, `missing Chinese in zh.${key}`);
    assert.doesNotMatch(en[key], /kettu/i, `Kettu leak in en.${key}`);
    assert.doesNotMatch(zh[key], /kettu/i, `Kettu leak in zh.${key}`);
  }
});


// Mirrors desktop src/agent-host/bots/tools.ts legacyCardFields(grants)
function wireLegacyCardFields(grants) {
  const hostMap = new Map();
  const rank = { read: 1, write: 2, commands: 3, full: 4 };
  let high = null;
  for (const g of grants) {
    if (g.kind === 'project' || g.kind === 'folder' || g.kind === 'computer') {
      const lv = g.level;
      if (high === null || rank[lv] > rank[high]) high = lv;
      const key = g.hostId ?? 'local';
      const cur = hostMap.get(key) ?? { hostId: g.hostId, hostName: g.hostName ?? 'Mac', projectMode: 'selected_projects', projectPaths: [] };
      if (g.kind === 'computer') {
        cur.projectMode = 'all_projects';
        cur.projectPaths = [];
      } else if (cur.projectMode !== 'all_projects') {
        cur.projectPaths.push(g.path);
      }
      hostMap.set(key, cur);
    }
  }
  const authorizedHosts = [...hostMap.values()];
  const targets = [];
  for (const h of authorizedHosts) {
    for (const p of h.projectPaths) targets.push({ hostId: h.hostId ?? undefined, projectPath: p });
  }
  const targetMode = authorizedHosts.some((h) => h.projectMode === 'all_projects') ? 'all' : 'selected';
  const scopeLevel = high === null ? 'read' : (high === 'full' ? 'commands' : high);
  return {
    grants: [...grants],
    authorizedHosts,
    unassignedTargetPolicy: 'ask',
    targetMode,
    targets,
    scope: { level: scopeLevel, web: true },
  };
}

function makeBotChangeStore(answers) {
  return {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    hostById: (id) => ({ id, name: id === 'h2' ? 'Build Box' : 'Mac' }),
    ...botActions,
    botById: () => undefined,
    botAvatarUrl: () => '',
    agentNameForHost: (_h, id) => id === 'codex' ? 'Codex' : id,
    async answerBotChange(_s, entryId, decision, _keep, _created, shown) {
      answers.push({ entryId, decision, shown });
    },
  };
}

const LEGACY_TEST_BASE = {
  name: 'ReleaseBot',
  handle: 'release',
  description: 'Handles releases',
  avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'codex',
  model: 'gpt-5',
  effort: 'medium',
  limits: { maxConcurrent: 2, maxDaily: 10, timeLimitMinutes: 30, maxUnattendedRounds: 4, inactivityLimitMinutes: null },
  roleMarkdown: 'Follow release checklist.',
  showWorkInProjects: true,
};

test('bot-change-legacy 1: adding a project grant with derived legacy fields allows confirming and lists the project', async () => {
  const beforeGrants = [];
  const afterGrants = [
    { kind: 'project', hostId: null, hostName: 'Mac', path: '/Users/me/work/yuyu-code', name: 'yuyu-code', level: 'write' },
  ];
  const entry = parseBotChangeEntry({
    id: 'bc-add-proj',
    action: 'update',
    botId: 'b1',
    expiresAt: 0,
    before: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(beforeGrants) },
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(afterGrants) },
  });
  assert.ok(entry);
  assert.equal(entry.hasUnlistedChanges, undefined, 'derived legacy fields must not flag unlisted changes');

  const answers = [];
  const store = makeBotChangeStore(answers);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
  });
  const text = textOn(card);
  assert.doesNotMatch(text, /这台手机看不懂的内容/);
  assert.match(text, /yuyu-code/);
  assert.ok(controls(card).some((c) => c.label === '更新'), `confirm must be offered: ${controls(card).map((c) => c.label)}`);
  await press(card, '更新');
  assert.deepEqual(answers, [{ entryId: 'bc-add-proj', decision: 'confirm', shown: ['tools'] }]);

  answers.length = 0;
  const dock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [{ id: 'bc-add-proj', entryId: 'bc-add-proj', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'bc-add-proj', kind: 'bot_change', createdAt: 1, botChange: entry } }],
    online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  assert.doesNotMatch(textOn(dock), /这台手机看不懂的内容/);
  assert.match(textOn(dock), /\/Users\/me\/work\/yuyu-code/);
  await press(dock, 'check 更新');
  assert.deepEqual(answers, [{ entryId: 'bc-add-proj', decision: 'confirm', shown: ['tools'] }]);
});

test('bot-change-legacy 2: upgrading a folder grant from read to full with derived legacy scope change allows confirming and shows before -> after levels', async () => {
  const beforeGrants = [
    { kind: 'folder', hostId: null, hostName: 'Mac', path: '/Users/me/docs', name: 'docs', level: 'read' },
  ];
  const afterGrants = [
    { kind: 'folder', hostId: null, hostName: 'Mac', path: '/Users/me/docs', name: 'docs', level: 'full' },
  ];
  const entry = parseBotChangeEntry({
    id: 'bc-up-level',
    action: 'update',
    botId: 'b1',
    expiresAt: 0,
    before: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(beforeGrants) },
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(afterGrants) },
  });
  assert.ok(entry);
  assert.equal(entry.hasUnlistedChanges, undefined);

  const answers = [];
  const store = makeBotChangeStore(answers);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
  });
  const text = textOn(card);
  assert.doesNotMatch(text, /这台手机看不懂的内容/);
  assert.match(text, /只读 → 完全访问/);
  await press(card, '更新');
  assert.deepEqual(answers, [{ entryId: 'bc-up-level', decision: 'confirm', shown: ['tools'] }]);
});

test('bot-change-legacy 3: creating a new Bot with grants and derived legacy fields allows confirming', async () => {
  const grants = [
    { kind: 'project', hostId: null, hostName: 'Mac', path: '/Users/me/app', name: 'app', level: 'commands' },
    { kind: 'computer', hostId: 'h2', hostName: 'Build Box', level: 'read' },
  ];
  const entry = parseBotChangeEntry({
    id: 'bc-create-grants',
    action: 'create',
    expiresAt: 0,
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(grants) },
  });
  assert.ok(entry);
  assert.equal(entry.hasUnlistedChanges, undefined);

  const answers = [];
  const store = makeBotChangeStore(answers);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
  });
  const text = textOn(card);
  assert.doesNotMatch(text, /这台手机看不懂的内容/);
  assert.match(text, /app/);
  assert.match(text, /Build Box/);
  await press(card, '创建');
  assert.deepEqual(answers, [{ entryId: 'bc-create-grants', decision: 'confirm', shown: ['tools'] }]);
});

test('bot-change-legacy 4: legacy-only change without grants is still blocked as unlisted', () => {
  const entry = parseBotChangeEntry({
    id: 'bc-old-host',
    action: 'update',
    botId: 'b1',
    expiresAt: 0,
    before: {
      ...LEGACY_TEST_BASE,
      authorizedHosts: [],
      targets: [],
      targetMode: 'selected',
      unassignedTargetPolicy: 'ask',
      scope: { level: 'read', web: true },
    },
    bot: {
      ...LEGACY_TEST_BASE,
      authorizedHosts: [{ hostId: null, hostName: 'Mac', projectMode: 'selected_projects', projectPaths: ['/Users/me/secret'] }],
      targets: [{ projectPath: '/Users/me/secret' }],
      targetMode: 'selected',
      unassignedTargetPolicy: 'ask',
      scope: { level: 'commands', web: true },
    },
  });
  assert.ok(entry);
  assert.equal(entry.hasUnlistedChanges, true);

  const store = makeBotChangeStore([]);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(card), /这台手机看不懂的内容/);
  assert.ok(!controls(card).some((c) => c.label === '更新'), 'must block confirm when legacy fields change without grants');
  assert.ok(controls(card).some((c) => c.label === '拒绝'), 'decline stays available');

  // Legacy-only create (no grants, only legacy authorizedHosts/targets) also blocks confirm
  const legacyCreate = parseBotChangeEntry({
    id: 'bc-old-create',
    action: 'create',
    expiresAt: 0,
    bot: {
      ...LEGACY_TEST_BASE,
      authorizedHosts: [{ hostId: null, hostName: 'Mac', projectMode: 'selected_projects', projectPaths: ['/Users/me/secret'] }],
      targets: [{ projectPath: '/Users/me/secret' }],
      targetMode: 'selected',
      unassignedTargetPolicy: 'ask',
      scope: { level: 'commands', web: true },
    },
  });
  assert.equal(legacyCreate?.hasUnlistedChanges, true);
});

test('bot-change-legacy 5: unknown new fields, unknown grant kinds, inactivityLimitMinutes, cleared role, and unlisted update diffs are handled strictly', async () => {
  const grants = [{ kind: 'project', hostId: null, hostName: 'Mac', path: '/repo', name: 'repo', level: 'read' }];
  const withGrants = { ...LEGACY_TEST_BASE, ...wireLegacyCardFields(grants) };

  // 5a. Unknown new top-level field on update AND on create still blocks
  const unkUpdate = parseBotChangeEntry({
    id: 'bc-unk-upd', action: 'update', botId: 'b1', expiresAt: 0,
    before: { ...withGrants, newSecretCapability: false },
    bot: { ...withGrants, newSecretCapability: true },
  });
  assert.equal(unkUpdate?.hasUnlistedChanges, true);
  const unkCreate = parseBotChangeEntry({
    id: 'bc-unk-cr', action: 'create', expiresAt: 0,
    bot: { ...withGrants, newSecretCapability: true },
  });
  assert.equal(unkCreate?.hasUnlistedChanges, true);

  // 5b. Unknown grant kind inside grants array still blocks
  const unkGrant = parseBotChangeEntry({
    id: 'bc-unk-grant', action: 'update', botId: 'b1', expiresAt: 0,
    before: withGrants,
    bot: {
      ...withGrants,
      grants: [...grants, { kind: 'email', address: 'ops@example.com', level: 'send' }],
    },
  });
  assert.equal(unkGrant?.hasUnlistedChanges, true);
  const unkGrantCard = open(BotChangeCard, {
    store: makeBotChangeStore([]), fullSessionId: 'h1/s1', hostId: 'h1', entry: unkGrant, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(unkGrantCard), /这台手机看不懂的内容/);
  assert.ok(!controls(unkGrantCard).some((c) => c.label === '更新'));

  // 5c. Changing only limits.inactivityLimitMinutes is rendered and can be confirmed
  const idleEntry = parseBotChangeEntry({
    id: 'bc-idle', action: 'update', botId: 'b1', expiresAt: 0,
    before: withGrants,
    bot: { ...withGrants, limits: { ...withGrants.limits, inactivityLimitMinutes: 25 } },
  });
  assert.ok(idleEntry);
  assert.equal(idleEntry.hasUnlistedChanges, undefined);
  const idleAnswers = [];
  const idleCard = open(BotChangeCard, {
    store: makeBotChangeStore(idleAnswers), fullSessionId: 'h1/s1', hostId: 'h1', entry: idleEntry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(idleCard), /无操作 25 分钟停止/);
  await press(idleCard, '更新');
  assert.deepEqual(idleAnswers, [{ entryId: 'bc-idle', decision: 'confirm', shown: ['tools'] }]);

  // 5d. Clearing roleMarkdown is rendered as Before -> None and can be confirmed
  const clearRoleEntry = parseBotChangeEntry({
    id: 'bc-clear-role', action: 'role_edit', botId: 'b1', expiresAt: 0,
    before: withGrants,
    bot: { ...withGrants, roleMarkdown: '' },
  });
  assert.ok(clearRoleEntry);
  assert.equal(clearRoleEntry.hasUnlistedChanges, undefined);
  const roleAnswers = [];
  const roleCard = open(BotChangeCard, {
    store: makeBotChangeStore(roleAnswers), fullSessionId: 'h1/s1', hostId: 'h1', entry: clearRoleEntry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(roleCard), /Follow release checklist\./);
  assert.match(textOn(roleCard), /无/);
  await press(roleCard, '保存角色');
  assert.deepEqual(roleAnswers, [{ entryId: 'bc-clear-role', decision: 'confirm', shown: ['tools'] }]);

  // 5e. Unknown limits sub-field or an update with zero renderable diffs blocks confirm
  const unkLimitEntry = parseBotChangeEntry({
    id: 'bc-unk-lim', action: 'update', botId: 'b1', expiresAt: 0,
    before: withGrants,
    bot: { ...withGrants, limits: { ...withGrants.limits, futureQuota: 99 } },
  });
  assert.equal(unkLimitEntry?.hasUnlistedChanges, true);
  const emptyDiffEntry = parseBotChangeEntry({
    id: 'bc-empty', action: 'update', botId: 'b1', expiresAt: 0,
    before: withGrants,
    bot: { ...withGrants },
  });
  const emptyCard = open(BotChangeCard, {
    store: makeBotChangeStore([]), fullSessionId: 'h1/s1', hostId: 'h1', entry: emptyDiffEntry, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(emptyCard), /这台手机看不懂的内容/);
  assert.ok(!controls(emptyCard).some((c) => c.label === '更新'), 'update with no listed changes must not offer confirm');
});

test('botGrantDisplayLabel resolves hosts strictly by ID across all 4 views, never trusts agent hostName, and highlights full access', () => {
  const gMac = { kind: 'project', hostId: 'h-mac', hostName: 'Fake Name', path: '/srv/app', name: 'spoofed', level: 'write' };
  const gBox = { kind: 'project', hostId: 'h-box', hostName: 'Mac Studio', path: '/srv/app', name: 'spoofed', level: 'write' };
  const gUnknownSpoofed = { kind: 'computer', hostId: 'h-prod-9', hostName: 'Mac Studio', level: 'full' };
  const gUnknownBlank = { kind: 'computer', hostId: 'h-prod-9', level: 'full' };
  const gPeerTarget = { kind: 'project', hostId: 'h-peer', hostName: 'Mac Studio', path: '/srv/peer', level: 'read' };
  const gHomeSpoofed = { kind: 'computer', hostId: null, hostName: 'Other Box', level: 'full' };
  const gHomeFolder = { kind: 'folder', hostId: null, hostName: 'Other Box', path: '/srv/data', level: 'read' };

  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    hostById: (id) => id === 'h-mac' ? { id, name: 'Mac Studio' } : (id === 'h-box' ? { id, name: 'Build Box' } : undefined),
    botTargetsByHost: {
      'h-mac': [{ hostId: 'h-peer', name: 'Linux Peer', platform: 'linux', online: true, isSelf: false, projects: [{ path: '/srv/peer', name: 'Peer API' }] }],
    },
    hostProjectsByHost: {},
    ...botActions,
    botById: () => undefined,
    botAvatarUrl: () => '',
    agentNameForHost: (_h, id) => id,
  };

  // Same path on two computers uses real names by ID (ignoring spoofed g.hostName and g.name)
  assert.equal(kit.botGrantDisplayLabel(gMac, store, 'h-mac', 'zh-CN'), 'Mac Studio · /srv/app');
  assert.equal(kit.botGrantDisplayLabel(gBox, store, 'h-mac', 'zh-CN'), 'Build Box · /srv/app');
  assert.notEqual(
    kit.botGrantDisplayLabel(gMac, store, 'h-mac', 'zh-CN'),
    kit.botGrantDisplayLabel(gBox, store, 'h-mac', 'zh-CN'),
  );
  // Discovered peer target resolves real computer + registered project name + path
  assert.equal(kit.botGrantDisplayLabel(gPeerTarget, store, 'h-mac', 'zh-CN'), 'Linux Peer · Peer API · /srv/peer');

  // Unknown hostId must render the hostId itself, NEVER spoofed hostName and NEVER home computer name
  assert.equal(kit.botGrantDisplayLabel(gUnknownSpoofed, store, 'h-mac', 'zh-CN', '整台电脑'), 'h-prod-9 · 整台电脑');
  assert.equal(kit.botGrantDisplayLabel(gUnknownBlank, store, 'h-mac', 'zh-CN', '整台电脑'), 'h-prod-9 · 整台电脑');
  assert.doesNotMatch(kit.botGrantDisplayLabel(gUnknownSpoofed, store, 'h-mac', 'zh-CN', '整台电脑'), /Mac Studio|这台电脑/);
  assert.doesNotMatch(kit.botGrantDisplayLabel(gUnknownBlank, store, 'h-mac', 'zh-CN', '整台电脑'), /Mac Studio|这台电脑/);

  // hostId === null resolves to home computer real name, ignoring spoofed g.hostName
  assert.equal(kit.botGrantDisplayLabel(gHomeSpoofed, store, 'h-mac', 'zh-CN', '整台电脑'), 'Mac Studio · 整台电脑');
  assert.equal(kit.botGrantDisplayLabel(gHomeFolder, store, 'h-mac', 'zh-CN'), 'Mac Studio · /srv/data');
  // When home host is not in store, falls back to "这台电脑" / "This computer", NEVER spoofed g.hostName
  const emptyStore = { hostById: () => undefined };
  assert.equal(kit.botGrantDisplayLabel(gHomeSpoofed, emptyStore, 'h-missing', 'zh-CN'), '这台电脑');
  assert.equal(kit.botGrantDisplayLabel(gHomeSpoofed, emptyStore, 'h-missing', 'en'), 'This computer');
  assert.equal(kit.botGrantDisplayLabel(gHomeFolder, emptyStore, 'h-missing', 'zh-CN'), '这台电脑 · /srv/data');

  // Direct botChangeDefaultGrantLabel also ignores g.hostName when resolvedHostName is absent
  assert.equal(kit.botChangeDefaultGrantLabel(gMac, 'Mac Studio', 'en'), 'Mac Studio · /srv/app');
  assert.equal(kit.botChangeDefaultGrantLabel(gUnknownSpoofed, undefined, 'en'), 'h-prod-9');
  assert.equal(kit.botChangeDefaultGrantLabel(gHomeFolder, undefined, 'zh-CN'), '这台电脑 · /srv/data');

  // Render BotChangeCard and RequestDock with spoofed/unknown host grants and full access
  const entry = parseBotChangeEntry({
    id: 'bc-host-id-truth',
    action: 'create',
    expiresAt: 0,
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields([gMac, gBox, gUnknownSpoofed, gUnknownBlank]) },
  });
  assert.ok(entry);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h-mac/s1', hostId: 'h-mac', entry, online: true, palette, lang: 'zh-CN',
  });
  const cardText = textOn(card);
  assert.match(cardText, /Mac Studio · \/srv\/app/);
  assert.match(cardText, /Build Box · \/srv\/app/);
  assert.match(cardText, /h-prod-9 · 整台电脑/);
  assert.doesNotMatch(cardText, /Fake Name/);

  const dock = open(RequestDock, {
    store, sessionId: 'h-mac/s1', hostId: 'h-mac', hostName: 'Mac Studio',
    requests: [{ id: 'bc-host-id-truth', entryId: 'bc-host-id-truth', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'bc-host-id-truth', kind: 'bot_change', createdAt: 1, botChange: entry } }],
    online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  const dockText = textOn(dock);
  assert.match(dockText, /Mac Studio · \/srv\/app/);
  assert.match(dockText, /Build Box · \/srv\/app/);
  assert.match(dockText, /h-prod-9 · 整台电脑/);
  assert.doesNotMatch(dockText, /Fake Name/);

  // Full access pill is rendered as a separate warning-colored badge (att / attTint) in RequestDock
  assert.match(dockText, /完全访问/);
  const dockFullPills = all(dock, 'Text').filter((s) =>
    s.borderRadius?.[0] === 999 && s.fontColor?.[0] === palette.att && s.backgroundColor?.[0] === palette.attTint);
  assert.ok(dockFullPills.length >= 2, 'RequestDock must highlight full-access level pills with warning tone (att / attTint)');

  // All 4 views must call the shared botGrantDisplayLabel helper (no fallback to g.hostName)
  for (const rel of ['components/BotThreadCards.ets', 'components/RequestDock.ets', 'pages/BotSettingsPage.ets', 'pages/NewBotPage.ets']) {
    const viewSrc = readFileSync(new URL(`../../../entry/src/main/ets/${rel}`, import.meta.url), 'utf8');
    assert.match(viewSrc, /botGrantDisplayLabel\(/, `${rel} must format Bot grants via shared botGrantDisplayLabel`);
    assert.doesNotMatch(viewSrc, /g\.hostName/, `${rel} must not read untrusted g.hostName`);
  }
});


test('SSH server names come from the computer and keep the real endpoint and hidden marks', async () => {
  const { parseSshVaultServer } = await import('../../../entry/src/main/ets/state/SshVaultProtocol.ts');
  const raw = { id: 'db', alias: 'alias', name: '生产库', host: '10.0.1.10', username: 'ops' };
  const grant = { kind: 'ssh', serverId: 'db', name: 'test', level: 'read' };
  const server = parseManagedSshServer(raw);
  const store = { sshServersByHost: { h: [server] } };
  assert.equal(kit.botGrantDisplayLabel(grant, store, 'h', 'zh-CN'), '生产库（ops@10.0.1.10）');
  assert.equal(parseSshVaultServer(raw).name, '生产库');
  server.name = 'Prod\u202E\nDB';
  server.port = 2222;
  assert.equal(kit.botGrantDisplayLabel(grant, store, 'h', 'en'), 'Prod[U+202E]↵DB (ops@10.0.1.10:2222)');
  server.name = ' ';
  assert.equal(kit.botGrantDisplayLabel(grant, store, 'h', 'en'), 'alias');
});

test('SSH grants look up real server name by serverId and fall back to serverId instead of agent-supplied name', () => {
  const gKnown = { kind: 'ssh', serverId: 'srv-prod', name: 'dev-readonly', level: 'exec' };
  const gHostOnly = { kind: 'ssh', serverId: 'srv-ip', name: 'harmless-box', level: 'read' };
  const gUnknown = { kind: 'ssh', serverId: 'srv-999', name: 'local-sandbox', level: 'exec' };

  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    hostById: (id) => id === 'h-mac' ? { id, name: 'Mac Studio' } : undefined,
    sshServersByHost: {
      'h-mac': [
        { id: 'srv-prod', alias: 'Prod DB', host: '10.0.0.5', port: 22, username: 'ops', groups: [], tier: 'production', note: '' },
        { id: 'srv-ip', alias: '  ', host: '10.0.0.9', port: 22, username: 'ops', groups: [], tier: 'standard', note: '' },
      ],
    },
    ...botActions,
    botById: () => undefined,
    botAvatarUrl: () => '',
    agentNameForHost: (_h, id) => id,
  };

  assert.equal(kit.botGrantDisplayLabel(gKnown, store, 'h-mac', 'zh-CN'), 'Prod DB');
  assert.equal(kit.botGrantDisplayLabel(gHostOnly, store, 'h-mac', 'zh-CN'), '10.0.0.9');
  assert.equal(kit.botGrantDisplayLabel(gUnknown, store, 'h-mac', 'zh-CN'), 'srv-999');
  assert.equal(kit.botChangeDefaultGrantLabel(gUnknown), 'srv-999');

  const entry = parseBotChangeEntry({
    id: 'bc-ssh-truth',
    action: 'create',
    expiresAt: 0,
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields([gKnown, gUnknown]) },
  });
  assert.ok(entry);
  const card = open(BotChangeCard, {
    store, fullSessionId: 'h-mac/s1', hostId: 'h-mac', entry, online: true, palette, lang: 'zh-CN',
  });
  const cardText = textOn(card);
  assert.match(cardText, /Prod DB/);
  assert.match(cardText, /srv-999/);
  assert.doesNotMatch(cardText, /dev-readonly|local-sandbox/);

  const dock = open(RequestDock, {
    store, sessionId: 'h-mac/s1', hostId: 'h-mac', hostName: 'Mac Studio',
    requests: [{ id: 'bc-ssh-truth', entryId: 'bc-ssh-truth', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'bc-ssh-truth', kind: 'bot_change', createdAt: 1, botChange: entry } }],
    online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  const dockText = textOn(dock);
  assert.match(dockText, /Prod DB/);
  assert.match(dockText, /srv-999/);
  assert.doesNotMatch(dockText, /dev-readonly|local-sandbox/);
  store.sshServersByHost['h-mac'][0].name = '生产库';
  for (const page of [card, dock]) assert.ok(textOn(page).includes('生产库（ops@10.0.0.5）'));
  const execPills = all(dock, 'Text').filter((s) =>
    s.borderRadius?.[0] === 999 && s.fontColor?.[0] === palette.att && s.backgroundColor?.[0] === palette.attTint);
  assert.ok(execPills.length >= 2, 'SSH exec grants must use warning tone (att / attTint)');
});


test('visibleInlineText replaces newlines with ↵ while marking hidden/bidi chars and preserving multi-line visibleText', () => {
  assert.equal(kit.visibleInlineText('prod\n读取'), 'prod↵读取');
  assert.equal(kit.visibleInlineText('prod\r\n读取'), 'prod↵读取');
  assert.equal(kit.visibleInlineText('prod\r读取'), 'prod↵读取');
  assert.equal(kit.visibleInlineText('a\u202Eb\nc\u200Bd'), 'a[U+202E]b↵c[U+200B]d');
  // Multi-line visibleText still preserves real newlines for body blocks
  assert.equal(kit.visibleText('line 1\nline 2'), 'line 1\nline 2');

  const gNewlinePath = {
    kind: 'project',
    hostId: 'h-evil\n读取',
    hostName: 'Mac\n只读',
    path: '/srv/app\n只读',
    name: 'innocent\n读取',
    level: 'full',
  };
  const gNewlineSsh = {
    kind: 'ssh',
    serverId: 'srv-1',
    name: 'fake\n读取',
    level: 'exec',
  };
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    hostById: (id) => id === 'h-mac' ? { id, name: 'Mac\n读取' } : undefined,
    sshServersByHost: {
      'h-mac': [{ id: 'srv-1', alias: 'Prod\r\n读取\u202E', host: '10.0.0.1', port: 22, username: 'ops', groups: [], tier: 'production', note: '' }],
    },
    ...botActions,
    botById: () => undefined,
    botAvatarUrl: () => '',
    agentNameForHost: (_h, id) => id,
  };

  const projLabel = kit.botGrantDisplayLabel(gNewlinePath, store, 'h-mac', 'zh-CN');
  assert.equal(projLabel, 'h-evil↵读取 · /srv/app↵只读');
  assert.ok(!projLabel.includes('\n') && !projLabel.includes('\r'), 'grant label must never contain real newlines');

  const homeCompLabel = kit.botGrantDisplayLabel({ kind: 'computer', hostId: null, level: 'full' }, store, 'h-mac', 'zh-CN', '整台电脑');
  assert.equal(homeCompLabel, 'Mac↵读取 · 整台电脑');

  const sshLabel = kit.botGrantDisplayLabel(gNewlineSsh, store, 'h-mac', 'zh-CN');
  assert.equal(sshLabel, 'Prod↵读取[U+202E]');
  assert.ok(!sshLabel.includes('\n') && !sshLabel.includes('\r'));

  // On BotChangeCard and RequestDock, newline-injected hostId/path cannot forge a fake "读取" line and true level stays "完全访问"
  const entry = parseBotChangeEntry({
    id: 'bc-newline',
    action: 'create',
    expiresAt: 0,
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields([gNewlinePath, gNewlineSsh]) },
  });
  assert.ok(entry);
  for (const view of [
    open(BotChangeCard, { store, fullSessionId: 'h-mac/s1', hostId: 'h-mac', entry, online: true, palette, lang: 'zh-CN' }),
    open(RequestDock, {
      store, sessionId: 'h-mac/s1', hostId: 'h-mac', hostName: 'Mac',
      requests: [{ id: 'bc-newline', entryId: 'bc-newline', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'bc-newline', kind: 'bot_change', createdAt: 1, botChange: entry } }],
      online: true, palette, lang: 'zh-CN', inSheet: true,
    }),
  ]) {
    const rendered = textOn(view);
    assert.match(rendered, /h-evil↵读取 · \/srv\/app↵只读/);
    assert.match(rendered, /Prod↵读取\[U\+202E\]/);
    assert.match(rendered, /完全访问/);
    assert.match(rendered, /执行命令/);
    assert.ok(!rendered.includes('h-evil\n读取'), 'must not render raw newline in grant row');
    assert.ok(!rendered.includes('/srv/app\n只读'), 'must not render raw newline in grant path');
  }
});


test('unknown or missing grant levels and extra grant fields block allowing on BotChangeCard, BotTargetAccessCard, BotSshAccessCard, and RequestDock', () => {
  const store = makeBotChangeStore([]);
  // 1. BotChange: missing level, unknown level, non-string level, unknown extra field on grant
  const badGrants = [
    [{ kind: 'computer', hostId: null }], // missing level
    [{ kind: 'computer', hostId: null, level: 'admin' }], // unknown place level
    [{ kind: 'computer', hostId: null, level: 99 }], // non-string level
    [{ kind: 'ssh', serverId: 's1' }], // missing ssh level
    [{ kind: 'ssh', serverId: 's1', level: 'root' }], // unknown ssh level
    [{ kind: 'project', hostId: null, path: '/srv/app', level: 'read', sudo: true }], // unknown extra key
    [{ kind: 'project', hostId: null, path: '', level: 'read' }], // empty path
    [{ kind: 'ssh', serverId: '', level: 'read' }], // empty serverId
  ];
  for (let i = 0; i < badGrants.length; i++) {
    const entry = parseBotChangeEntry({
      id: `bc-bad-${i}`,
      action: 'create',
      expiresAt: 0,
      bot: { ...LEGACY_TEST_BASE, grants: badGrants[i] },
    });
    assert.ok(entry, `entry ${i} decoded`);
    assert.equal(entry.hasUnlistedChanges, true, `bad grant case ${i} must set hasUnlistedChanges=true`);

    const card = open(BotChangeCard, {
      store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN',
    });
    assert.match(textOn(card), /这台手机看不懂的内容/);
    assert.ok(!controls(card).some((c) => c.label === '创建'), `case ${i} must hide Confirm on BotChangeCard`);

    const dock = open(RequestDock, {
      store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
      requests: [{ id: entry.id, entryId: entry.id, kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: entry.id, kind: 'bot_change', createdAt: 1, botChange: entry } }],
      online: true, palette, lang: 'zh-CN', inSheet: true,
    });
    assert.match(textOn(dock), /这台手机看不懂的内容/);
    assert.ok(!controls(dock).some((c) => c.label === 'check 创建' || c.label === '创建'), `case ${i} must hide Confirm on RequestDock: ${controls(dock).map((c) => c.label)}`);
    assert.ok(controls(dock).some((c) => c.label.includes('拒绝')), `case ${i} must keep Deny on RequestDock`);
  }

  // 2. Direct analyzeBotChange guard when a grant reaches CardCopy with an invalid/missing runtime level
  const runtimeBadEntry = {
    id: 'bc-runtime-bad',
    action: 'create',
    expiresAt: 0,
    bot: {
      ...LEGACY_TEST_BASE,
      grants: [{ kind: 'computer', hostId: null, level: 'super_admin' }],
    },
  };
  const sum = kit.analyzeBotChange(runtimeBadEntry, 'zh-CN', (id) => id, () => 'Mac');
  assert.equal(sum.unlistedDiff, true, 'analyzeBotChange must flag unknown runtime grant level as unlistedDiff');
  assert.equal(sum.grantLines[0].afterLevel, '未知权限', 'unknown level must never display as 只读');

  // 3. BotTargetAccess with unknown level blocks allow on card and dock while keeping Deny
  const badTarget = parseBotTargetAccessEntry({
    id: 'ta-bad-lv', botId: 'b1', botName: 'OpsBot', botHandle: 'ops',
    hostId: null, hostName: 'Mac', platform: 'darwin', online: true,
    alreadyAuthorizedHost: false, availableProjects: [], existingProjects: [],
    reason: 'Need root', level: 'super_admin', expiresAt: 0,
  });
  assert.ok(badTarget);
  assert.equal(badTarget.unknownLevel, true);
  const taCard = open(BotTargetAccessCard, {
    store, fullSessionId: 'h1/s1', entry: badTarget, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(taCard), /这台手机看不懂的内容/);
  assert.ok(!controls(taCard).some((c) => c.label.includes('允许') || c.label.includes('添加')), 'unknown target level must hide Allow on BotTargetAccessCard');
  assert.ok(controls(taCard).some((c) => c.label.includes('拒绝')), 'Deny stays available on BotTargetAccessCard');

  const taDock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [{ id: 'ta-bad-lv', entryId: 'ta-bad-lv', kind: 'bot_target_access', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: 'ta-bad-lv', kind: 'bot_target_access', createdAt: 1, botTargetAccess: badTarget } }],
    online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  assert.match(textOn(taDock), /这台手机看不懂的内容/);
  assert.ok(!controls(taDock).some((c) => c.label.includes('允许') || c.label.includes('仅此次') || c.label.includes('始终')), 'unknown target level must hide Allow on RequestDock');
  assert.ok(controls(taDock).some((c) => c.label.includes('拒绝')), 'Deny stays available on RequestDock for unknown target level');

  // 4. BotSshAccess with missing or unknown level blocks allow on card and dock while keeping Deny
  for (const rawLevel of [undefined, 'root', 123]) {
    const badSsh = parseBotSshAccessEntry({
      id: `ssh-bad-${String(rawLevel)}`, botId: 'b1', botName: 'OpsBot',
      serverId: 's1', alias: 'prod', endpoint: 'root@prod', production: true,
      current: 'none', level: rawLevel, reason: 'Run shell', expiresAt: 0,
    });
    assert.ok(badSsh);
    assert.equal(badSsh.unknownLevel, true);
    const sshCard = open(BotSshAccessCard, {
      store, fullSessionId: 'h1/s1', entry: badSsh, online: true, palette, lang: 'zh-CN',
    });
    assert.match(textOn(sshCard), /这台手机看不懂的内容/);
    assert.ok(!controls(sshCard).some((c) => c.label.includes('仅此次') || c.label.includes('加入')), 'missing/unknown ssh level must hide Allow on BotSshAccessCard');
    assert.ok(controls(sshCard).some((c) => c.label.includes('拒绝')), 'Deny stays available on BotSshAccessCard');

    const sshDock = open(RequestDock, {
      store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
      requests: [{ id: badSsh.id, entryId: badSsh.id, kind: 'bot_ssh_access', calm: false, answeredInline: false, closesOnExpire: true, entry: { id: badSsh.id, kind: 'bot_ssh_access', createdAt: 1, botSshAccess: badSsh } }],
      online: true, palette, lang: 'zh-CN', inSheet: true,
    });
    assert.match(textOn(sshDock), /这台手机看不懂的内容/);
    assert.ok(!controls(sshDock).some((c) => c.label.includes('仅此次') || c.label.includes('允许') || c.label.includes('始终')), 'missing/unknown ssh level must hide Allow on RequestDock');
    assert.ok(controls(sshDock).some((c) => c.label.includes('拒绝')), 'Deny stays available on RequestDock for missing/unknown ssh level');
  }
});


test('NewBotPage and BotSettingsPage grant rows wrap without maxLines or ellipsis truncation', () => {
  for (const rel of ['pages/NewBotPage.ets', 'pages/BotSettingsPage.ets']) {
    const src = readFileSync(new URL(`../../../entry/src/main/ets/${rel}`, import.meta.url), 'utf8');
    const matches = [...src.matchAll(/Text\(this\.grantLabel\([^)]+\)\)[^;]+;/g)];
    assert.ok(matches.length >= 1, `${rel} should render Text(this.grantLabel(...))`);
    for (const m of matches) {
      assert.doesNotMatch(m[0], /\.maxLines\(/, `${rel} grantLabel row must not cap maxLines: ${m[0]}`);
      assert.doesNotMatch(m[0], /TextOverflow\.Ellipsis/, `${rel} grantLabel row must not truncate with Ellipsis: ${m[0]}`);
      assert.match(m[0], /WordBreak\.BREAK_ALL/, `${rel} grantLabel row must wrap long paths with BREAK_ALL`);
    }
  }
});

for (const [name, menu, binding] of [
  ['BotChannelEntryPage', 'ProjectPickerMenu', 'binding'],
  ['BotWebhookDetailPage', 'ProjectMenu', 'webhook'],
]) {
  test(name + ' project menu selects by computer and path and saves the chosen computer', () => {
    const Page = load('pages/' + name + '.ets', parts)[name];
    const page = new Page.struct();
    const saved = [];
    const project = { name: 'app', path: '/work/app' };
    page.hostId = 'home';
    page.strings = { language: 'en' };
    page.store = {
      ...botActions,
      isHostConnected: () => true,
      botTargetsByHost: { home: [
        { hostId: 'home', name: 'Home', isSelf: true, projects: [project] },
        { hostId: 'peer', name: 'Peer', isSelf: false, projects: [project] },
      ] },
      updateBotWebhook: async (_host, _bot, _hook, patch) => saved.push(patch.project),
    };
    page.patchBinding = async (patch) => saved.push(patch.project);
    page[binding] = () => ({ project: { ...project, hostId: 'peer' } });
    page.build = page[menu];
    const options = controls(page).filter((c) => c.label.includes('app ('));
    assert.deepEqual(options.map((c) => c.label), ['app (Home)', 'app (Peer)']);
    const projects = all(page, 'MenuItem').map((item) => item.accessibilityText[0]).filter((s) => s.includes('app ('));
    assert.deepEqual(projects, ['app (Home)', 'app (Peer), selected']);
    for (const option of options) option.press();
    assert.deepEqual(saved.map((p) => [p.hostId, p.path]), [[null, project.path], ['peer', project.path]]);
  });
}

test('single-line approval titles mark hidden characters in MCP, routine and marketplace names', () => {
  const { openRequestHeadline } = load('components/RequestCopy.ets', parts);
  const { PublishCard } = load('components/PublishReportCards.ets', parts);
  const dock = new RequestDock.struct();
  dock.lang = 'en';
  dock.hostName = 'Host';
  const name = 'A\u202E\nB\u200B';
  const expected = 'A[U+202E]↵B[U+200B]';
  const cases = [
    { kind: 'mcp_change', entry: { mcpChange: { action: 'add', server: { title: name } } } },
    { kind: 'mcp_change', entry: { mcpChange: { action: 'switch', items: [{ title: name, enabled: true }] } } },
    { kind: 'routine_change', entry: { routineChange: { action: 'create', routine: { name } } } },
    ...['publish', 'unlist', 'delete'].map((action) => ({ kind: 'publish', entry: { marketPublish: { action, item: { name } } } })),
  ];
  for (const req of cases) {
    const titles = [openRequestHeadline(req, '', 'Host', 'en'), dock.headlineFor(req)];
    if (req.kind === 'mcp_change') {
      const card = Object.assign(new parts.McpChangeCard.struct(), { entry: req.entry.mcpChange, lang: 'en' });
      titles.push(card.titleText());
    }
    if (req.kind === 'publish') {
      const card = Object.assign(new PublishCard.struct(), { entry: req.entry.marketPublish, lang: 'en' });
      titles.push(card.headingText());
    }
    for (const title of titles) assert.ok(title.includes(expected), JSON.stringify(title));
  }
});

test('Bot and SSH approval headlines mark line breaks and hidden names in both languages', () => {
  const { openRequestHeadline } = load('components/RequestCopy.ets', parts);
  const dock = new RequestDock.struct();
  const botName = 'Bot\u202E\nA';
  const alias = 'DB\u200B\r\nB';
  const bot = 'Bot[U+202E]↵A';
  const server = 'DB[U+200B]↵B';
  const target = { botName, requestedProjectName: alias, requestedProjectPath: '/project' };
  const cases = [
    ['bot_change', { botChange: { action: 'update', bot: { name: botName } } }, [bot]],
    ['bot_target_access', { botTargetAccess: target }, [bot, server]],
    ['bot_target_access', { botTargetAccess: { ...target, registerProjectOnly: true } }, [bot, server]],
    ['bot_target_access', { botTargetAccess: { handoff: { name: botName, handle: 'worker' } } }, [bot]],
    ['bot_ssh_access', { botSshAccess: { botName, alias } }, [bot, server]],
    ['ssh_rollout', { sshExec: { canaryResult: { status: 'ok', alias } } }, [server]],
  ];
  for (const lang of ['en', 'zh-CN']) {
    dock.lang = lang;
    for (const [kind, entry, expected] of cases) {
      const req = { kind, entry };
      for (const title of [openRequestHeadline(req, '', 'Host', lang), dock.headlineFor(req)]) {
        for (const label of expected) assert.ok(title.includes(label), JSON.stringify(title));
      }
    }
  }
});

test('the Bot change card also marks the proposed name in its header', () => {
  const entry = parseBotChangeEntry({
    id: 'create', action: 'create', expiresAt: 0,
    bot: { ...LEGACY_TEST_BASE, ...wireLegacyCardFields([]), name: 'Bot\u202E\nA' },
  });
  const card = open(BotChangeCard, {
    store: makeBotChangeStore([]), fullSessionId: 'h1/s', hostId: 'h1', entry, online: true, palette, lang: 'en',
  });
  assert.ok(textOn(card).includes('Bot[U+202E]↵A · @release'));
});

test('the SSH rollout card marks its server alias just like the dock', () => {
  const { SshExecCard } = load('components/SshSessionCards.ets', parts);
  const card = new SshExecCard.struct();
  card.entry = { canaryResult: { alias: 'DB\u200B\nB' } };
  assert.equal(card.canaryAliasDisplay(), 'DB[U+200B]↵B');
});

test('extra grant fields stay visible as unlisted changes on both approval surfaces', () => {
  const store = makeBotChangeStore([]);
  const grant = { kind: 'computer', hostId: null, level: 'read' };
  const before = { ...LEGACY_TEST_BASE, grants: [grant] };
  for (const extra of [true, null]) {
    const bot = { ...before, name: 'Edited', grants: [{ ...grant, extra }] };
    const raw = { id: 'bc-fields', action: 'update', expiresAt: 0, bot, before };
    const entry = parseBotChangeEntry(raw);
    assert.equal(entry.hasUnlistedChanges, true);
    assert.equal(kit.analyzeBotChange(raw, 'zh-CN', id => id, () => 'Mac').unlistedDiff, true);
    for (const view of [
      open(BotChangeCard, { store, fullSessionId: 'h1/s1', hostId: 'h1', entry, online: true, palette, lang: 'zh-CN' }),
      open(RequestDock, {
        store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
        requests: [{ id: entry.id, entryId: entry.id, kind: 'bot_change', calm: false, answeredInline: false,
          closesOnExpire: true, entry: { id: entry.id, kind: 'bot_change', createdAt: 1, botChange: entry } }],
        online: true, palette, lang: 'zh-CN', inSheet: true,
      }),
    ]) {
      assert.match(textOn(view), /还有这台手机看不懂的内容，请到电脑上看/);
      assert.ok(controls(view).some(c => c.label.includes('拒绝')));
      assert.ok(!controls(view).some(c => /允许|应用|确认修改/.test(c.label)));
    }
  }
});

test('project removal lists the computer and each project, with only Deny on the phone', async () => {
  const entry = parseBotTargetAccessEntry({
    id: 'remove', hostId: null, hostName: 'Desk\nMac', botName: 'Helper', requestedFolder: true,
    requestedProjectPath: '/work/a', requestedProjectName: 'A', unregisterProjectOnly: true,
    availableProjects: [{ path: '/work/a', name: 'A' }, { path: '/work/b', name: 'B\u202e' }],
  });
  assert.equal(entry.unregisterProjectOnly, true);
  const answers = [];
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerBotTargetAccess(...args) { answers.push(args); },
  };
  const raw = { id: 'remove', kind: 'bot_target_access', createdAt: 1, botTargetAccess: entry };
  const request = { id: 'remove', entryId: 'remove', kind: raw.kind, calm: false, answeredInline: false,
    closesOnExpire: true, entry: raw };
  const card = open(BotTargetAccessCard, {
    store, fullSessionId: 'h1/s1', entry, online: true, palette, lang: 'zh-CN',
  });
  const dock = open(RequestDock, {
    store, sessionId: 'h1/s1', hostId: 'h1', hostName: 'Mac',
    requests: [request], online: true, palette, lang: 'zh-CN', inSheet: true,
  });
  for (const page of [card, dock]) {
    const text = textOn(page);
    assert.match(text, /从侧栏移除项目/);
    assert.match(text, /Desk↵Mac/);
    assert.equal(text.split('/work/a').length, 2);
    assert.match(text, /\/work\/b/);
    assert.match(text, /文件.*会话.*电脑/);
    assert.doesNotMatch(text, /允许|授权|访问|\u202e|2 个项目/);
    await press(page, '拒绝');
    page.lang = 'en';
    assert.match(textOn(page), /Remove projects from the sidebar/);
    assert.match(textOn(page), /Review on the computer/);
    page.aboutToDisappear?.();
  }
  assert.deepEqual(answers.map(args => args.slice(0, 3)), [
    ['h1/s1', 'remove', 'decline'], ['h1/s1', 'remove', 'decline'],
  ]);
  const { openRequestHeadline } = load('components/RequestCopy.ets', parts);
  assert.match(openRequestHeadline(request, '', '', 'en'), /Remove projects from the sidebar/);
  const { extractPendingAsk } = await import('../../../entry/src/main/ets/state/BotHelpers.ts');
  assert.match(extractPendingAsk('h1', 's1', { entries: [raw] }).headline, /Remove projects from the sidebar/);
  const bot = parseBotView({ id: 'b', name: 'Helper', grantAsks: [
    { sessionId: 's', entryId: 'a', unregisterProjectOnly: true },
    { sessionId: 's', entryId: 'b' },
  ] }, 'h1');
  assert.equal(bot.grantAsks[0].unregisterProjectOnly, true);
  assert.ok(!bot.grantAsks[1].unregisterProjectOnly);
  for (const [decision, expected] of [['allow_permanent', /Removed from the sidebar/], ['decline', /Project removal declined/]]) {
    card.entry = parseBotTargetAccessEntry({ id: 'remove', unregisterProjectOnly: true, outcome: { decision } });
    assert.match(textOn(card), expected);
  }
});

test('BotTargetAccessCard renders only Allowed for legacy unchecked project receipts and keeps checked levels', () => {
  const store = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async answerBotTargetAccess() {},
  };
  const legacy = parseBotTargetAccessEntry({
    id: 'ta-legacy', hostId: null, hostName: 'Mac', botName: 'Dev',
    requestedProjectPath: '/project', requestedProjectName: 'project',
    registerProjectOnly: true, existingFolderGrantLevel: 'write', level: 'read',
    outcome: { decision: 'allow_permanent', projectMode: 'selected_projects', projectPaths: ['/project'], level: 'read' },
  });
  const card = open(BotTargetAccessCard, {
    store, fullSessionId: 'h1/s1', entry: legacy, online: true, palette, lang: 'zh-CN',
  });
  assert.match(textOn(card), /已允许：project/);
  assert.doesNotMatch(textOn(card), /只读|读写|修改|命令|完全/);
  card.lang = 'en';
  assert.match(textOn(card), /Allowed: project/);
  assert.doesNotMatch(textOn(card), /Read|Write|Commands|Full/i);

  const checked = parseBotTargetAccessEntry({
    id: 'ta-checked', hostId: null, hostName: 'Mac', botName: 'Dev',
    requestedProjectPath: '/project', requestedProjectName: 'project',
    registerProjectOnly: true, grantsChecked: true, existingFolderGrantLevel: 'write', level: 'read',
    outcome: { decision: 'allow_permanent', projectMode: 'selected_projects', projectPaths: ['/project'], level: 'read' },
  });
  card.entry = checked;
  assert.match(textOn(card), /Read/);
  card.lang = 'zh-CN';
  assert.match(textOn(card), /只读/);
  card.aboutToDisappear?.();
});

for (const dock of [false, true]) {
  for (const register of [true, false]) {
    test(`target grant shows the permanent result before answering (dock=${dock}, register=${register})`, async () => {
      const { show, calls, label } = targetGrantPage(dock, register);
      const page = show(1, {
        grantsChecked: true, level: 'commands', existingFolderGrantLevel: 'write',
        existingComputerGrantLevel: 'full',
      });
      assert.match(textOn(page), /项目.*完全访问.*整机授权/);
      const old = controls(page).find(c => c.label.includes(label));
      show(2, { grantsChecked: true, level: 'commands', existingFolderGrantLevel: 'write' });
      assert.doesNotMatch(textOn(page), /整机授权/);
      old.press();
      await new Promise(setImmediate);
      assert.equal(calls.length, 0);
      page[dock ? 'botGrantLevel' : 'chosenLevel'] = 'read';
      assert.match(textOn(page), /项目.*读写.*路径授权/);
      await press(page, label);
      assert.equal(calls[0].params.grantRevision, 2);
      assert.equal(calls[0].params.level, 'read');
      assert.ok(calls[0].params.shown.includes('grantOutcome'));
      page.aboutToDisappear?.();
    });
  }

  test(`target grant marks only the displayed higher project result (dock=${dock})`, async () => {
    for (const action of ['allow_once', 'allow_permanent', 'decline', 'register', 'equal']) {
      const { show, calls } = targetGrantPage(dock, true);
      const page = show(1, {
        grantsChecked: true, registerProjectOnly: false, existingComputerGrantLevel: action === 'equal' ? 'write' : 'full',
      });
      if (action === 'register' || action === 'equal') await press(page, '添加为项目并允许');
      else if (dock) await page.runAction(page.current(), action);
      else await page.submit(action);
      assert.equal(calls[0].params.shown?.includes('grantOutcome') ?? false, action === 'register');
      page.aboutToDisappear?.();
    }
    const { store, calls } = openApp();
    await store.answerBotTargetAccess('h1/s', 'target', 'allow_permanent', 'selected_projects', ['/repo'], 'read', true);
    assert.equal(calls[0].params.shown, undefined);
  });
}

function targetGrantPage(dock, register) {
  const { store, calls } = openApp();
  const base = { store, online: true, palette, lang: 'zh-CN' };
  let page;
  function show(grantRevision, extra = {}) {
    const entry = parseBotTargetAccessEntry({
      id: 'target', hostId: null, requestedProjectPath: '/repo', level: 'write',
      requestedFolder: register, registerProjectOnly: register,
      existingFolderGrantLevel: register ? undefined : 'write', grantRevision, ...extra,
    });
    const row = { id: entry.id, kind: 'bot_target_access', botTargetAccess: entry };
    store.threads['h1/s'] = { sessionId: 'h1/s', entries: [row] };
    const requests = [{ id: row.id, entryId: row.id, kind: row.kind, entry: row }];
    if (!page) {
      page = dock
        ? open(RequestDock, { ...base, requests, sessionId: 'h1/s', hostId: 'h1', hostName: 'Mac', inSheet: true })
        : open(BotTargetAccessCard, { ...base, entry, fullSessionId: 'h1/s' });
    } else if (dock) page.requests = requests;
    else page.entry = entry;
    textOn(page);
    if (dock) page.secondTap.choose(kit.requestAnswerId(page.current()));
    return page;
  }
  return { show, calls, label: register ? '添加为项目并允许' : dock ? '始终允许' : '加入授权' };
}

for (const dock of [false, true]) {
  for (const register of [true, false]) {
    test(`target grant revisions follow the displayed ${register ? 'registration' : 'migration'} in ${dock ? 'dock' : 'thread'}`, async () => {
      const { show, calls, label } = targetGrantPage(dock, register);
      const page = show(undefined);
      await press(page, label);
      assert.equal('grantRevision' in calls[0].params, false);
      show(1);
      await press(page, label);
      assert.equal(calls[1].params.grantRevision, 1);
      page[dock ? 'botGrantLevel' : 'chosenLevel'] = 'read';
      const old = controls(page).find(c => c.label.includes(label));
      show(2);
      assert.equal(page[dock ? 'botGrantLevel' : 'chosenLevel'], 'write');
      old.press();
      await new Promise(setImmediate);
      assert.equal(calls.length, 2);
      await press(page, label);
      assert.equal(calls[2].params.grantRevision, 2);
      assert.equal(calls[2].params.level, 'write');
      page.aboutToDisappear?.();
    });
  }
}

test('target grant accepts only positive integer revisions', () => {
  for (const grantRevision of [null, -1, 0, 1.5, '1', true, 2 ** 53]) {
    assert.equal(parseBotTargetAccessEntry({ id: 't', grantRevision }).grantRevision, undefined);
  }
  assert.equal(parseBotTargetAccessEntry({ id: 't', grantRevision: 1 }).grantRevision, 1);
});

// Use the parents' own answer checks and keep the same dock mounted across the reread.
function pendingTargetDock(store, inbox) {
  let dock;
  let props;
  let answered = 0;
  const copy = load('components/RequestCopy.ets', parts);
  const threadRefStrings = load('theme/ThreadRefStrings.ets', parts);
  const threadRefs = load('state/ThreadRefDirectory.ets', { ...parts, ...threadRefStrings });
  const scope = {
    ...parts, ...copy, ...threadRefStrings, ...threadRefs, needCardIdentity, shouldLeaveOverviewDetail,
    ...load('components/OverviewReviewTypes.ets', { ...parts, ...copy }),
    securityLock: { isLocked: false, lockCount: 0 },
    accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'owner',
    RequestDock: p => { props = p; },
  };
  const queueItems = () => store.globalNeedItems().map(needItem => ({
    key: needItem.id, kind: 'blocking', hostId: needItem.hostId, hostName: needItem.hostName,
    resolutionScope: store.overviewResolutionScope(needItem.hostId), askedAt: needItem.askedAt, needItem,
  }));
  const source = inbox
    ? load('yuyu/parity/YuyuInboxDetailPage.ets', scope).YuyuInboxDetailPage
    : load('components/RequestSheet.ets', scope).RequestSheet;
  const parent = Object.assign(new source.struct(), {
    store, lang: 'zh-CN', palette, queueItems,
    getUIContext: () => ({}),
  });
  function draw() {
    if (inbox) {
      if (!dock) {
        parent.rowId = queueItems()[0].key;
        parent.aboutToAppear();
      } else parent.onQueueChanged();
      const item = parent.view.item;
      parent.drawn.enter(parent.desk.idOf(item));
      parent.BlockingRequestView(item, item.needItem, item.needItem.request);
    } else {
      if (!dock) parent.aboutToAppear();
      else parent.onItemsChanged();
      const need = parent.current();
      if (dock) assert.ok(parent.secondTap.isCooling(parent.answerIdOf(need), Date.now()));
      parent.drawn.enter(parent.answerIdOf(need));
      parent.ResolvedRequestBody(need, need.request);
    }
    props.onAnswered = () => { answered++; };
    if (!dock) dock = open(RequestDock, props);
    else Object.assign(dock, props);
    textOn(dock);
    return dock;
  }
  return { draw, answered: () => answered, close: () => parent.aboutToDisappear() };
}

for (const inbox of [true, false]) {
  for (const register of [true, false]) {
    const action = register ? 'registration' : 'migration';
    test(`target conflict refreshes the ${action} in ${inbox ? 'inbox' : 'sheet'}`, async t => {
      const { store } = openApp(new Map(), { buildGlobalNeedItems, isSessionPending, pendingAskReadKey });
      store.savedHosts.set('h1', store.hosts[0]);
      store.swarmCoordinatorIdFor = () => null;
      store.workflowOwner = () => 'owner';
      const at = Date.UTC(2026, 0, 1);
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at });
      const session = {
        id: 'h1/s', hostId: 'h1', phase: 'needs_you', attention: 'permission', origin: 'bot_main',
        pendingRequestCount: 1, updatedAt: at, title: 'Bot', hostName: 'Mac',
        projectName: '', projectPath: '', agentId: 'codex', agentName: 'Codex',
        bot: { botId: 'b', botName: 'Bot', role: 'main', homeHostId: 'h1' },
      };
      store.botSessions = [session];
      const first = register ? undefined : 1;
      const next = register ? 1 : 2;
      const answers = [];
      let reads = 0;
      let revision = first;
      const client = new HostSessions('h1', 'Mac', async raw => {
        const { id, method, params } = JSON.parse(raw);
        assert.equal(params.sessionId, 's');
        if (method === 'sessions.requests') {
          reads++;
          const entry = {
            id: 'target', kind: 'bot_target_access', hostId: null, requestedProjectPath: '/repo', requestedFolder: register,
            level: 'commands', grantsChecked: true, existingFolderGrantLevel: 'write',
            existingComputerGrantLevel: revision === first ? 'full' : undefined, grantRevision: revision,
          };
          client.receive({ type: 'response', id, result: { entries: [entry], askedAt: { target: at }, suggestions: [] } });
          return;
        }
        assert.equal(method, 'sessions.answerBotTargetAccess');
        answers.push(params);
        if (answers.length === 1) {
          revision = next;
          client.receive({ type: 'error', id, error: { code: 'conflict', message: 'Access changed' } });
        } else client.receive({ type: 'response', id, result: {} });
      }, () => {});
      store.clients.set('h1', client);
      if (inbox) store.refreshPendingAsks();
      else store.openRequestSheet();
      await store.waitForPendingAsks(session.id);
      assert.equal(reads, 1);
      const original = store.pendingAsksBySession[session.id];
      const view = pendingTargetDock(store, inbox);
      const dock = view.draw();
      t.mock.timers.tick(2000);
      dock.botGrantLevel = 'read';
      assert.match(textOn(dock), /项目.*完全访问.*整机授权/);
      const label = register ? '添加为项目并允许' : '始终允许';
      const old = controls(dock).find(c => c.label.includes(label));
      // A separate device can cause the revision change before this device answers.
      if (!register) revision = next;
      store.receiveUpdate('h1', { botChanged: parseBotView({ id: 'b', name: 'Bot' }, 'h1') });
      assert.equal(reads, 1);
      await press(dock, label);
      assert.equal(answers.length, 1);
      assert.equal(answers[0].grantRevision, first);
      assert.equal(answers[0].level, 'read');
      assert.equal(answers[0].registerProject === true, register);
      assert.ok(answers[0].shown.includes('grantOutcome'));
      assert.ok(dock.dockError);
      await store.waitForPendingAsks(session.id);
      assert.equal(reads, 2);
      assert.equal(view.answered(), 0);
      if (!inbox) assert.equal(store.requestSheetOpen, true);
      const fresh = store.pendingAsksBySession[session.id];
      assert.notEqual(fresh.readKey, original.readKey);
      assert.equal(fresh.answeredHere, false);
      assert.equal(store.clients.get('h1'), client);
      assert.equal(store.botSessions[0].updatedAt, at);
      assert.equal(store.botSessions[0].pendingRequestCount, 1);
      assert.equal(fresh.requests[0].entry.botTargetAccess.grantRevision, next);
      assert.equal(view.draw(), dock);
      t.mock.timers.tick(2000);
      assert.equal(dock.botGrantLevel, 'commands');
      assert.doesNotMatch(textOn(dock), /整机授权/);
      // Even at the same level, only the button drawn for the new card can answer.
      dock.botGrantLevel = 'read';
      assert.match(textOn(dock), /项目.*读写.*路径授权/);
      old.press();
      await new Promise(setImmediate);
      assert.equal(answers.length, 1);
      await press(dock, label);
      assert.equal(answers.length, 2);
      assert.equal(answers[1].grantRevision, next);
      assert.equal(answers[1].level, 'read');
      assert.ok(answers[1].shown.includes('grantOutcome'));
      assert.equal(view.answered(), 1);
      assert.equal(reads, 2);
      dock.aboutToDisappear?.();
      view.close();
    });
  }
}
