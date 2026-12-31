import { botPauseActionKey, formatBotActionFailure } from '../main/ets/state/BotActionFeedback.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import * as kit from '@yuyu/kit';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { encodeBotDispatchParams, parseBotRequest } from '../main/ets/state/BotProtocol.ts';
import { botDispatchWords } from '../main/ets/yuyu/YuyuBotDispatchText.ts';
import { botCreationRefused } from '../main/ets/yuyu/YuyuBotRefusalText.ts';

const parts = {
  ...kit,
  ...load('theme/BotStrings.ets', kit),
  botDispatchWords, botCreationRefused, botPauseActionKey, formatBotActionFailure, LengthMetrics: { vp: n => n },
  scaledFont: size => size,
  YuyuType: { button: { size: 14 }, buttonSmall: { size: 12 } },
};
const { BotQuickDispatchSheet } = load('components/BotQuickDispatchSheet.ets', {
  ...parts,
  ...load('components/BotBadges.ets', parts),
  ...load('components/YuyuControls.ets', parts),
});

function fixture() {
  const bot = {
    id: 'b1', hostId: 'home', name: 'Helper', handle: '', agentId: 'agent',
    targetMode: 'all', targets: [], scope: { level: 'read' }, todayCount: 0,
    limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null },
  };
  const host = {
    name: 'Lab', hostId: 'lab', online: true, isSelf: false, platform: 'linux',
    projects: [{ path: '/sample', name: 'Sample' }], agents: [],
  };
  const sent = [];
  const retried = [];
  const received = [];
  const alerts = [];
  const store = {
    targets: [host],
    hostById: id => ({ id, name: 'Home' }),
    isHostConnected: () => true,
    isBotActionBusy: () => false,
    overviewResolutionScope: () => 'paired-home',
    botWriteGuard: () => () => true,
    hostClockNow: () => 1000,
    botById: () => bot,
    botAvatarUrl: () => '',
    hostAgentsByHost: {},
    agentNameForHost: () => 'Agent',
    modelWordsFor: (_h, _a, m) => kit.modelNameOnly(m),
    formatModelChoiceLabel: () => undefined,
    discoveredTargetsForHost() { return this.targets; },
    async refreshBotTargets() {},
    requests: [],
    requestsForBot(home, id) { return this.requests.filter(r => r.hostId === home && r.botId === id); },
    async refreshBots() {},
    async dispatchBot(home, params) {
      sent.push({ home, params });
      throw new Error('Missing dispatch request');
    },
    async retryBotRequest(home, id) {
      retried.push({ home, id });
      return request({ id });
    },
  };
  const show = () => open(BotQuickDispatchSheet, {
    store, hostId: 'home', bot, palette: {},
    getUIContext: () => ({ showAlertDialog: alert => alerts.push(alert) }),
    onDispatched: req => received.push(req.id),
  });
  const page = show();
  page.taskTitle = 'Run checks';
  page.taskPrompt = '  Check the sample.  ';
  return { page, show, store, sent, retried, received, alerts };
}

function request(fields = {}) {
  return parseBotRequest({
    id: 'work', botId: 'b1', targetHostId: 'lab', targetHostName: 'Lab', projectPath: '/sample',
    title: 'Run checks', prompt: 'Check the sample.', source: { kind: 'main' },
    agentId: 'agent', createdAt: 1001, status: 'running', ...fields,
  }, 'home');
}

function button(page, label) {
  const action = controls(page).find(item => item.label.endsWith(label));
  assert.ok(action, label + ' missing from ' + textOn(page));
  return action.press;
}

test('quick dispatch keeps typed work but cannot submit without a current Bot', async () => {
  const { page, store, sent } = fixture();
  const current = store.botById;
  store.botById = () => undefined;
  await page.submit();
  assert.equal(sent.length, 0);
  store.botById = current;
  assert.equal(page.taskPrompt, '  Check the sample.  ');
  assert.equal(page.canSubmit(), true);
});

test('a lost quick dispatch receipt never turns retry or another submit into a second job', async () => {
  const { page, sent, received, store } = fixture();
  const dispatch = button(page, 'Dispatch work session');
  dispatch();
  await setImmediate();
  const check = controls(page).find(item => item.label === 'Retry' || item.label.endsWith('Check again'));
  assert.ok(check);
  check.press();
  await setImmediate();
  dispatch();
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.deepEqual(received, []);
  store.refreshBots = async home => {
    assert.equal(home, 'home');
    store.requests = [request()];
  };
  button(page, 'Check again')();
  await setImmediate();
  assert.deepEqual(received, ['work']);
  assert.equal(sent.length, 1);
});

test('only one new matching job on the original computer can resolve a timeout', async () => {
  const { page, store, received, sent } = fixture();
  const known = request({ id: 'known' });
  store.requests = [known];
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    throw new Error('timeout');
  };
  const other = [
    known, request({ id: 'old', createdAt: 999, updatedAt: 1500 }),
    { ...request(), hostId: 'elsewhere' }, request({ botId: 'other' }),
    request({ targetHostId: null }), request({ projectPath: '/other' }),
    request({ title: 'Else' }), request({ prompt: 'Check the sample…' }),
    request({ agentId: 'different' }), request({ model: 'other' }),
    request({ source: { kind: 'routine' } }), request({ source: { kind: 'main', sessionId: 'chat' } }),
  ];
  store.refreshBots = async () => { store.requests = other; };
  await page.submit();
  assert.deepEqual(received, []);
  assert.match(textOn(page), /Check the Bot.*work list/);
  store.refreshBots = async () => { store.requests = [...other, request(), request({ id: 'twin' })]; };
  button(page, 'Check again')();
  await setImmediate();
  assert.deepEqual(received, []);
  assert.equal(sent.length, 1);
});

test('a late receipt during resend confirmation wins over creating work', async () => {
  const { page, store, received, sent, alerts } = fixture();
  await page.submit();
  button(page, 'Send again')();
  assert.equal(sent.length, 1);
  store.refreshBots = async () => { store.requests = [request()]; };
  alerts[0].secondaryButton.action();
  await setImmediate();
  assert.deepEqual(received, ['work']);
  assert.equal(sent.length, 1);
});

test('a refresh cannot hide a pushed receipt and allow a second dispatch', async () => {
  const { page, store, received, sent, alerts } = fixture();
  await page.submit();
  button(page, 'Send again')();
  store.requests = [request()];
  store.refreshBots = async () => { store.requests = []; };
  alerts[0].secondaryButton.action();
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.deepEqual(received, ['work']);
});

test('review survives reopening and only an explicit resend repeats the original parameters', async () => {
  const { page, store, show, received, sent, alerts } = fixture();
  page.customAgentId = 'custom';
  page.customModel = 'small';
  store.refreshBots = async () => { throw new Error('host_offline'); };
  await page.submit();
  page.aboutToDisappear();
  const reopened = show();
  await setImmediate();
  reopened.lang = 'zh-CN';
  const text = textOn(reopened);
  for (const value of ['请先核对', 'Lab', '/sample', 'Run checks', 'Check the sample.']) {
    assert.ok(text.includes(value), text);
  }
  button(reopened, '重新派工')();
  alerts[0].primaryButton.action();
  assert.equal(sent.length, 1);
  button(reopened, '重新派工')();
  assert.match(alerts[1].message, /两份工作/);
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    return request({ id: 'second' });
  };
  alerts[1].secondaryButton.action();
  alerts[1].secondaryButton.action();
  await setImmediate();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(received, ['second']);
  assert.equal(show().taskPrompt, '');
});

test('unconfirmed work cannot follow fallback selections or a replaced pairing', async () => {
  const { page, store, show, sent, alerts } = fixture();
  await page.submit();
  button(page, 'Send again')();
  store.refreshBots = async () => {
    store.targets = [{ ...store.targets[0], hostId: 'other', name: 'Other' }];
  };
  alerts[0].secondaryButton.action();
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.match(textOn(page), /Lab.*\/sample/);
  assert.ok(!controls(page).some(c => c.label.endsWith('Send again')));
  store.overviewResolutionScope = () => 'replacement';
  await page.submit();
  assert.equal(sent.length, 1);
  assert.equal(show().taskPrompt, '');
});

test('closing and reopening during a dispatch waits for the same call', async () => {
  const { page, store, show, sent, received } = fixture();
  const waiting = Promise.withResolvers();
  store.dispatchBot = (home, params) => {
    sent.push({ home, params });
    return waiting.promise;
  };
  const first = page.submit();
  page.aboutToDisappear();
  const next = show();
  await next.submit();
  assert.equal(sent.length, 1);
  waiting.resolve(request());
  await first;
  await setImmediate();
  assert.deepEqual(received, ['work']);
});

test('a definite refusal still allows ordinary retry', async () => {
  const { page, store, sent, received } = fixture();
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    if (sent.length === 1) throw new Error('offline');
    return request();
  };
  await page.submit();
  button(page, 'Retry')();
  await setImmediate();
  assert.deepEqual(received, ['work']);
  assert.equal(sent.length, 2);
});

test('an offline resend leaves retry checking the first dispatch for a late receipt', async () => {
  const { page, store, sent, alerts, received } = fixture();
  const known = request({ id: 'known' });
  store.requests = [known];
  await page.submit();
  store.requests = [];
  store.hostClockNow = () => 2000;
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    throw new Error('offline');
  };
  button(page, 'Send again')();
  alerts[0].secondaryButton.action();
  await setImmediate();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);

  const retry = controls(page).find(c => c.label === 'Retry' || c.label.endsWith('Check again'));
  assert.ok(retry);
  retry.press();
  await setImmediate();
  assert.equal(sent.length, 2);
  assert.match(textOn(page), /Check the Bot.*work list/);
  store.requests = [known, request({ createdAt: 1001 })];
  button(page, 'Check again')();
  await setImmediate();
  assert.deepEqual(received, ['work']);
  assert.equal(sent.length, 2);
});

test('an offline resend keeps the original draft and confirmation across reopens', async () => {
  const { page, store, show, sent, alerts, received } = fixture();
  page.customAgentId = 'custom';
  page.customModel = 'small';
  await page.submit();
  const resend = Promise.withResolvers();
  store.hostClockNow = () => 2000;
  store.dispatchBot = (home, params) => {
    sent.push({ home, params });
    return resend.promise;
  };
  button(page, 'Send again')();
  alerts[0].secondaryButton.action();
  await setImmediate();
  page.aboutToDisappear();
  const waiting = show();
  resend.reject(new Error('offline'));
  await setImmediate();
  waiting.aboutToDisappear();
  const reopened = show();
  await setImmediate();
  assert.equal(reopened.taskPrompt, sent[0].params.prompt);
  assert.equal(reopened.taskTitle, sent[0].params.title);
  assert.equal(reopened.customAgentId, 'custom');
  assert.equal(reopened.customModel, 'small');
  assert.match(textOn(reopened), /Lab.*\/sample/);
  await reopened.submit();
  button(reopened, 'Send again')();
  assert.match(alerts[1].message, /duplicate job/);
  alerts[1].primaryButton.action();
  assert.equal(sent.length, 2);
  assert.deepEqual(received, []);
  store.requests = [request({ agentId: 'custom', model: 'small' })];
  button(reopened, 'Check again')();
  await setImmediate();
  assert.deepEqual(received, ['work']);
  assert.equal(sent.length, 2);
  assert.equal(show().taskPrompt, '');
});

for (const status of ['failed', 'waiting_host']) {
  test('a ' + status + ' request keeps the numbered retry path, even after reconciliation', async () => {
    for (const lost of [false, true]) {
      const { page, store, sent, retried, received } = fixture();
      store.dispatchBot = async (home, params) => {
        sent.push({ home, params });
        const result = request({ status });
        if (!lost) return result;
        store.requests = [result];
        throw new Error('host_restarted');
      };
      await page.submit();
      button(page, status === 'failed' ? 'Retry' : 'Retry now')();
      await setImmediate();
      assert.deepEqual(retried, [{ home: 'home', id: 'work' }]);
      assert.deepEqual(received, ['work']);
      assert.equal(sent.length, 1);
    }
  });
}

test('a change during the last check cancels the resend and preserves the review', async () => {
  const { page, store, sent, alerts } = fixture();
  await page.submit();
  button(page, 'Send again')();
  const checking = Promise.withResolvers();
  let active = true;
  store.botWriteGuard = () => () => active;
  store.refreshBots = () => checking.promise;
  alerts[0].secondaryButton.action();
  assert.ok(!controls(page).some(c => c.label.endsWith('Send again')));
  active = false;
  checking.resolve();
  await setImmediate();
  assert.equal(sent.length, 1);
  assert.match(textOn(page), /Check the sample/);
});

test('a missing ID remains unconfirmed until the user finishes reviewing it', async () => {
  const { page, store, show, received, sent } = fixture();
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    return request({ id: '  ' });
  };
  await page.submit();
  button(page, 'Finish without resending')();
  assert.equal(sent.length, 1);
  assert.deepEqual(received, []);
  assert.equal(show().taskPrompt, '');
});

test('home jobs use the original Bot defaults and ignore a later matching remote job', async () => {
  const { page, store, sent, received } = fixture();
  store.targets = [{ ...store.targets[0], name: 'Home', hostId: null, isSelf: true }];
  page.bot.model = 'small';
  page.taskTitle = '';
  store.refreshBots = async () => {
    const common = { title: 'Check the sample.', model: 'small' };
    store.requests = [
      request({ ...common, id: 'remote' }),
      request({ ...common, id: 'local', targetHostId: null }),
    ];
  };
  await page.submit();
  assert.equal(sent[0].params.targetHostId, null);
  assert.deepEqual(received, ['local']);
});

test('reopening another Bot cannot reuse a pending dispatch', async () => {
  const { page, show, sent } = fixture();
  await page.submit();
  page.aboutToDisappear();
  page.bot.id = 'other';
  const fresh = show();
  await setImmediate();
  assert.equal(fresh.taskPrompt, '');
  assert.equal(sent.length, 1);
});


test('quick dispatch opens Settings Access for Bots with grants and legacy sheets without grants', () => {
  // With grants (non-empty and empty): Manage, Manage authorized projects, Authorize, Edit Bot use onManageAccess
  for (const grants of [
    [{ kind: 'project', hostId: 'lab', path: '/sample', level: 'write' }],
    [],
  ]) {
    const { store, sent } = fixture();
    const bot = {
      id: 'b-grants', hostId: 'home', name: 'Helper', handle: '', agentId: 'agent',
      grants,
      targetMode: 'all', targets: [], scope: { level: 'read' }, todayCount: 0,
      limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null },
    };
    store.botById = () => bot;
    let managed = 0;
    const openSheet = () => open(BotQuickDispatchSheet, {
      store, hostId: 'home', bot, palette: {},
      onManageAccess: () => { managed++; },
    });

    // 1. Authorized home target only (0 authorized remotes) -> Manage, Authorize, Edit Bot
    store.targets = [{
      name: 'Home', hostId: null, online: true, isSelf: true, platform: 'darwin',
      projects: [{ path: '/home-app', name: 'HomeApp' }], agents: [],
    }];
    const p1 = openSheet();
    button(p1, 'Manage')();
    assert.equal(managed, 1);
    assert.equal(p1.projectsSheetOpen, false);

    const p2 = openSheet();
    button(p2, 'Authorize')();
    assert.equal(managed, 2);
    assert.equal(p2.projectsSheetOpen, false);

    const p3 = openSheet();
    button(p3, 'Edit Bot')();
    assert.equal(managed, 3);
    assert.equal(p3.editorSheetOpen, false);

    // 2. Zero authorized projects -> Manage authorized projects
    store.targets = [{
      name: 'Home', hostId: null, online: true, isSelf: true, platform: 'darwin',
      projects: [], agents: [],
    }];
    const p4 = openSheet();
    button(p4, 'Manage authorized projects')();
    assert.equal(managed, 4);
    assert.equal(p4.projectsSheetOpen, false);
    assert.equal(sent.length, 0);
  }

  // Without grants (older host): opens legacy BotProjectsSheet / BotEditorSheet
  const { store } = fixture();
  const legacyBot = {
    id: 'b-legacy', hostId: 'home', name: 'Legacy', handle: '', agentId: 'agent',
    targetMode: 'all', targets: [], scope: { level: 'read' }, todayCount: 0,
    limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null },
  };
  store.botById = () => legacyBot;
  let managed = 0;
  const openLegacy = () => open(BotQuickDispatchSheet, {
    store, hostId: 'home', bot: legacyBot, palette: {},
    onManageAccess: () => { managed++; },
  });
  store.targets = [{
    name: 'Home', hostId: null, online: true, isSelf: true, platform: 'darwin',
    projects: [{ path: '/home-app', name: 'HomeApp' }], agents: [],
  }];
  const l1 = openLegacy();
  button(l1, 'Manage')();
  assert.equal(l1.projectsSheetOpen, true);
  assert.equal(managed, 0);

  const l2 = openLegacy();
  button(l2, 'Authorize')();
  assert.equal(l2.projectsSheetOpen, true);
  assert.equal(managed, 0);

  const l3 = openLegacy();
  button(l3, 'Edit Bot')();
  assert.equal(l3.editorSheetOpen, true);
  assert.equal(managed, 0);

  store.targets = [{
    name: 'Home', hostId: null, online: true, isSelf: true, platform: 'darwin',
    projects: [], agents: [],
  }];
  const l4 = openLegacy();
  button(l4, 'Manage authorized projects')();
  assert.equal(l4.projectsSheetOpen, true);
  assert.equal(managed, 0);
});

test('quick dispatch keeps draft across onManageAccess once, clears on dispatch/close/scope change', async () => {
  const { store } = fixture();
  const bot = {
    id: 'b-draft', hostId: 'home', name: 'Helper', handle: '', agentId: 'agent',
    grants: [
      { kind: 'project', hostId: null, path: '/home-app', level: 'write' },
      { kind: 'project', hostId: 'lab', path: '/lab-b', level: 'write' },
    ],
    targetMode: 'all', targets: [], scope: { level: 'read' }, todayCount: 0,
    limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null },
  };
  store.botById = () => bot;
  store.targets = [
    {
      name: 'Home', hostId: null, online: true, isSelf: true, platform: 'darwin',
      projects: [{ path: '/home-app', name: 'HomeApp' }], agents: [],
    },
    {
      name: 'Lab', hostId: 'lab', online: true, isSelf: false, platform: 'linux',
      projects: [{ path: '/lab-a', name: 'LabA' }, { path: '/lab-b', name: 'LabB' }], agents: [],
    },
  ];
  let scope = 'acct-1:home';
  store.overviewResolutionScope = () => scope;
  let managed = 0;
  let closed = 0;
  const openSheet = (b = bot) => open(BotQuickDispatchSheet, {
    store, hostId: 'home', bot: b, palette: {},
    onClose: () => { closed++; },
    onManageAccess: () => { managed++; },
  });

  // 1. Fill every field, leave via Manage -> restored on next open
  const first = openSheet();
  first.selectedHostKey = 'lab';
  first.selectedProjectPath = '/lab-b';
  first.taskTitle = 'Fix race';
  first.taskPrompt = 'Add regression test for reconnect.';
  first.customAgentId = 'codex';
  first.customModel = 'gpt-5';
  button(first, 'Manage')();
  assert.equal(managed, 1);
  first.aboutToDisappear();

  // Different Bot does not receive b-draft's draft.
  const otherBot = { ...bot, id: 'b-other' };
  const other = openSheet(otherBot);
  assert.equal(other.taskTitle, '');
  assert.equal(other.taskPrompt, '');
  other.aboutToDisappear();

  // Same Bot gets all fields back once.
  const restored = openSheet();
  assert.equal(restored.taskTitle, 'Fix race');
  assert.equal(restored.taskPrompt, 'Add regression test for reconnect.');
  assert.equal(restored.customAgentId, 'codex');
  assert.equal(restored.customModel, 'gpt-5');
  assert.equal(restored.selectedHostKey, 'lab');
  assert.equal(restored.selectedProjectPath, '/lab-b');

  // Closing the sheet directly leaves no draft for the next open.
  restored.onClose();
  restored.aboutToDisappear();
  assert.equal(closed, 1);
  const afterClose = openSheet();
  assert.equal(afterClose.taskTitle, '');
  assert.equal(afterClose.taskPrompt, '');
  assert.equal(afterClose.customAgentId, '');
  assert.equal(afterClose.customModel, '');

  // 2. Dispatching clears the draft and never restores after dispatch completes.
  afterClose.taskTitle = 'Ship';
  afterClose.taskPrompt = 'Ship it.';
  button(afterClose, 'Manage')();
  afterClose.aboutToDisappear();
  const toSend = openSheet();
  assert.equal(toSend.taskPrompt, 'Ship it.');
  store.dispatchBot = async () => request({ id: 'done-1', botId: 'b-draft', status: 'running' });
  await toSend.submit();
  toSend.aboutToDisappear();
  const afterDispatch = openSheet();
  assert.equal(afterDispatch.taskTitle, '');
  assert.equal(afterDispatch.taskPrompt, '');

  // 3. Changing overviewResolutionScope (account or host replaced) discards saved draft.
  afterDispatch.taskTitle = 'Stale';
  afterDispatch.taskPrompt = 'Should not appear on another host.';
  button(afterDispatch, 'Manage')();
  afterDispatch.aboutToDisappear();
  scope = 'acct-2:home';
  const afterScopeChange = openSheet();
  assert.equal(afterScopeChange.taskTitle, '');
  assert.equal(afterScopeChange.taskPrompt, '');
});

test('BotChatPage and BotPage wire onManageAccess to close the sheet and open Settings Access', async () => {
  const { readFileSync } = await import('node:fs');
  for (const rel of ['../main/ets/pages/BotChatPage.ets', '../main/ets/pages/BotPage.ets']) {
    const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const idx = text.indexOf('BotQuickDispatchSheet({');
    assert.ok(idx >= 0, `BotQuickDispatchSheet missing in ${rel}`);
    const block = text.slice(idx, text.indexOf('});', idx));
    assert.match(block, /onManageAccess:\s*\(\):\s*void\s*=>\s*\{[\s\S]*this\.quickDispatchOpen\s*=\s*false;[\s\S]*this\.onOpenSettings\(this\.hostId,\s*this\.botId,\s*'access'\);/, rel);
  }
});


test('quick dispatch ignores daily limit, omits worktree param, and shows factual access and branch copy', async () => {
  const { store, sent, received } = fixture();
  const bot = {
    id: 'b-cap', hostId: 'home', name: 'Helper', handle: '', agentId: 'agent',
    grants: [{ kind: 'project', hostId: 'lab', path: '/sample', level: 'write' }],
    targetMode: 'all', targets: [], scope: { level: 'commands', web: true }, todayCount: 20,
    limits: { maxConcurrent: 3, maxDaily: 20, timeLimitMinutes: 15 },
    paused: false,
  };
  store.botById = () => bot;
  store.dispatchBot = async (home, params) => {
    sent.push({ home, params });
    return request({ id: 'ok-1', botId: 'b-cap', status: 'running' });
  };

  for (const [lang, wantHeader, wantLevel, wantWorktree, wantConc, forbid] of [
    [
      'en',
      'Access',
      'Runs at the higher of the chat level and the project’s grant.',
      'In a Git project, its changes go on a branch of their own, away from your checkout.',
      'Max 3 concurrent',
      ['Permission ceiling', '20/20 today', '15m limit', 'Daily dispatch limit', 'Isolate in git worktree'],
    ],
    [
      'zh-CN',
      '权限',
      '按对话权限和项目授权中较高的一个执行。',
      '在 Git 项目里，它的改动放在单独的分支上，不影响你的工作目录。',
      '最多 3 并发',
      ['权限上限', '今日 20/20', '限时 15 分钟', '今日派发次数已达上限', '在工作树中隔离'],
    ],
  ]) {
    const page = open(BotQuickDispatchSheet, {
      store, hostId: 'home', bot, palette: {}, lang,
      onDispatched: req => received.push(req.id),
    });
    const shown = textOn(page);
    assert.ok(shown.includes(wantHeader), `${lang}: missing header ${wantHeader}: ${shown}`);
    assert.ok(shown.includes(wantLevel), `${lang}: missing level note: ${shown}`);
    assert.ok(shown.includes(wantWorktree), `${lang}: missing worktree note: ${shown}`);
    assert.ok(shown.includes(wantConc), `${lang}: missing concurrent tag: ${shown}`);
    for (const bad of forbid) {
      assert.ok(!shown.includes(bad), `${lang}: should not show ${bad}: ${shown}`);
    }
    page.aboutToDisappear();
  }

  // Reached daily limit still dispatches and sends no worktree key.
  const page = open(BotQuickDispatchSheet, {
    store, hostId: 'home', bot, palette: {},
    onDispatched: req => received.push(req.id),
  });
  page.taskTitle = 'Run checks';
  page.taskPrompt = 'Verify build.';
  assert.equal(page.canSubmit(), true);
  await page.submit();
  assert.equal(sent.length, 1);
  assert.equal('worktree' in sent[0].params, false);
  assert.equal('worktree' in encodeBotDispatchParams(sent[0].params), false);
  assert.deepEqual(received, ['ok-1']);

  // Paused Bot is still blocked.
  const pausedBot = { ...bot, paused: true };
  store.botById = () => pausedBot;
  const pausedPage = open(BotQuickDispatchSheet, { store, hostId: 'home', bot: pausedBot, palette: {} });
  pausedPage.taskPrompt = 'Verify build.';
  assert.equal(pausedPage.canSubmit(), false);
  assert.ok(textOn(pausedPage).includes('paused'));
  pausedPage.aboutToDisappear();
});
