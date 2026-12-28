import { formatBotActionFailure } from '../main/ets/state/BotActionFeedback.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import * as kit from '@yuyu/kit';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { parseBotRequest } from '../main/ets/state/BotProtocol.ts';
import { botCreationRefused } from '../main/ets/yuyu/YuyuBotRefusalText.ts';

const parts = {
  ...kit,
  ...load('theme/BotStrings.ets', kit),
  botCreationRefused, formatBotActionFailure, LengthMetrics: { vp: n => n },
  scaledFont: size => size,
  YuyuType: { button: { size: 14 }, buttonSmall: { size: 12 } },
};
const { BotQuickDispatchSheet } = load('components/BotQuickDispatchSheet.ets', {
  ...parts,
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
    overviewResolutionScope: () => 'paired-home',
    botWriteGuard: () => () => true,
    hostClockNow: () => 1000,
    botById: () => bot,
    botAvatarUrl: () => '',
    hostAgentsByHost: {},
    agentNameForHost: () => 'Agent',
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
  page.useWorktree = true;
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
  page.useWorktree = true;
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
  assert.equal(reopened.useWorktree, true);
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
