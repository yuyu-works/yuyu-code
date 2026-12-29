import * as botFeedback from '../../../entry/src/main/ets/state/BotActionFeedback.ts';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { PendingActionTracker } from '../../../entry/src/main/ets/yuyu/YuyuPendingActions.ts';
import * as requestFeedback from '../../../entry/src/main/ets/state/RequestAnswerFeedback.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '../main/ets/index.ts';
import * as serverCopy from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { formatFileCount, yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText, personalAgentCopy } from '../../../entry/src/main/ets/yuyu/YuyuPersonalAgentText.ts';
import { pendingErrorMessage } from '../../../entry/src/main/ets/yuyu/YuyuPendingText.ts';
import { extractPendingAsk, pendingBotAskDisplayHeadline } from '../../../entry/src/main/ets/state/BotHelpers.ts';
import { all, controls, load, open, textOn } from './ets-page.mjs';

const baseParts = {
  ...kit,
  ...serverCopy, ...botFeedback,
  ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle: () => {},
  formatFileCount, yuyuUiCopy,
  botAsksText,
  pendingErrorMessage,
  MONO_FONT_FAMILY: 'monospace',
  scaledFont: (size) => size,
  resolveProtectedPalette: () => ({
    card: '#ffffff', subtle: '#f5f5f5', codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777',
    line: '#cccccc', lineSubtle: '#dddddd', primaryBg: '#111111', primaryInk: '#ffffff',
    danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee',
    warning: '#b45309', warningTint: '#fef3c7', ok: '#15803d',
    control: '#2563eb', controlTint: '#eff6ff', att: '#b45309', attDot: '#d97706', attRing: '#f59e0b',
    planPaper: '#fafafa', tray: '#ffffff',
  }),
  ownAnswers, PendingActionTracker, ...requestFeedback,
  showAppToast: () => {},
  openGuardedExternalLink: () => {},
  formatReportSubmitError: () => 'Report failed',
  extensionChangeHeading: () => 'Extension',
  HostCallError: class extends Error {},
  showsAskedAccess: () => false,
  submitDecisionAnswer: async () => {},
  interruptedWaitingWork: () => undefined,
  pendingBotAskDisplayHeadline,
  personalAgentCopy,
  BotSourceBadge: () => {},
  BotAvatarView: () => {},
  TurnDots: () => {},
  DiffBlock: () => {},
  MarkdownText: () => {},
  ExtensionChangeDock: () => {},
  McpChangeDock: () => {},
  ProjectSettingsDock: () => {},
  RoutineChangeDock: () => {},
  SshAccessDock: () => {},
  SshExecDock: () => {},
  SshRolloutDock: () => {},
  DecisionDock: () => {},
  AskedAccessRows: () => {},
};
for (const path of [
  'theme/OverviewStrings.ets',
  'theme/ProjectStrings.ets',
  'theme/RequestStrings.ets',
  'theme/SessionStrings.ets',
  'theme/BotStrings.ets',
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/RoutineStrings.ets',
  'theme/SshSessionStrings.ets',
  'components/RequestCardParts.ets',
  'components/PermissionTargetBox.ets',
  'components/BotV2Parts.ets',
]) {
  Object.assign(baseParts, load(path, baseParts));
}

const { RequestDock } = load('components/RequestDock.ets', baseParts);
const { BotNeedsApprovalCard, BotWorkApprovalDock } = load('components/BotApprovalViews.ets', baseParts);
const { BotTargetAccessCard, BotSshAccessCard } = load('components/BotThreadCardsV2.ets', baseParts);

const mockStore = () => ({
  textSizeIndex: 2,
  reduceMotion: true,
  isHostConnected: () => true,
  hostById: (id) => ({ id, name: id === 'h2' ? 'Build Box' : 'Mac' }),
  agentNameForHost: (_h, id) => id || 'Codex',
  botPendingAsks: {},
  answered: [],
  async runBotAction(_key, _lead, _lang, action) { await action(); },
  async answerBotTargetAccess(...args) { this.answered.push(['target', ...args]); },
  async answerBotSshAccess(...args) { this.answered.push(['ssh', ...args]); },
  async answerSettingsChange(...args) { this.answered.push(['settings', ...args]); return {}; },
  async answerBotChange(...args) { this.answered.push(['bot_change', ...args]); },
  async answerMemory(...args) { this.answered.push(['memory', ...args]); return {}; },
  async answerPendingBotAsk(ask, approve, overrideOptionId, check) {
    await kit.sendAnswer(ask.requestId, check, async () => {
      this.answered.push(['pending_bot_ask', ask.requestId, approve, overrideOptionId]);
    });
  },
});

async function press(page, label) {
  const ctrl = controls(page).find((c) => c.label.includes(label));
  assert.ok(ctrl, `expected control containing "${label}", found: ${controls(page).map((c) => c.label).join(' | ')}`);
  ctrl.press();
  await new Promise(setImmediate);
}

test('RequestDock shows whole-computer scope, full path, level, and reason for bot_target_access and bot_ssh_access', () => {
  const store = mockStore();

  // 1. Whole-computer full access
  const wholeReq = {
    id: 'e-ta-1',
    entryId: 'e-ta-1',
    kind: 'bot_target_access',
    calm: false,
    answeredInline: false,
    closesOnExpire: true,
    entry: {
      id: 'e-ta-1',
      kind: 'bot_target_access',
      createdAt: 1,
      botTargetAccess: {
        id: 'e-ta-1',
        botId: 'b1',
        botName: 'OpsBot',
        hostId: null,
        hostName: 'Mac Studio',
        level: 'full',
        reason: 'Inspect build artifacts across repos',
        expiresAt: 0,
      },
    },
  };
  const wholeDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac Studio',
    requests: [wholeReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const wholeText = textOn(wholeDock);
  assert.match(wholeText, /Whole computer/);
  assert.match(wholeText, /Full access/);
  assert.match(wholeText, /Inspect build artifacts across repos/);

  // 2. Single-level (read) project access with full path
  const readReq = {
    id: 'e-ta-2',
    entryId: 'e-ta-2',
    kind: 'bot_target_access',
    calm: false,
    answeredInline: false,
    closesOnExpire: true,
    entry: {
      id: 'e-ta-2',
      kind: 'bot_target_access',
      createdAt: 2,
      botTargetAccess: {
        id: 'e-ta-2',
        botId: 'b1',
        botName: 'OpsBot',
        hostId: null,
        hostName: 'Mac Studio',
        requestedProjectName: 'app',
        requestedProjectPath: '/Users/me/private/app',
        level: 'read',
        reason: 'Read config file',
        expiresAt: 0,
      },
    },
  };
  const readDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac Studio',
    requests: [readReq], online: true, palette: {}, lang: 'en', inSheet: false,
  });
  const readText = textOn(readDock);
  assert.match(readText, /\/Users\/me\/private\/app/);
  assert.match(readText, /Read-only/);
  assert.match(readText, /Read config file/);

  // 3. Production SSH exec access
  const sshReq = {
    id: 'e-ssh-1',
    entryId: 'e-ssh-1',
    kind: 'bot_ssh_access',
    calm: false,
    answeredInline: false,
    closesOnExpire: true,
    entry: {
      id: 'e-ssh-1',
      kind: 'bot_ssh_access',
      createdAt: 3,
      botSshAccess: {
        id: 'e-ssh-1',
        botId: 'b1',
        botName: 'OpsBot',
        alias: 'prod-db',
        endpoint: 'root@10.0.0.5:22',
        production: true,
        level: 'exec',
        current: 'none',
        reason: 'Run migration script',
        expiresAt: 0,
      },
    },
  };
  const sshDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac Studio',
    requests: [sshReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const sshText = textOn(sshDock);
  assert.match(sshText, /Production/);
  assert.match(sshText, /Run commands/);
  assert.match(sshText, /root@10\.0\.0\.5:22/);
  assert.match(sshText, /Run migration script/);
});

test('RequestDock inSheet previews settings, bot_change, and memory, and falls back to Open session when body is missing', () => {
  const store = mockStore();

  // Settings with items -> shows item details and warning
  const settingsReq = {
    id: 'e-set-1', entryId: 'e-set-1', kind: 'settings', calm: false, answeredInline: false, closesOnExpire: true,
    entry: {
      id: 'e-set-1', kind: 'settings_change', createdAt: 1,
      settingsChange: {
        id: 'e-set-1', asked: true,
        items: [{
          id: 's1', place: 'Security', name: 'Shell path',
          from: { text: '/bin/zsh' }, to: { text: '/tmp/custom-shell' },
          warning: 'Changes command execution shell',
        }],
      },
    },
  };
  const settingsDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [settingsReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const settingsText = textOn(settingsDock);
  assert.match(settingsText, /Shell path/);
  assert.match(settingsText, /\/tmp\/custom-shell/);
  assert.match(settingsText, /Changes command execution shell/);

  // Bot change -> shows grants with full path and delete session warning
  const botChangeReq = {
    id: 'e-bc-1', entryId: 'e-bc-1', kind: 'bot_change', calm: false, answeredInline: false, closesOnExpire: true,
    entry: {
      id: 'e-bc-1', kind: 'bot_change', createdAt: 1,
      botChange: {
        id: 'e-bc-1', action: 'delete', sessions: 4, expiresAt: 0,
        bot: {
          name: 'Deployer', handle: 'deployer', description: 'Handles releases',
          agentId: 'codex', keepSessions: false,
          limits: { maxConcurrent: 2, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
          grants: [
            { kind: 'project', hostId: null, path: '/Users/me/prod/repo', name: 'repo', level: 'full' },
            { kind: 'computer', hostId: 'h2', hostName: 'Build Box', level: 'commands' },
          ],
        },
      },
    },
  };
  const bcDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [botChangeReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const bcText = textOn(bcDock);
  assert.match(bcText, /\/Users\/me\/prod\/repo/);
  assert.match(bcText, /Whole computer/);
  assert.match(bcText, /Deletes 4 historical sessions/);

  // Memory with draft -> shows description & body
  const memReq = {
    id: 'e-mem-1', entryId: 'e-mem-1', kind: 'memory', calm: false, answeredInline: false, closesOnExpire: false,
    entry: {
      id: 'e-mem-1', kind: 'memory', createdAt: 1,
      memoryWrite: {
        id: 'e-mem-1', layer: 'global', action: 'remember', status: 'proposed', title: 'Deploy rule',
        draft: { title: 'Deploy rule', description: 'Always run tests', body: 'Never push on Friday without QA sign-off.' },
      },
    },
  };
  const memDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [memReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const memText = textOn(memDock);
  assert.match(memText, /Always run tests/);
  assert.match(memText, /Never push on Friday/);

  // Memory WITHOUT body in sheet -> degrades allow button to Open session
  const emptyMemReq = {
    id: 'e-mem-2', entryId: 'e-mem-2', kind: 'memory', calm: false, answeredInline: false, closesOnExpire: false,
    entry: {
      id: 'e-mem-2', kind: 'memory', createdAt: 1,
      memoryWrite: { id: 'e-mem-2', layer: 'global', action: 'remember', status: 'proposed', title: 'Mystery rule' },
    },
  };
  const emptyMemDock = open(RequestDock, {
    store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [emptyMemReq], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  const emptyLabels = controls(emptyMemDock).map((c) => c.label);
  assert.ok(!emptyLabels.some((l) => l === 'check Remember'), `must not allow remembering without preview body: ${emptyLabels}`);
  assert.ok(emptyLabels.some((l) => l.includes('Open')), `must fall back to Open session: ${emptyLabels}`);
  assert.ok(emptyLabels.some((l) => l.includes('Don')), 'refusal stays available');
});

test('BotNeedsApprovalCard and BotWorkApprovalDock forbid direct approve for bot_target_access/bot_change and enforce SecondTap + AnswerCheck', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 20_000 });
  const item = {
    id: 'mac/s-bot', botId: 'b1', botName: 'OpsBot', homeHostId: 'mac', targetHostId: 'mac',
    fullSessionId: 'mac/s-bot', title: 'Setup access', projectName: 'repo', hostName: 'Mac',
    sourceKind: 'main', updatedAt: 1,
  };
  for (const kind of ['bot_target_access', 'bot_change']) {
    const store = mockStore();
    store.botPendingAsks = {
      'mac/s-bot': {
        kind, hostId: 'mac', sessionId: 's-bot', fullSessionId: 'mac/s-bot',
        headline: kind === 'bot_target_access' ? 'Allow OpsBot access to Mac' : 'Create Bot Helper',
        requestId: 'req-1',
      },
    };
    for (const Comp of [BotNeedsApprovalCard, BotWorkApprovalDock]) {
      const view = open(Comp, { store, items: [item], palette: {}, lang: 'en' });
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
      const labels = controls(view).map((c) => c.label);
      assert.ok(labels.some((l) => l.includes('Review')), `${Comp.name} must require review for ${kind}: ${labels}`);
      assert.ok(!labels.some((l) => l.includes('Approve') && !l.includes('Review')), `${Comp.name} must not offer one-tap approve for ${kind}: ${labels}`);
    }
  }

  // SecondTap + AnswerCheck when permission changes under the user's finger in BotWorkApprovalDock
  const store = mockStore();
  const makePermAsk = (requestId, cmd) => ({
    kind: 'permission', hostId: 'mac', sessionId: 's-bot', fullSessionId: 'mac/s-bot',
    headline: cmd, requestId,
    permission: {
      requestId, sessionId: 's-bot', actionKind: 'execute', toolKind: 'execute',
      title: cmd, command: cmd, summary: '',
      options: [
        { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
        { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
    approveOptionId: 'once',
    approve: { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
    declineOptionId: 'deny',
  });
  store.botPendingAsks = { 'mac/s-bot': makePermAsk('r1', 'ls') };
  const dock = open(BotWorkApprovalDock, { store, items: [item], palette: {}, lang: 'en' });
  textOn(dock);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  dock.getUIContext = () => ({});
  // Replace ask automatically (no user paging).
  store.botPendingAsks = { 'mac/s-bot': makePermAsk('r2', 'npm publish') };
  dock.onItemsChanged?.();
  textOn(dock);
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'Allow once must be disabled during SecondTap cooldown');
  assert.equal(dock.answersWait, true, 'a request replacement blocks both choices');
  t.mock.timers.tick(kit.ANSWER_PAUSE_MS);
  assert.ok(controls(dock).some((c) => c.label.includes('Decline')), 'Decline returns as soon as the new request settles');
  t.mock.timers.tick(kit.SECOND_TAP_MS + 10);
  await press(dock, 'Allow once');
  assert.equal(store.answered.length, 1);
  assert.equal(store.answered[0][1], 'r2');
  dock.aboutToDisappear?.();
});

test('extractPendingAsk and Bot approval bars block one-tap approve for edit diffs (including 40-line diffs) and bare edits', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 20_000 });
  const lines = Array.from({ length: 40 }, (_, i) => ({ kind: 'add', text: `line ${i + 1}` }));
  const diffPerm = {
    requestId: 'r-diff-40',
    sessionId: 's-bot',
    actionKind: 'edit',
    toolKind: 'edit',
    title: 'Edit config.ts',
    filePath: '/repo/config.ts',
    locationPaths: ['/repo/config.ts'],
    summary: '',
    diff: { path: '/repo/config.ts', added: 40, removed: 0, lines },
    diffs: [{ path: '/repo/config.ts', added: 40, removed: 0, lines }],
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID, label: 'Always allow for Bot', kind: 'allow_always', tone: 'secondary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const ask = extractPendingAsk('mac', 's-bot', {
    sessionId: 'mac/s-bot',
    status: 'awaiting_permission',
    entries: [{ id: 'e-1', kind: 'permission', createdAt: 1, permission: diffPerm }],
  });
  assert.equal(ask?.approveOptionId, undefined, 'diff edit must not allow quick approve in Bot bars');
  assert.equal(ask?.botMcpOptionId, undefined, 'diff edit must not allow quick Bot MCP approve');
  assert.equal(ask?.declineOptionId, 'deny', 'Deny must stay available');

  const item = {
    id: 'mac/s-bot', botId: 'b1', botName: 'OpsBot', homeHostId: 'mac', targetHostId: 'mac',
    fullSessionId: 'mac/s-bot', title: 'Edit config', projectName: 'repo', hostName: 'Mac',
    sourceKind: 'main', updatedAt: 1,
  };
  const store = mockStore();
  store.botPendingAsks = { 'mac/s-bot': ask };
  for (const Comp of [BotNeedsApprovalCard, BotWorkApprovalDock]) {
    const view = open(Comp, { store, items: [item], palette: {}, lang: 'en' });
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    const labels = controls(view).map((c) => c.label);
    assert.ok(labels.some((l) => l.includes('Review')), `${Comp.name} must require review for diff edit: ${labels}`);
    assert.ok(!labels.some((l) => l.includes('Allow once')), `${Comp.name} must hide Allow once for diff edit: ${labels}`);
    assert.ok(labels.some((l) => l.includes('Deny') || l.includes('Decline')), `${Comp.name} must keep refusal: ${labels}`);
  }
});

test('BotTargetAccessCard shows full requestedProjectPath and both V2 cards reset chosenLevel on entry change', () => {
  const store = mockStore();
  const fullEntry = {
    id: 'ta-1', botId: 'b1', botName: 'OpsBot', hostId: null, hostName: 'Mac',
    requestedProjectName: 'secret', requestedProjectPath: '/Users/me/vault/secret',
    level: 'full', reason: 'Inspect vault', expiresAt: 0,
  };
  const readEntry = {
    id: 'ta-2', botId: 'b1', botName: 'OpsBot', hostId: null, hostName: 'Mac',
    requestedProjectName: 'docs', requestedProjectPath: '/Users/me/docs',
    level: 'read', reason: 'Read docs', expiresAt: 0,
  };
  const taCard = open(BotTargetAccessCard, {
    store, fullSessionId: 'mac/s1', entry: fullEntry, online: true, palette: {}, lang: 'en',
  });
  assert.match(textOn(taCard), /\/Users\/me\/vault\/secret/);
  assert.equal(taCard.chosenLevel, 'full');
  // Reuse component with a lower-privilege entry -> chosenLevel MUST reset!
  taCard.entry = readEntry;
  assert.match(textOn(taCard), /\/Users\/me\/docs/);
  assert.equal(taCard.chosenLevel, 'read');

  const execSsh = {
    id: 'ssh-1', botId: 'b1', botName: 'OpsBot', alias: 'prod', endpoint: 'root@prod:22',
    production: true, level: 'exec', current: 'none', reason: 'Run check', expiresAt: 0,
  };
  const readSsh = {
    id: 'ssh-2', botId: 'b1', botName: 'OpsBot', alias: 'staging', endpoint: 'ro@staging:22',
    production: false, level: 'read', current: 'none', reason: 'Inspect logs', expiresAt: 0,
  };
  const sshCard = open(BotSshAccessCard, {
    store, fullSessionId: 'mac/s1', entry: execSsh, online: true, palette: {}, lang: 'en',
  });
  textOn(sshCard);
  assert.equal(sshCard.chosenLevel, 'exec');
  sshCard.entry = readSsh;
  textOn(sshCard);
  assert.equal(sshCard.chosenLevel, 'read');
});


test('First popup pauses answers in RequestDock and BotWorkApprovalDock, then only Allow has a second-tap guard', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 20_000 });
  // 1. RequestDock popping up in a session (inSheet: false)
  const allowed = [];
  const dockStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async resolvePermission(_s, rid, oid) { allowed.push([rid, oid]); return {}; },
  };
  const perm = {
    requestId: 'r-pop-1', sessionId: 's1', actionKind: 'execute', toolKind: 'execute',
    title: 'ls', command: 'ls', summary: '',
    options: [
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  };
  const req = {
    id: 'e-pop-1', entryId: 'e-pop-1', kind: 'permission', calm: false, answeredInline: false, closesOnExpire: false,
    entry: { id: 'e-pop-1', kind: 'permission', createdAt: 1, permission: perm },
  };
  const dock = open(RequestDock, {
    store: dockStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [req], online: true, palette: {}, lang: 'en', inSheet: false,
  });
  textOn(dock);
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'first auto-appearing card in session dock must disable Allow during cooldown');
  assert.equal(dock.answersWait, true);
  assert.ok(dock.isDockCooling(req));
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  // Once the whole panel has settled, a second-tap guard alone must never block refusal.
  dock.armCooldown(kit.requestAnswerId(req));
  assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')));
  await press(dock, 'Deny');
  assert.deepEqual(allowed, [['r-pop-1', 'deny']], 'Deny must never be blocked by cooldown');
  t.mock.timers.tick(kit.SECOND_TAP_MS + 10);
  await press(dock, 'Allow once');
  assert.deepEqual(allowed, [['r-pop-1', 'deny'], ['r-pop-1', 'once']]);
  dock.aboutToDisappear?.();

  // 2. RequestDock opened by user (inSheet: true) allows immediately on first card
  const sheetAllowed = [];
  const sheetStore = {
    textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
    async resolvePermission(_s, rid, oid) { sheetAllowed.push([rid, oid]); return {}; },
  };
  const sheetDock = open(RequestDock, {
    store: sheetStore, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
    requests: [req], online: true, palette: {}, lang: 'en', inSheet: true,
  });
  textOn(sheetDock);
  await press(sheetDock, 'Allow once');
  assert.deepEqual(sheetAllowed, [['r-pop-1', 'once']], 'user-opened sheet allows immediately');

  // 3. BotWorkApprovalDock first popup pauses Allow while Deny stays immediate
  const botStore = mockStore();
  const item = {
    id: 'mac/s-first', botId: 'b1', botName: 'OpsBot', homeHostId: 'mac', targetHostId: 'mac',
    fullSessionId: 'mac/s-first', title: 'Run ls', projectName: 'repo', hostName: 'Mac',
    sourceKind: 'main', updatedAt: 1,
  };
  botStore.botPendingAsks = {
    'mac/s-first': {
      kind: 'permission', hostId: 'mac', sessionId: 's-first', fullSessionId: 'mac/s-first',
      headline: 'ls', requestId: 'r-bot-first',
      permission: { ...perm, requestId: 'r-bot-first' },
      approveOptionId: 'once',
      approve: { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      declineOptionId: 'deny',
    },
  };
  const botDock = open(BotWorkApprovalDock, { store: botStore, items: [item], palette: {}, lang: 'en' });
  textOn(botDock);
  assert.ok(!controls(botDock).some((c) => c.label.includes('Allow once')), 'first popup in BotWorkApprovalDock must disable Approve during cooldown');
  assert.equal(botDock.answersWait, true);
  assert.ok(botDock.secondTap.isCooling(botDock.lastAskId, Date.now()));
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  botDock.secondTap.appear(botDock.lastAskId, Date.now());
  assert.ok(!controls(botDock).some((c) => c.label.includes('Allow once')));
  await press(botDock, 'Decline');
  assert.equal(botStore.answered.length, 1);
  assert.equal(botStore.answered[0][2], false, 'Decline must pass immediately');
  t.mock.timers.tick(kit.SECOND_TAP_MS + 10);
  await press(botDock, 'Allow once');
  assert.equal(botStore.answered.length, 2);
  assert.equal(botStore.answered[1][2], true);
  botDock.aboutToDisappear?.();
});


test('RequestDock SecondTap keys on requestAnswerId so a swapped request under the same entry id pauses', async () => {
  const realNow = Date.now;
  let clock = 120_000;
  Date.now = () => clock;
  try {
    const allowed = [];
    const store = {
      textSizeIndex: 2, reduceMotion: true, isHostConnected: () => true,
      async resolvePermission(_s, rid, oid) { allowed.push([rid, oid]); return {}; },
    };
    const makeReq = (requestId, cmd) => ({
      id: 'entry-same', entryId: 'entry-same', kind: 'permission', calm: false, answeredInline: false, closesOnExpire: false,
      entry: {
        id: 'entry-same', kind: 'permission', createdAt: 1,
        permission: {
          requestId, sessionId: 's1', actionKind: 'execute', toolKind: 'execute',
          title: cmd, command: cmd, summary: '',
          options: [
            { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
            { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
          ],
        },
      },
    });
    const dock = open(RequestDock, {
      store, sessionId: 'mac/s1', hostId: 'mac', hostName: 'Mac',
      requests: [makeReq('req-old', 'ls')], online: true, palette: {}, lang: 'en', inSheet: true,
    });
    textOn(dock);
    // Swap to a new permission requestId under the exact same entry id.
    dock.requests = [makeReq('req-new', 'rm -rf /tmp/x')];
    dock.onRequestsChanged?.();
    textOn(dock);
    assert.ok(!controls(dock).some((c) => c.label.includes('Allow once')), 'Allow must be disabled right after requestId changed under same entry id');
    clock += kit.SECOND_TAP_MS + 10;
    await press(dock, 'Allow once');
    assert.deepEqual(allowed, [['req-new', 'once']]);
    dock.aboutToDisappear?.();
  } finally {
    Date.now = realNow;
  }
});


test('Bot approval bars and sibling status labels render without colored leading dots', () => {
  const item = {
    id: 'mac/s-dot', botId: 'b1', botName: 'OpsBot', homeHostId: 'mac', targetHostId: 'mac',
    fullSessionId: 'mac/s-dot', title: 'Check status', projectName: 'repo', hostName: 'Mac',
    sourceKind: 'main', updatedAt: 1,
  };
  const store = mockStore();
  store.botPendingAsks = {
    'mac/s-dot': {
      kind: 'permission', hostId: 'mac', sessionId: 's-dot', fullSessionId: 'mac/s-dot',
      headline: 'git status', requestId: 'r-dot',
      permission: {
        requestId: 'r-dot', sessionId: 's-dot', actionKind: 'execute', toolKind: 'execute',
        title: 'git status', command: 'git status', summary: '',
        options: [
          { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
          { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
        ],
      },
      approveOptionId: 'once',
      approve: { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      declineOptionId: 'deny',
    },
  };
  const isSmallDot = (node) => {
    const w = Number(node.width?.[0]);
    const h = Number(node.height?.[0]);
    const colored = Boolean(node.backgroundColor?.[0] || node.fill?.[0]);
    return colored && Number.isFinite(w) && Number.isFinite(h) && w > 0 && w <= 8 && h > 0 && h <= 8;
  };
  for (const Comp of [BotNeedsApprovalCard, BotWorkApprovalDock]) {
    const view = open(Comp, { store, items: [item], palette: {}, lang: 'en' });
    const dots = [...all(view, 'Column'), ...all(view, 'Circle')].filter(isSmallDot);
    assert.deepEqual(dots, [], `${Comp.name} must not draw a colored dot before its header text`);
    assert.ok(all(view, 'Text').some((n) => n.fontColor?.[0] === '#b45309'), `${Comp.name} must still show the accent-colored header text`);
    view.aboutToDisappear?.();
  }

  const { RequestWaitingFooter } = load('components/RequestCardParts.ets', baseParts);
  const footer = open(RequestWaitingFooter, {
    text: 'Waiting for you', expiresAt: 0, closes: false,
    palette: baseParts.resolveProtectedPalette(), lang: 'en', textSizeIndex: 2,
  });
  const footerDots = [...all(footer, 'Column'), ...all(footer, 'Circle')].filter(isSmallDot);
  assert.deepEqual(footerDots, [], 'RequestWaitingFooter must not draw a colored dot before waiting text');
  assert.ok(textOn(footer).includes('Waiting for you'));

  const readComp = (name) => readFileSync(new URL(`../../../entry/src/main/ets/components/${name}`, import.meta.url), 'utf8');
  assert.doesNotMatch(readComp('BotApprovalViews.ets'), /approvalPalette\(\)\.attDot/, 'BotApprovalViews headers must not use attDot');
  assert.doesNotMatch(readComp('RequestCardParts.ets'), /palette\.attDot/, 'RequestWaitingFooter must not draw attDot');
  assert.doesNotMatch(readComp('MarketplaceTiles.ets'), /export struct MarketStatusPill[\s\S]*?\.width\(6\)/, 'MarketStatusPill must not draw a dot');
  assert.doesNotMatch(readComp('SubagentViews.ets'), /subagentNeedsApproval[\s\S]{0,120}attDot|attDot[\s\S]{0,120}subagentNeedsApproval/, 'SubagentViews approval pill must not draw a dot');
  assert.doesNotMatch(readComp('BotWorkbenchSheet.ets'), /borderRadius\(3\.5\)\s*\.backgroundColor\([^)]*(attDot|warning)/, 'BotWorkbenchSheet status lines must not draw dots');
  assert.doesNotMatch(readComp('BotChannelCardView.ets'), /botChannelDotColor/, 'BotChannelCardView status text must not draw a dot');
  assert.doesNotMatch(readComp('BotChannelConfigSheet.ets'), /botChannelDotColor/, 'BotChannelConfigSheet status text must not draw a dot');
  assert.doesNotMatch(readComp('BotQuickDispatchSheet.ets'), /\.borderRadius\(3\)\s*\.backgroundColor\([^)]*(online|warning)/, 'BotQuickDispatchSheet status text must not draw dots');
  assert.doesNotMatch(readComp('OverviewResolvedView.ets'), /borderRadius\(3\)\s*\.backgroundColor\(entry\.declined/, 'OverviewResolvedView outcome text must not draw a dot');
  assert.doesNotMatch(readComp('HomeBotsStrip.ets'), /attDot[\s\S]{0,160}botsWaitingCount/, 'HomeBotsStrip waiting text must not draw a dot');
  assert.doesNotMatch(readComp('HomeHostGroups.ets'), /homeWaitingCount[\s\S]{0,120}borderRadius|borderRadius\(3\.25\)[\s\S]{0,160}homeWaitingCount/, 'HomeHostGroups waiting text must not draw a dot');
  assert.doesNotMatch(readComp('HomeProjectTree.ets'), /attDot[\s\S]{0,160}homeTreeWaiting/, 'HomeProjectTree waiting text must not draw a dot');
  assert.doesNotMatch(readComp('SessionBarMenus.ets'), /Circle\(\)\.width\(6\)\.height\(6\)\.fill\(this\.palette\.attDot\)/, 'SessionBarMenus sub-session waiting text must not draw a dot');
  assert.doesNotMatch(readComp('PersonalAgentCards.ets'), /waiting_user[\s\S]{0,120}attDot/, 'PersonalAgentCards waiting status must not draw a dot');
  assert.doesNotMatch(readComp('OverviewPanoramaView.ets'), /\.width\([67]\)[\s\S]{0,160}(pulseReview|pulseHosts|liveEmpty|palette\.attDot)/, 'OverviewPanoramaView status rows must not draw dots');
  assert.doesNotMatch(readComp('RunStatusLine.ets'), /palette\.attDot/, 'RunStatusLine waiting status must not draw a dot');
  assert.doesNotMatch(readComp('SwarmBoardView.ets'), /borderRadius\(3\)[\s\S]{0,160}swarmBoardLive/, 'SwarmBoardView live label must not draw a dot');
});


test('Remaining status rows across 10 views render tinted status text without leading colored dots', () => {
  const readEts = (rel) => readFileSync(new URL(`../../../entry/src/main/ets/${rel}`, import.meta.url), 'utf8');

  // 1. BotBadges.ets BotChannelMicroTag
  const badges = readEts('components/BotBadges.ets');
  assert.doesNotMatch(badges, /botChannelDotColor/, 'BotBadges must not use dot helper');
  assert.doesNotMatch(badges, /export struct BotChannelMicroTag[\s\S]*?\.width\(5\)/, 'BotChannelMicroTag must not draw 5x5 dot');

  // 2. HomeProjectTree.ets collapsed waiting & unread counters
  const tree = readEts('components/HomeProjectTree.ets');
  assert.doesNotMatch(tree, /(?:backgroundColor|fill)\([^)]*attDot/, 'HomeProjectTree must not draw attDot');
  assert.doesNotMatch(tree, /this\.item\.hasUnread[\s\S]{0,160}borderRadius\(3\.25\)/, 'HomeProjectTree collapsed unread count must not draw blue dot next to count');
  assert.match(tree, /homeWaitingCount\.replace\('\{n\}',\s*String\(this\.collapsedWaitingCount\(\)\)\)/, 'HomeProjectTree collapsed waiting count must include text label');

  // 3. SessionDetailPage.ets banners
  const detail = readEts('pages/SessionDetailPage.ets');
  assert.doesNotMatch(detail, /attDot[\s\S]{0,140}(botWorkRestrictedBanner|waitingForYou)/, 'SessionDetailPage status banners must not draw attDot');

  // 4. ProjectPage.ets pending ask preview
  const project = readEts('pages/ProjectPage.ets');
  assert.doesNotMatch(project, /attDot[\s\S]{0,140}pendingAskPreview/, 'ProjectPage pendingAskPreview must not draw attDot');

  // 5. BotSettingsPage.ets webhooks, routines, handoffs
  const botSettings = readEts('pages/BotSettingsPage.ets');
  assert.doesNotMatch(botSettings, /wh\.enabled \? this\.palette\.online : this\.palette\.disabled/, 'BotSettingsPage webhooks must not draw status dot');
  assert.doesNotMatch(botSettings, /routine\.enabled \? this\.palette\.online : this\.palette\.disabled/, 'BotSettingsPage routines must not draw status dot');
  assert.doesNotMatch(botSettings, /handoffInk/, 'BotSettingsPage handoffs must use status text pill instead of dot');

  // 6. RemoteAccessPage.ets regions & devices
  const remote = readEts('pages/RemoteAccessPage.ets');
  assert.doesNotMatch(remote, /regionDotColor/, 'RemoteAccessPage regions must not draw dots');
  assert.doesNotMatch(remote, /borderRadius\(4\)[\s\S]{0,100}device\.online/, 'RemoteAccessPage devices must not draw online/offline dot');

  // 7. ConnectionSettings.ets & 8. SettingsPage.ets host connection rows
  assert.doesNotMatch(readEts('pages/ConnectionSettings.ets'), /borderRadius\(4\)[\s\S]{0,120}host\.connection === 'offline'/, 'ConnectionSettings must not draw status dot');
  assert.doesNotMatch(readEts('pages/SettingsPage.ets'), /borderRadius\(7 \/ 2\)[\s\S]{0,120}host\.connection === 'offline'/, 'SettingsPage must not draw status dot');

  // 9. HostMemoryPage.ets external memory rows & picker
  const memory = readEts('pages/HostMemoryPage.ets');
  assert.doesNotMatch(memory, /memoryStatusDotColor/, 'HostMemoryPage must not draw memory status dots');

  // 10. HostViewPage.ets active route status
  const hostView = readEts('pages/HostViewPage.ets');
  assert.doesNotMatch(hostView, /borderRadius\(4\)[\s\S]{0,140}activeRouteInfo\(\)!\.isFailover/, 'HostViewPage route status must not draw dot');
});
