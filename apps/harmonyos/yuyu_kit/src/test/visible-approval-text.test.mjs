import * as botFeedback from '../../../entry/src/main/ets/state/BotActionFeedback.ts';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import * as requestFeedback from '../../../entry/src/main/ets/state/RequestAnswerFeedback.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import * as swarmProtocol from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import { formatFileCount, yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText, personalAgentCopy } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { pendingErrorMessage } from '../../../entry/src/main/ets/yuyu/YuyuPendingText.ts';
import { load, open, textOn } from './ets-page.mjs';

const SPOOF = 'safe\u202Efdp.exe\u200B';
const EXPECTED_MARKS = /\[U\+202E\][\s\S]*\[U\+200B\]/;

const palette = {
  card: '#ffffff', subtle: '#f5f5f5', codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777',
  faint: '#999999', line: '#cccccc', lineSubtle: '#dddddd', lineStrong: '#aaaaaa',
  primaryBg: '#111111', primaryInk: '#ffffff', onFill: '#ffffff', inkFill: '#111111', raised: '#ffffff',
  danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee', dangerBorder: '#ffaaaa',
  warning: '#b45309', warningTint: '#fef3c7', ok: '#15803d', successTint: '#ecfdf5',
  control: '#2563eb', controlTint: '#eff6ff', att: '#b45309', attDot: '#d97706', attRing: '#f59e0b',
  switchOn: '#2563eb', threadMuted: '#555555', threadFaint: '#888888',
};

const parts = {
  ...kit, ownAnswers, ...requestFeedback,
  ...serverCopy, ...botFeedback,
  ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle: () => {},
  ...swarmProtocol,
  yuyuUiCopy,
  formatFileCount,
  botAsksText,
  pendingErrorMessage,
  LengthMetricsUnit: { PX: 0 },
  RenderingContextSettings: class {},
  CanvasRenderingContext2D: class {
    resetTransform() {} clearRect() {} beginPath() {} moveTo() {} lineTo() {} stroke() {} setLineDash() {} bezierCurveTo() {}
  },
  MONO_FONT_FAMILY: 'monospace',
  scaledFont: (size) => size,
  withAlpha: (color) => color,
  resolveProtectedPalette: () => palette,
  stringsFor: (lang) => ({ language: lang }),
  PendingActionTracker: class {
    isGroupPending() { return false; }
    isShowingSpinner() { return false; }
    dispose() {}
    async run(_k, fn) { await fn(); }
  },
  showAppToast: () => {},
  copyPlainText: () => {},
  personalAgentCopy,
  TurnDots: () => {},
  SwarmMemberMark: () => {},
  BotAvatarView: () => {},
  JobAvatar: () => {},
  QuestionCard: () => {},
  PlanApprovalCard: () => {},
  ElicitationCard: () => {},
  agentMarkMedia: () => undefined,
  setTimeout: () => 1,
  clearTimeout: () => {},
};
for (const path of [
  'theme/OverviewStrings.ets',
  'theme/RequestStrings.ets',
  'theme/SessionStrings.ets',
  'theme/BotStrings.ets',
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/McpStrings.ets',
  'theme/SshSessionStrings.ets',
  'theme/WorkbenchSwarmStrings.ets',
  'components/RequestCardParts.ets',
  'components/PermissionTargetBox.ets',
  'components/AskedAccessRows.ets',
  'components/McpChangeCards.ets',
  'components/SshSessionCards.ets',
  'components/BotV2Parts.ets',
  'components/BotThreadCardsV2.ets',
  'components/SystemRequestCards.ets',
  'components/SwarmLanesView.ets',
]) {
  Object.assign(parts, load(path, parts));
}

const {
  AskedAccessRows,
  BotChannelReplyCard,
  BotTargetAccessCard,
  BotSshAccessCard,
  McpChangeDock,
  McpChangeCard,
  SettingsChangeCard,
  MemoryProposalCard,
  SshAccessCard,
  SshExecCard,
  SwarmLanesView,
} = parts;

const store = {
  textSizeIndex: 2,
  reduceMotion: true,
  isHostConnected: () => true,
  sshLeasesByHost: {},
  ensureSshLeasesLoaded: () => {},
};

test('9: AskedAccessRows reveals U+202E and U+200B hidden characters', () => {
  const perm = {
    requestId: 'r1', sessionId: 's1', actionKind: 'execute', toolKind: 'execute',
    title: 'Run', command: 'ls', summary: '',
    texts: [{ text: `Read /tmp/${SPOOF}`, access: [] }],
    options: [],
  };
  const view = open(AskedAccessRows, { permission: perm, palette, lang: 'en' });
  const txt = textOn(view);
  assert.match(txt, EXPECTED_MARKS, `AskedAccessRows must reveal hidden chars, got: ${txt}`);
});

test('9: BotTargetAccessCard and BotSshAccessCard reveal U+202E and U+200B in host, path, alias, endpoint, and reason', () => {
  const ta = open(BotTargetAccessCard, {
    store, fullSessionId: 'h/s', online: true, palette, lang: 'en',
    entry: {
      id: 'ta1', botId: 'b1', botName: 'Bot', hostId: null, hostName: `Host-${SPOOF}`,
      requestedProjectName: `Proj-${SPOOF}`, requestedProjectPath: `/repo/${SPOOF}`,
      level: 'read', reason: `Reason-${SPOOF}`, expiresAt: 0,
    },
  });
  const taText = textOn(ta);
  assert.doesNotMatch(taText, /\u202E|\u200B/, `BotTargetAccessCard leaked raw hidden chars: ${JSON.stringify(taText)}`);
  assert.match(taText, EXPECTED_MARKS);

  const ssh = open(BotSshAccessCard, {
    store, fullSessionId: 'h/s', online: true, palette, lang: 'en',
    entry: {
      id: 's1', botId: 'b1', botName: 'Bot', serverId: 'srv', alias: `Alias-${SPOOF}`,
      endpoint: `root@${SPOOF}:22`, production: true, level: 'exec', current: 'none',
      reason: `Reason-${SPOOF}`, expiresAt: 0,
    },
  });
  const sshText = textOn(ssh);
  assert.doesNotMatch(sshText, /\u202E|\u200B/, `BotSshAccessCard leaked raw hidden chars: ${JSON.stringify(sshText)}`);
  assert.match(sshText, EXPECTED_MARKS);
});

test('9: McpChangeDock, McpChangeCard, SettingsChangeCard, and MemoryProposalCard reveal hidden characters', () => {
  const mcpEntry = {
    id: 'm1', action: 'switch', expiresAt: 0,
    items: [{ serverId: 's1', title: `MCP-${SPOOF}`, from: false, to: true, target: { kind: 'project', path: `/dir/${SPOOF}` } }],
  };
  const dockText = textOn(open(McpChangeDock, { entry: mcpEntry, palette, lang: 'en' }));
  assert.doesNotMatch(dockText, /\u202E|\u200B/, `McpChangeDock leaked raw hidden chars: ${JSON.stringify(dockText)}`);
  assert.match(dockText, EXPECTED_MARKS);

  const cardText = textOn(open(McpChangeCard, { entry: mcpEntry, hostName: 'Mac', online: true, palette, lang: 'en' }));
  assert.doesNotMatch(cardText, /\u202E|\u200B/, `McpChangeCard leaked raw hidden chars: ${JSON.stringify(cardText)}`);
  assert.match(cardText, EXPECTED_MARKS);

  const scText = textOn(open(SettingsChangeCard, {
    hostName: `Host-${SPOOF}`, online: true, palette, lang: 'en',
    entry: {
      id: 'sc1', asked: true,
      items: [{ id: 'i1', place: 'Sec', name: `Key-${SPOOF}`, from: { text: 'a' }, to: { text: `Val-${SPOOF}` }, warning: `Warn-${SPOOF}` }],
    },
  }));
  assert.doesNotMatch(scText, /\u202E|\u200B/, `SettingsChangeCard leaked raw hidden chars: ${JSON.stringify(scText)}`);
  assert.match(scText, EXPECTED_MARKS);

  const memText = textOn(open(MemoryProposalCard, {
    online: true, palette, lang: 'en',
    entry: {
      id: 'mem1', layer: 'global', action: 'remember', status: 'proposed', title: `Title-${SPOOF}`,
      draft: { title: `Title-${SPOOF}`, description: `Desc-${SPOOF}`, body: `Body-${SPOOF}` },
    },
  }));
  assert.doesNotMatch(memText, /\u202E|\u200B/, `MemoryProposalCard leaked raw hidden chars: ${JSON.stringify(memText)}`);
  assert.match(memText, EXPECTED_MARKS);
});

test('9: SshAccessCard, SshExecCard, and SwarmLanesView reveal U+202E and U+200B hidden characters', () => {
  const targets = [{ id: 't1', alias: `Srv-${SPOOF}`, endpoint: `u@${SPOOF}:22`, tier: 'production', jumpAlias: `Jump-${SPOOF}` }];
  const saText = textOn(open(SshAccessCard, {
    store, fullSessionId: 'h/s', hostId: 'h', hostName: 'Mac', agentName: 'Codex',
    online: true, palette, lang: 'en',
    entry: {
      id: 'sa1', targets, requestedLevel: 'exec', defaultDurationMinutes: 30,
      groupLabel: `Grp-${SPOOF}`, reason: `Why-${SPOOF}`, expiresAt: 0, outcome: null,
    },
  }));
  assert.doesNotMatch(saText, /\u202E|\u200B/, `SshAccessCard leaked raw hidden chars: ${JSON.stringify(saText)}`);
  assert.match(saText, EXPECTED_MARKS);

  const seText = textOn(open(SshExecCard, {
    store, fullSessionId: 'h/s', hostId: 'h', online: true, palette, lang: 'en',
    entry: {
      id: 'se1', command: 'ls', cwd: `/var/${SPOOF}`, targets, phase: 'pending_exec',
      defaultCanary: false, canaryTargetAlias: '', highRiskMatches: [],
      hasProduction: true, fullAccessOverride: false, expiresAt: 0, outcome: null,
    },
  }));
  assert.doesNotMatch(seText, /\u202E|\u200B/, `SshExecCard leaked raw hidden chars: ${JSON.stringify(seText)}`);
  assert.match(seText, EXPECTED_MARKS);

  const swText = textOn(open(SwarmLanesView, {
    title: `Swarm-${SPOOF}`,
    lanes: {
      agents: [{ id: 'w1', name: `Agent-${SPOOF}`, role: 'worker', colorKey: 'blue' }],
      tasks: [{
        id: 't1', agentId: 'w1', status: 'waiting', title: `Cmd-${SPOOF}`, ask: `echo ${SPOOF}`, start: 100,
        approval: {
          memberName: 'w1', sessionId: 'mac/w1', entryId: 'e1', requestId: 'r1',
          title: `Cmd-${SPOOF}`, requestedAt: 100, approveOptionId: 'allow_once', rejectOptionId: 'reject_once',
        },
      }],
      workingCount: 0, needsYouCount: 1, startedAt: 0, latestActivityAt: 100, now: 200,
    },
    openedTaskId: 't1',
    palette,
    language: 'en',
  }));
  assert.doesNotMatch(swText, /\u202E|\u200B/, `SwarmLanesView leaked raw hidden chars: ${JSON.stringify(swText)}`);
  assert.match(swText, EXPECTED_MARKS);
});

test('Swarm folds and binds a tool approval by its original text even when the displayed name is shorter', () => {
  const [approval] = swarmProtocol.extractSwarmPendingApprovals([{
    memberName: 'worker', sessionId: 'h/s', summary: { pendingRequestCount: 1, updatedAt: 100 },
    requests: [{ entryId: 'e', kind: 'permission', entry: { permission: {
      title: 'mcp__kettu__terminal_run', toolKind: 'other', requestId: 'r1', rawInput: 'x'.repeat(263),
      options: [{ optionId: 'once', kind: 'allow_once' }],
    } } }],
  }], 'Approval', 'en');
  const task = { id: 't1', agentId: 'w1', status: 'waiting', title: approval.title, ask: approval.ask, start: 100, approval };
  const page = open(SwarmLanesView, {
    lanes: {
      agents: [{ id: 'w1', name: 'worker', role: 'worker', colorKey: 'blue' }], tasks: [task],
      workingCount: 0, needsYouCount: 1, startedAt: 0, latestActivityAt: 100, now: 200,
    },
    openedTaskId: 't1', palette, language: 'en',
  });
  const text = textOn(page);
  assert.match(text, /Run in terminal/);
  assert.doesNotMatch(text, /kettu: terminal_run/);
  assert.equal(page.askShownWhole(task), false);
  assert.deepEqual(JSON.parse(page.askKey(task)), [
    't1', ['t1', 'h/s', 'e', 'r1'].join('\u0001'), `kettu: terminal_run\n${'x'.repeat(263)}`,
  ]);
  page.setAskOpen(task, true);
  assert.equal(page.askShownWhole(task), true);
  assert.ok(textOn(page).includes('x'.repeat(263)));
});

test('Item 15: BotChannelReplyCard reveals U+202E and U+200B in destination, ask, body, sendAs, and file names', () => {
  const replyText = textOn(open(BotChannelReplyCard, {
    store,
    hostId: 'h1',
    online: true,
    palette,
    lang: 'en',
    entry: {
      id: 'cr-hidden',
      botId: 'b1',
      replyId: 'rep-hidden',
      channelKey: 'feishu',
      channelTitle: `Feishu-${SPOOF}`,
      chatTitle: `Group-${SPOOF}`,
      sendAs: `BotApp-${SPOOF}`,
      ask: { senderLabel: `User-${SPOOF}`, text: `Question-${SPOOF}` },
      body: `Reply body ${SPOOF}`,
      files: [{ name: `report-${SPOOF}.txt`, size: 128, kind: 'file' }],
      state: 'waiting',
    },
  }));
  assert.doesNotMatch(replyText, /\u202E|\u200B/, `BotChannelReplyCard leaked raw hidden chars: ${JSON.stringify(replyText)}`);
  assert.match(replyText, EXPECTED_MARKS);
  assert.match(replyText, /Reply body safe\[U\+202E\]/);
});

for (const alertKind of ['host_key_mismatch', 'unverified_host']) {
  test('SSH fingerprint alert titles mark hidden characters in ' + alertKind, () => {
    for (const lang of ['en', 'zh-CN']) {
      const entry = { id: 'alert', alertKind, alias: 'DB\u202E\nA', endpoint: 'db.example', serverId: 'srv' };
      const text = textOn(open(parts.SshAlertCard, { entry, palette, lang }));
      const copy = parts.sshSessionStrings(lang);
      const title = alertKind === 'host_key_mismatch' ? copy.alertMismatchTitle : copy.alertUnverifiedTitle;
      assert.ok(text.includes(title.replace('{alias}', 'DB[U+202E]↵A')));
      assert.doesNotMatch(text, /\u202E/);
    }
  });
}
