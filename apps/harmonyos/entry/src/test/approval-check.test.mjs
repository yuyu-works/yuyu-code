import assert from 'node:assert/strict';
import test from 'node:test';
import { shownLanguage } from '../../../yuyu_kit/src/main/ets/index.ts';
import { buildArtifactConsentAnswerParams } from '../main/ets/state/ArtifactsProtocol.ts';
import { buildPluginTokenParams } from '../main/ets/state/MarketplaceProtocol.ts';
import { HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { yuyuSecurityText } from '../main/ets/yuyu/YuyuSecurityText.ts';
import { openApp } from './app-store.mjs';

const choices = [
  ['devices.answerAccess', 'session', 'deny'],
  ['surfaces.answerAccess', 'allow', 'deny'],
  ['settings.answerChange', 'change', 'keep'],
  ['browser.answerOrigin', 'project', 'deny'],
  ['computer.answerApp', 'session', 'deny'],
  ['sessions.answerSshAccess', 'allow_readonly', 'deny'],
  ['sessions.answerSshExec', 'run', 'deny'],
  ['sessions.answerSshRollout', 'continue', 'stop'],
  ['sessions.answerProjectMcp', 'use', 'skip'],
  ['sessions.answerProjectHooks', 'all', 'skip'],
  ['market.answerMcpChange', 'confirm', 'decline'],
  ['market.answerExtensionChange', 'confirm', 'decline'],
  ['market.answerPublish', 'confirm', 'later'],
  ['bots.answerChange', 'confirm', 'decline'],
  ['sessions.answerBotTargetAccess', 'allow_once', 'decline'],
  ['sessions.answerBotSshAccess', 'allow_permanent', 'decline'],
  ['routines.answerChange', 'confirm', 'decline'],
].map(([method, yes, no]) => [method, { decision: yes }, { decision: no }]);

choices.push(
  ['permissions.respond', { values: { choice: 'yes' } }, { optionId: 'deny' }],
  ['decisions.answer', { kind: 'pick' }, { kind: 'skip' }],
  ['bots.channelReplyAnswer', { action: 'send' }, { action: 'keep' }],
  ['bots.deliveryAction', { action: 'merge' }, { action: 'hold' }],
  ['bots.deliveryAction', { action: 'push_pr' }, { action: 'discard' }],
  ['bots.deliveryAction', { action: 'continue' }],
  ['workflows.answerSuggestion', { answer: 'start' }, { answer: 'decline' }],
  ['workflows.answerSuggestion', { answer: 'save' }],
  ['workflows.approve', { workflowId: 'w', hash: 'abc' }],
  ['tasks.review', { approve: true }, { approve: false }],
  ['tasks.answer', { outcome: 'done' }],
  ['artifacts.consent', { allow: true }, { allow: false }],
  ['plugins.install', { token: 'plan' }],
  ['plugins.applyUpdate', { pluginId: 'plugin', updateToken: 'update' }],
  ['plugins.applyUpdate', { pluginId: 'plugin' }],
  ['genui.submit', { values: {} }],
);

async function connected(enabled = true) {
  const prompts = [];
  const sent = [];
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  const securityLock = {
    lockCount: 0, isLocked: false, snapshot: () => ({ confirmFullAccess: true }),
    verifySensitiveAction: async (prompt) => { prompts.push(prompt); return 'success'; },
    mayChooseFullAccess: async (prompt) => { prompts.push(prompt); return true; },
  };
  const { store } = openApp(new Map(), {
    accountSession, securityLock, buildArtifactConsentAnswerParams, buildPluginTokenParams, shownHostName: host => host.name,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: enabled } }) },
    swarmFullSnapshotOf: () => undefined, swarmBadgeSummaryOf: () => undefined, swarmMemberInfoOf: () => undefined,
  });
  store.savedHosts.set('h1', store.hosts[0]);
  store.connections.clear();
  store.newLink = () => ({
    carriesBytes: true, connectionGeneration: 1, setDesktopLocked() {}, setForeground() {}, async connect() {},
    async send(raw, upload, onRaw, canSend, mode) {
      const request = JSON.parse(raw);
      sent.push({ request, canSend, mode });
      const result = request.method.startsWith('plugins.') ? { plugins: [] } : null;
      client.receive({ type: 'response', id: request.id, result });
    },
  });
  await store.reconnect('h1');
  store.refreshHostPlugins = async () => [];
  const client = store.clients.get('h1');
  const entry = { id: 'e', kind: 'device_access', deviceAccess: { id: 'e' } };
  store.threads['h1/s'] = { sessionId: 'h1/s', entries: [entry] };
  const allow = () => client.call(client.wire.answerDeviceAccess('s', 'e', 'session'));
  return { store, client, securityLock, accountSession, prompts, sent, entry, allow };
}

for (const enabled of [true, false]) {
  test('only approvals prompt when verification is ' + (enabled ? 'on' : 'off'), async () => {
    const { client, sent, prompts } = await connected(enabled);
    for (const [method, yes, no] of choices) {
      for (const params of [yes, no].filter(Boolean)) {
        const expected = enabled && params === yes;
        await client.call(client.wire.request(method, params));
        assert.equal(prompts.length, Number(expected), method + JSON.stringify(params));
        assert.equal(sent.length, 1, method);
        if (expected) assert.equal(sent[0].mode, 'noReplay', method);
        prompts.length = sent.length = 0;
      }
    }
  });
}

test('cancelling verification leaves the card and lets the user try again', async () => {
  const { securityLock, allow, sent, store, entry, client } = await connected();
  securityLock.verifySensitiveAction = async () => 'canceled';
  await assert.rejects(allow(), error => error instanceof HostRequestNotStarted &&
    error.message === yuyuSecurityText(shownLanguage()).verificationRequired);
  assert.equal(sent.length, 0);
  assert.equal(client.wire.pending.size, 0);
  assert.equal(store.getThread('h1/s').entries[0], entry);
  securityLock.verifySensitiveAction = async () => 'success';
  await allow();
  assert.equal(sent.length, 1);
});

for (const [reason, invalidate] of [
  ['disconnect', ({ client }) => { client.setConnected(false); client.setConnected(true); }],
  ['new connection', ({ store }) => store.connections.get('h1').connectionGeneration++],
  ['account switch', ({ accountSession }) => accountSession.sessionGeneration++],
  ['new pairing', ({ store }) => { store.hostPairingKey = () => 'different'; }],
  ['lock and unlock', ({ securityLock }) => securityLock.lockCount++],
  ['background', ({ store }) => { store.setForeground(false); store.foreground = true; }],
  ['answer from another device', ({ entry }) => { entry.deviceAccess.decision = 'deny'; }],
  ['card removed', ({ store }) => { store.threads['h1/s'].entries = []; }],
]) {
  test('approval is invalidated during verification by ' + reason, async () => {
    const app = await connected();
    const answer = app.allow();
    assert.equal(app.prompts.length, 1);
    invalidate(app);
    await assert.rejects(answer, HostRequestNotStarted);
    assert.equal(app.sent.length, 0);
  });
  if (!['answer from another device', 'card removed'].includes(reason)) {
    test('a plugin batch is invalidated during verification by ' + reason, async () => {
      const app = await connected();
      const batch = app.store.verifyPluginBatch(['h1']);
      assert.equal(app.prompts.length, 1);
      invalidate(app);
      await assert.rejects(batch, HostRequestNotStarted);
      assert.equal(app.sent.length, 0);
    });
  }
}

test('the queued approval still needs a current request and cannot be replayed', async () => {
  const { allow, store, entry } = await connected();
  store.connections.get('h1').send = async (raw, upload, onRaw, canSend, mode) => {
    assert.equal(mode, 'noReplay');
    assert.equal(canSend(false, false), true);
    assert.equal(canSend(true), false);
    entry.deviceAccess.decision = 'deny';
    assert.equal(canSend(false), false);
    throw new Error('cancelled in queue');
  };
  await assert.rejects(allow(), /cancelled in queue/);
});

test('background reads and refusals do not require verification', async () => {
  const { client, store, sent, prompts } = await connected();
  store.foreground = false;
  await client.call(client.wire.request('settings.get'));
  await client.call(client.wire.answerDeviceAccess('s', 'e', 'deny'));
  await client.call(client.wire.request('plugins.declineUpdate', { pluginId: 'p' }));
  await client.call(client.wire.request('plugins.discard', { token: 'unused' }));
  assert.equal(sent.length, 4);
  assert.deepEqual(prompts, []);
});

test('a consent settled during verification cannot be sent', async () => {
  const { store, sent, prompts } = await connected();
  let open = true;
  const answer = store.answerArtifactConsent('h1', 'r', true, () => open);
  open = false;
  await assert.rejects(answer, HostRequestNotStarted);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent, []);
});

test('a channel reply may settle in the thread before the Bot list refreshes', async () => {
  const { store, client, sent, entry } = await connected();
  entry.kind = 'bot_channel_reply';
  entry.botChannelReply = { id: 'e', botId: 'bot', replyId: 'reply', state: 'waiting' };
  const answer = client.call(client.wire.answerBotChannelReply('bot', 'reply', true));
  entry.botChannelReply.state = 'kept';
  await assert.rejects(answer, HostRequestNotStarted);
  assert.deepEqual(sent, []);
});

test('a different task round can change without replacing the one being approved', async () => {
  const { store, client, sent } = await connected();
  const rounds = [{ id: 'one', state: 'review' }, { id: 'two', state: 'working' }];
  store.taskViews['h1/t'] = { rounds, needs: [] };
  const review = () => client.call(client.wire.reviewTaskRound('t', 'one', true));
  const first = review();
  rounds[1].state = 'review';
  await first;
  const second = review();
  rounds[0].state = 'done';
  await assert.rejects(second, HostRequestNotStarted);
  assert.equal(sent.length, 1);
});

test('permission choices, Bot changes and Full access each prompt only once', async () => {
  const { store, prompts, sent } = await connected();
  const permission = { requestId: 'p', options: [{ optionId: 'one', kind: 'allow_once' }] };
  store.threads['h1/s'].entries = [
    { id: 'p', kind: 'permission', permission },
    { id: 'b', kind: 'bot_change', botChange: { id: 'b', action: 'update', bot: { grants: [] } } },
    { id: 't', kind: 'bot_target_access', botTargetAccess: { id: 't', level: 'full' } },
  ];
  await store.resolvePermission('h1/s', 'p', 'one');
  await store.answerBotChange('h1/s', 'b', 'confirm');
  await store.answerBotTargetAccess('h1/s', 't', 'allow_once', 'all_projects', [], 'full');
  assert.equal(prompts.length, 3);
  assert.deepEqual(sent.map(call => call.mode), ['noReplay', 'noReplay', 'noReplay']);
});

test('forwarding a verified form to the original Bot session does not prompt again', async () => {
  const { store, client, prompts } = await connected();
  store.botWorkApprovalRouteFor = () => ({
    kind: 'direct', targetHostId: 'h1', targetSessionId: 's',
    fallbackHostId: 'h1', fallbackSessionId: 'review',
  });
  store.threads['h1/s'].entries = [{ id: 'e', kind: 'elicitation', permission: { requestId: 'form' } }];
  const attempts = [];
  store.connections.get('h1').send = async (raw, upload, onRaw, canSend, mode) => {
    const { id, params } = JSON.parse(raw);
    attempts.push([params.sessionId, mode, canSend(false), canSend(true)]);
    if (params.sessionId === 's') client.receive({ type: 'error', id, error: { code: 'restricted', message: 'Restricted' } });
    else client.receive({ type: 'response', id, result: null });
  };
  await store.submitElicitationForm('h1/s', 'form', {});
  assert.equal(prompts.length, 1);
  assert.deepEqual(attempts, [['s', 'noReplay', true, false], ['review', 'noReplay', true, false]]);
});

test('a plugin batch verifies once and cannot authorize another computer or connection', async () => {
  const { store, sent, prompts, client } = await connected();
  const verified = await store.verifyPluginBatch(['h1']);
  assert.equal(verified('other'), false);
  await store.installInspectedPlugin('h1', 'plan', () => verified('h1'));
  const plugin = { id: 'p', availableUpdate: { revision: 'v2' } };
  store.hostPluginsByHost.h1 = [plugin];
  await store.applyHostPluginUpdate('h1', plugin, undefined, verified);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent.map(item => item.mode), ['noReplay', 'noReplay']);
  client.setConnected(false);
  client.setConnected(true);
  await assert.rejects(store.applyHostPluginUpdate('h1', plugin, undefined, verified));
  assert.equal(sent.length, 2);
});

test('a held update is rechecked against the offer after verification', async () => {
  const { store, sent, prompts } = await connected();
  const plugin = { id: 'p', source: { kind: 'kettu' }, contents: { permissions: [] },
    held: { permissions: [], revision: 'r', updateToken: 'first' } };
  store.hostPluginsByHost.h1 = [plugin];
  const sending = store.applyHostPluginUpdate('h1', plugin);
  plugin.held.updateToken = 'different';
  await assert.rejects(sending, HostRequestNotStarted);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent, []);
});

test('declining verification leaves a held update available for retry', async () => {
  const { store, securityLock, sent } = await connected();
  const plugin = { id: 'p', source: { kind: 'kettu' }, contents: { permissions: [] },
    held: { permissions: [], revision: 'r', updateToken: 'first' } };
  store.hostPluginsByHost.h1 = [plugin];
  securityLock.verifySensitiveAction = async () => 'canceled';
  await assert.rejects(store.applyHostPluginUpdate('h1', plugin), HostRequestNotStarted);
  assert.deepEqual(sent, []);
  securityLock.verifySensitiveAction = async () => 'success';
  await store.applyHostPluginUpdate('h1', plugin);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mode, 'noReplay');
  assert.deepEqual(sent[0].request.params, { pluginId: 'p', updateToken: 'first' });
});
