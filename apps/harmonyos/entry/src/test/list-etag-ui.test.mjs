import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { openApp } from './app-store.mjs';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import * as results from '../../../yuyu_kit/src/main/ets/model/RoutineResults.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as needText from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as words from '../main/ets/yuyu/YuyuRoutineText.ts';

const compression = {
  async deflate(body) { return new Uint8Array(deflateRawSync(body)); },
  async inflate(body, limit) {
    const out = new Uint8Array(inflateRawSync(body));
    return out.length > limit ? null : out;
  },
};

function sha256Hex(value) {
  const bytes = value instanceof Uint8Array ? value : Buffer.from(JSON.stringify(value), 'utf8');
  return createHash('sha256').update(bytes).digest('hex');
}

async function until(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(1);
  }
  assert.fail('Condition did not settle in time');
}

async function connectStoreToFakeHost(t, handlers) {
  const { store } = openApp();
  store.refreshPendingAsks = () => {};
  store.measureHostClock = () => {};
  store.scheduleNotificationSync = () => {};
  store.saveListsToCache = () => {};
  store.loadBotAvatars = async () => {};
  store.syncBotAvatarForBot = () => {};
  store.flushOfflineBotShares = async () => {};
  store.showToast = () => {};
  store.settleBotOrder = () => {};
  store.syncRelayPrefer = async () => {};
  store.refreshDevices = async () => {};
  store.refreshCommands = async () => {};
  store.refreshSshServers = async () => {};
  store.refreshHostSettings = async () => {};
  store.refreshHostRemoteStatus = async () => {};
  store.refreshStarState = async () => {};
  store.refreshTasks = async () => {};
  store.refreshWorkflows = async () => {};
  store.refreshHostProjects = async () => {};
  store.refreshHostModelProviders = async () => {};
  store.loadHostList = async () => {};
  store.restoreSwarmWatches = async () => {};
  store.refreshPendingDiscovery = async () => {};
  store.retryMcpRestores = async () => {};

  const crypto = kit.currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const hostId = kit.encodeBase64Url(hostKey.publicKey);
  const rounds = [];
  const connectedEvents = [];
  let nextStream = 2;

  const dialer = {
    async dialDirect() {
      const handshake = await kit.NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = { requests: [], messages: [], closed: false };
      rounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      round.send = value => channel.send({ kind: 'json', value });
      round.sendBytes = (stream, data) => channel.send({ kind: 'bytes', stream, data });
      round.sendStream = async (id, payload, opts = {}) => {
        const raw = payload instanceof Uint8Array ? payload : new Uint8Array(Buffer.from(JSON.stringify(payload), 'utf8'));
        const body = opts.deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
        const stream = nextStream;
        nextStream += 2;
        await round.send({
          type: 'response.stream',
          id,
          stream,
          size: body.length,
          ...(opts.deflate ? { encoding: 'deflate' } : {}),
          ...(opts.etag ? { etag: opts.etag } : {}),
        });
        const chunkSize = opts.chunkSize ?? 16384;
        for (let offset = 0; offset < body.length; offset += chunkSize) {
          await round.sendBytes(stream, body.subarray(offset, Math.min(body.length, offset + chunkSize)));
          if (opts.onAfterChunk) await opts.onAfterChunk(offset, stream);
        }
        if (!opts.skipEnd) await round.send({ type: 'stream.end', stream });
        return stream;
      };
      round.drop = () => {
        if (round.closed) return;
        round.closed = true;
        closeHandler(1006);
      };
      return {
        onFrame(h) { frameHandler = h; },
        onClose(h) { closeHandler = h; },
        close() { round.closed = true; },
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const response = await handshake.writeMessage();
            channel = new kit.EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.value?.type === 'ping' && !round.began) { round.began = true; return; }
                if (msg.kind === 'json') {
                  round.messages.push(msg.value);
                  if (msg.value.type === 'request') round.requests.push(msg.value);
                }
              },
              end(err) { throw err; },
            }, { compression });
            frameHandler(response);
          } else {
            if (round.closed) throw new Error('Transport closed');
            const before = round.messages.length;
            await channel.receive(frame);
            for (const msg of round.messages.slice(before)) {
              if (msg.type === 'hello') {
                await round.send({
                  type: 'welcome',
                  protocol: 4,
                  resume: 'tok',
                  host: { name: 'Mac', platform: 'darwin', version: '1.0.0' },
                  device: { id: 'phone-1', name: 'Phone' },
                  features: [kit.LIST_ETAG_FEATURE, 'response-stream', 'bot-routine-full-access'],
                  listEpoch: handlers.epoch ? handlers.epoch(rounds.length) : 'epoch-1',
                });
              } else if (msg.type === 'ping') {
                await round.send({ type: 'pong' });
              } else if (msg.type === 'request') {
                await handlers.onRequest(round, msg);
              }
            }
          }
        },
      };
    },
  };

  let client;
  const link = new kit.HostLink(
    dialer,
    { appVersion: '1.0.0', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' } },
    {
      onState() {},
      onConnected(host, resumed, deviceId) {
        connectedEvents.push({ host, resumed, deviceId });
        if (handlers.useStoreConnected) {
          store.connected(host, resumed, deviceId);
        } else {
          client.wire.identify(host.name, deviceId, resumed);
        }
      },
      onReceive(raw) {
        client.receive(JSON.parse(raw), false);
      },
    },
    compression,
  );
  t.after(() => {
    client?.close();
    link.close();
    store.closeConnections();
  });

  client = new HostSessions(
    hostId,
    'Mac',
    (raw, upload, onRaw, canSend, mode, gate, archive) =>
      link.send(raw, upload, onRaw, canSend, mode, gate, archive),
    update => store.receiveUpdate(hostId, update),
    id => link.cancelRequest(id),
  );
  client.wire.connectionGeneration = () => link.welcomeGeneration;
  store.clients.clear();
  store.connections.clear();
  store.hosts = [{ id: hostId, name: 'Mac', connection: 'direct', signal: 'connected' }];
  link.disconnect = () => link.close();
  store.connections.set(hostId, link);
  store.clients.set(hostId, client);
  store.personalAgentSupportedByHost = { [hostId]: true };

  const host = {
    id: hostId,
    hostKey: hostId,
    name: 'Mac',
    platform: 'darwin',
    version: '1.0.0',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 1234 }],
  };
  link.start(host, key);
  await until(() => connectedEvents.length === 1);
  return { store, link, client, hostId, rounds, connectedEvents };
}

test('non-resumed reconnect with notModified bots.list still allows paging older Bot chats', async t => {
  const botsPayload = {
    bots: [{
      id: 'b1',
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude',
      model: '',
      effort: '',
      projectPath: '',
      avatar: { kind: 'monster', id: 'm1', file: '' },
      status: 'idle',
      paused: false,
      mainSessionId: 's-o2',
      defaultChatId: 'o2',
      createdAt: 100,
      updatedAt: 200,
      chats: [{
        id: 'o2',
        kind: 'user',
        sessionId: 's-o2',
        title: 'Newest chat',
        archived: false,
        createdAt: 200,
        updatedAt: 200,
      }],
      chatPage: {
        open: { total: 2, before: { at: 200, id: 'o2' } },
        archived: { total: 0, before: null },
        removed: [],
      },
      grants: [],
      limits: {},
    }],
    requests: [],
    channels: [],
    personalBotId: 'b1',
    routingMode: 'auto',
    order: ['b1'],
  };
  const botsTag = sha256Hex(botsPayload);
  let botsNotModifiedHits = 0;
  let botChatsCalls = 0;

  const f = await connectStoreToFakeHost(t, {
    useStoreConnected: true,
    onRequest: async (round, req) => {
      if (req.method === 'bots.list') {
        if (req.ifNoneMatch === botsTag) {
          botsNotModifiedHits++;
          await round.send({ type: 'response', id: req.id, notModified: true, etag: botsTag });
        } else {
          await round.sendStream(req.id, botsPayload, { deflate: true, etag: botsTag });
        }
      } else if (req.method === 'bots.chats') {
        botChatsCalls++;
        await round.send({
          type: 'response',
          id: req.id,
          result: {
            chats: [{
              id: 'o1',
              kind: 'user',
              sessionId: 's-o1',
              title: 'Older chat',
              archived: false,
              createdAt: 150,
              updatedAt: 150,
            }],
            before: null,
          },
        });
      } else if (req.method === 'bots.listTargets') {
        await round.send({ type: 'response', id: req.id, result: [] });
      } else if (req.method === 'bots.groups') {
        await round.send({ type: 'response', id: req.id, result: { pins: {} } });
      } else if (req.method === 'agents.list' || req.method === 'agents.options') {
        await round.send({ type: 'response', id: req.id, result: [] });
      } else if (req.method === 'agentInbox.list') {
        await round.send({ type: 'response', id: req.id, result: { items: [], muted: [] } });
      } else if (req.method === 'routines.list') {
        await round.send({ type: 'response', id: req.id, result: { problem: null, timeZone: 'UTC', routines: [] } });
      } else {
        await round.send({ type: 'response', id: req.id, result: {} });
      }
    },
  });

  const { store, hostId } = f;
  await until(() => store.hasCurrentBotList(hostId) && store.botById(hostId, 'b1') !== undefined);
  assert.equal(botsNotModifiedHits, 0);

  // Drop connection so the next welcome is a non-resumed reconnect with the same listEpoch.
  f.rounds[0].drop();
  await until(() => f.connectedEvents.length === 2);
  assert.equal(f.connectedEvents[1].resumed, false);
  await until(() => botsNotModifiedHits >= 1 && store.hasCurrentBotList(hostId));

  // Paging older Bot chats must succeed even though bots.list hit notModified after non-resumed reconnect.
  const outcome = await store.loadBotChats(hostId, 'b1', false, 100);
  assert.equal(outcome, 'done', 'loadBotChats must not fail after a non-resumed reconnect with notModified bots.list');
  assert.equal(botChatsCalls, 1);
  const bot = store.botById(hostId, 'b1');
  assert.deepEqual(bot.chats.map(c => c.id), ['o2', 'o1']);
});

test('staying on BotChatPage, BotPage, and BotSettingsPage across reconnect with notModified bots.list still notifies observed state and updates pages', async t => {
  const outsideChat = {
    id: 'grp-1',
    kind: 'channel',
    sessionId: 's-grp-1',
    title: 'Team Group',
    archived: false,
    createdAt: 100,
    updatedAt: 200,
    channel: { kind: 'feishu', chatId: 'oc_1', direct: false },
  };
  const botsPayload = {
    bots: [{
      id: 'b1',
      name: 'Helper',
      handle: 'helper',
      agentId: 'claude',
      model: '',
      effort: '',
      projectPath: '',
      avatar: { kind: 'monster', id: 'm1', file: '' },
      status: 'idle',
      paused: false,
      mainSessionId: 's-grp-1',
      defaultChatId: 'grp-1',
      createdAt: 100,
      updatedAt: 200,
      chats: [outsideChat],
      grants: [],
      limits: {},
    }],
    requests: [],
    channels: [],
    personalBotId: 'b1',
    routingMode: 'auto',
    order: ['b1'],
  };
  const agentsPayload = [{
    id: 'claude',
    name: 'Claude',
    state: 'ready',
    registered: true,
    disabled: false,
    hidden: false,
    packageInstalled: true,
  }];
  const optionsPayload = [{
    agentId: 'claude',
    startMode: 'default',
    config: [{
      id: 'mode',
      category: 'mode',
      label: 'Mode',
      value: 'default',
      choices: [{ value: 'default', label: 'Default' }, { value: 'full', label: 'Full' }],
    }],
  }];
  const botsTag = sha256Hex(botsPayload);
  const agentsTag = sha256Hex(agentsPayload);
  const optionsTag = sha256Hex(optionsPayload);
  let botsNotModifiedHits = 0;
  let holdReconnectBots = false;
  let releaseReconnectBots = Promise.withResolvers();
  t.after(() => releaseReconnectBots.resolve());

  const f = await connectStoreToFakeHost(t, {
    useStoreConnected: false,
    onRequest: async (round, req) => {
      if (req.method === 'bots.list') {
        if (holdReconnectBots) {
          holdReconnectBots = false;
          await releaseReconnectBots.promise;
        }
        if (req.ifNoneMatch === botsTag) {
          botsNotModifiedHits++;
          await round.send({ type: 'response', id: req.id, notModified: true, etag: botsTag });
        } else {
          await round.sendStream(req.id, botsPayload, { deflate: true, etag: botsTag });
        }
      } else if (req.method === 'agents.list') {
        if (req.ifNoneMatch === agentsTag) {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: agentsTag });
        } else {
          await round.sendStream(req.id, agentsPayload, { deflate: true, etag: agentsTag });
        }
      } else if (req.method === 'agents.options') {
        if (req.ifNoneMatch === optionsTag) {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: optionsTag });
        } else {
          await round.sendStream(req.id, optionsPayload, { deflate: true, etag: optionsTag });
        }
      } else if (req.method === 'bots.listTargets') {
        await round.send({ type: 'response', id: req.id, result: [] });
      } else if (req.method === 'bots.groups') {
        await round.send({ type: 'response', id: req.id, result: { pins: {} } });
      } else {
        await round.send({ type: 'response', id: req.id, result: {} });
      }
    },
  });

  const { store, hostId } = f;
  await store.refreshHostAgents(hostId);
  await store.refreshAgentOptions(hostId);
  await store.refreshBots(hostId);

  // Check the exact three page conditions before reconnect:
  const botChatSyncing = () => {
    const bot = store.botById(hostId, 'b1');
    const chat = bot?.chats?.find(c => c.id === 'grp-1');
    return chat !== undefined && kit.isBotChatOutsideGroup(chat) &&
      store.hostOnline(hostId) && !store.hasCurrentBotList(hostId);
  };
  const botDetailGroupLabel = () => {
    if (store.hostOnline(hostId) && !store.hasCurrentBotList(hostId)) return 'syncing';
    const bot = store.botById(hostId, 'b1');
    const chat = bot?.chats?.find(c => c.id === 'grp-1');
    return bot && chat && kit.isBotChatOutsideGroup(chat) ? kit.botChatCeiling(bot, chat) : '';
  };
  const botSettingsChatDefault = () => {
    if (!store.hasCurrentBotDefaults(hostId)) return undefined;
    const rows = (store.agentOptionsByHost[hostId] ?? []).filter(r => r.agentId === 'claude');
    if (rows.length !== 1) return undefined;
    return kit.botChatDefault('claude', rows[0].startMode, rows[0].config);
  };

  assert.equal(botChatSyncing(), false);
  assert.notEqual(botDetailGroupLabel(), 'syncing');
  assert.ok(botSettingsChatDefault() !== undefined);

  // Reconnect advances welcomeGeneration so all three pages enter syncing/unavailable until refreshBots completes.
  f.rounds[0].drop();
  await until(() => f.connectedEvents.length === 2);
  assert.equal(store.hasCurrentBotList(hostId), false);
  assert.equal(botChatSyncing(), true, 'BotChatPage shows syncing while waiting for reconnect bots.list');
  assert.equal(botDetailGroupLabel(), 'syncing', 'BotPage shows syncing while waiting for reconnect bots.list');
  assert.equal(botSettingsChatDefault(), undefined, 'BotSettingsPage hides chatDefault until bots.list settles');

  // Observe every @Observed AppStore property assignment during refreshBots (with homeListReads already 'ready').
  const observedProps = [
    'bots', 'botRequests', 'botChannels', 'personalBotIdByHost',
    'personalRoutingModeByHost', 'botOrderByHost', 'personalAgentRevision',
    'homeListReads', 'agentOptionsByHost', 'hostAdminRevision',
  ];
  const observedWrites = [];
  for (const prop of observedProps) {
    let val = store[prop];
    Object.defineProperty(store, prop, {
      configurable: true,
      enumerable: true,
      get: () => val,
      set: next => {
        observedWrites.push(prop);
        val = next;
      },
    });
  }

  // Re-fetch options + bots (both return notModified: true).
  await store.refreshAgentOptions(hostId);
  observedWrites.length = 0;
  await store.refreshBots(hostId);

  assert.equal(botsNotModifiedHits, 1, 'reconnect bots.list should hit notModified');
  assert.ok(
    observedWrites.length > 0,
    'refreshBots must write observed AppStore properties on notModified hit so BotChatPage, BotPage, and BotSettingsPage re-render',
  );
  assert.equal(botChatSyncing(), false, 'BotChatPage must exit syncing after notModified bots.list');
  assert.notEqual(botDetailGroupLabel(), 'syncing', 'BotPage must exit syncing after notModified bots.list');
  assert.ok(botSettingsChatDefault() !== undefined, 'BotSettingsPage must restore chatDefault after notModified bots.list');
});

test('routine save recheck sends an independent routines.list while an earlier stream is half-received and flags conflict', async t => {
  const initialRoutine = {
    id: 'daily',
    name: 'Daily',
    prompt: 'Original prompt',
    agentId: 'claude',
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: 0 } },
    scope: { level: 'commands', web: false },
    timeLimitMinutes: 30,
    enabled: true,
    createdAt: 1,
    updatedAt: 5,
    checkedThrough: 0,
    state: 'on',
    unseen: { failed: 0, ended: 0 },
    sessions: 0,
  };
  let hostRoutine = { ...initialRoutine };
  const padding = 'p'.repeat(40000);
  const routineListPayload = rt => ({
    problem: null,
    timeZone: 'UTC',
    routines: [rt, { ...initialRoutine, id: 'filler', name: 'Filler', prompt: padding }],
  });

  let slowFirstStream = false;
  let firstStreamHalfway = Promise.withResolvers();
  let releaseFirstStream = Promise.withResolvers();
  t.after(() => releaseFirstStream.resolve());
  const updateCalls = [];
  const listCalls = [];

  const f = await connectStoreToFakeHost(t, {
    onRequest: async (round, req) => {
      if (req.method === 'routines.list') {
        listCalls.push(req);
        const snapshot = routineListPayload(hostRoutine);
        const tag = sha256Hex(snapshot);
        if (slowFirstStream) {
          slowFirstStream = false;
          // Send half the stale stream and pause before finishing.
          void round.sendStream(req.id, snapshot, {
            chunkSize: 16384,
            etag: tag,
            onAfterChunk: async offset => {
              if (offset === 0) {
                firstStreamHalfway.resolve();
                await releaseFirstStream.promise;
              }
            },
          });
          return;
        }
        if (req.ifNoneMatch === tag) {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
        } else {
          await round.sendStream(req.id, snapshot, { deflate: true, etag: tag });
        }
      } else if (req.method === 'routines.update') {
        updateCalls.push(req);
        hostRoutine = { ...hostRoutine, ...req.params.changes, updatedAt: hostRoutine.updatedAt + 1 };
        await round.send({ type: 'response', id: req.id, result: hostRoutine });
      } else {
        await round.send({ type: 'response', id: req.id, result: { runs: [] } });
      }
    },
  });

  const { store, hostId } = f;
  await store.refreshRoutines(hostId);
  assert.equal(store.routines.find(r => r.id === 'daily').prompt, 'Original prompt');

  // Mount real YuyuRoutineCardPage to run the real savePrompt conflict check.
  const scope = {
    ...kit, ...need, ...needText, securityLock: { lockCount: 0 }, ...zone, ...protocol, ...model, ...cards, ...results, ...words,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    i18n: { System: { is24HourClock: () => true }, getTimeZone: () => ({ getOffset: () => 0 }) },
    accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'owner',
    scaledFont: n => n, systemScaleStepIndex: () => 2, MONO_FONT_FAMILY: 'mono',
  };
  for (const path of ['theme/AnswerColors', 'theme/PullColors', 'theme/Strings', 'theme/RoutineStrings', 'theme/Palette', 'components/RoutineForm',
    'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings', 'theme/SessionStrings',
    'theme/BotStrings', 'components/RequestCopy', 'components/OverviewReviewTypes', 'yuyu/parity/YuyuNeedActions',
    'yuyu/parity/YuyuRoutineActions', 'yuyu/parity/YuyuRoutineCardParts', 'yuyu/parity/YuyuRoutineTimeSheet',
    'yuyu/parity/YuyuRoutineLevelSheet', 'yuyu/parity/YuyuRoutineSettings', 'yuyu/parity/YuyuRoutineResults']) {
    Object.assign(scope, load(path + '.ets', scope));
  }
  const { YuyuRoutineCardPage } = load('yuyu/parity/YuyuRoutineCardPage.ets', {
    ...scope,
    securityLock: { snapshot: () => ({ locked: false }), confirmRoutineFullAccess: async () => true },
    showAppAlert: () => {},
  });
  const page = open(YuyuRoutineCardPage, {
    store,
    hostId,
    routineId: 'daily',
    palette: scope.LIGHT_PALETTE,
    getUIContext: () => ({}),
  });
  t.after(() => { if (page.unsubEvents) page.aboutToDisappear(); });

  // User starts editing the routine prompt on phone.
  page.edit('prompt', page.grantRevision);
  page.typePrompt('Phone edit');

  // Background refresh starts streaming the old list and pauses halfway.
  slowFirstStream = true;
  const staleRefresh = store.refreshRoutines(hostId);
  await firstStreamHalfway.promise;
  const countBeforeSave = listCalls.length;

  // Desktop edits the same routine while the old stream is still halfway through.
  hostRoutine = { ...hostRoutine, prompt: 'Desktop edit', updatedAt: 9 };

  // Phone saves: MUST send a brand-new independent routines.list request, detect conflict, and refuse to overwrite!
  await page.closeEditor(true);
  assert.equal(page.editor, 'prompt');
  assert.equal(page.promptEdited, true);
  assert.equal(listCalls.length, countBeforeSave + 1, 'recheck must send an independent routines.list request');
  assert.equal(updateCalls.length, 0, 'must not overwrite desktop edit with routines.update');
  assert.equal(page.promptError, words.yuyuRoutineText('en').promptConflict);

  // Release the stale half-stream and make sure it cannot clobber the newer desktop edit.
  releaseFirstStream.resolve();
  await staleRefresh;
  assert.equal(store.routines.find(r => r.id === 'daily').prompt, 'Desktop edit');

  // When desktop has not changed the routine, fetchFreshRoutine hits notModified and still returns the Routine for saving.
  const beforeHit = listCalls.length;
  const freshHit = await store.fetchFreshRoutine(hostId, 'daily');
  assert.equal(listCalls.length, beforeHit + 1);
  assert.equal(listCalls.at(-1).ifNoneMatch, sha256Hex(routineListPayload(hostRoutine)));
  assert.equal(freshHit?.prompt, 'Desktop edit');
  const updated = await store.updateRoutine(hostId, 'daily', { prompt: 'Phone follow-up' });
  assert.equal(updated.prompt, 'Phone follow-up');
  assert.equal(updateCalls.length, 1);
});
