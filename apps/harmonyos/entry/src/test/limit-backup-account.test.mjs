import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolveBackupRetryExecution, resolveSwitchAgentTargets } from '@yuyu/kit';
import { controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { usageLimitsResetTime, usageLimitsText } from '../main/ets/state/UsageLimitsFormat.ts';
import { usageLimitsForAgent } from '../main/ets/state/UsageLimitsModel.ts';
import * as recoveryText from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';
import { resolveLimitBackupAccount } from '../main/ets/state/LimitBackupAccount.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';

const NOW = Date.UTC(2026, 11, 22, 10, 0, 0);
const MINUTE = 60_000;

const OPUS = { value: 'opus', name: 'Opus 4.6', modelId: 'claude-opus-4-6' };
const SONNET = { value: 'sonnet', name: 'Sonnet 4.6', modelId: 'claude-sonnet-4-6' };

const select = (id, category, value, choices) => ({ id, name: id, category, type: 'select', value, choices });
const model = (value, ...choices) => select('model', 'model', value, choices);
const effort = (value, ...levels) =>
  select('effort', 'thought_level', value, levels.map((level) => ({ value: level, name: level })));
const mode = (value, ...modes) =>
  select('mode', 'mode', value, modes.map((item) => ({ value: item, name: item })));

/** The stopped session: Opus with its longer context, at high effort, in plan mode. */
const SESSION = [
  model('opus[1m]', { value: 'opus[1m]', name: 'Opus 4.6 1M', modelId: 'claude-opus-4-6[1m]' }),
  effort('high', 'low', 'medium', 'high'),
  mode('plan', 'default', 'plan'),
];

const used = (percent, more = {}) => ({
  window: 'five_hour', label: '5-hour', usedPercent: percent, resetsAt: NOW + MINUTE, state: 'ok', observedAt: NOW, ...more,
});

/** An account of the computer: its status, its quota readings and what it can start with. */
const account = (id, limits, config, status = {}, options = {}) => ({
  status: {
    id, name: `Name of ${id}`, state: 'ready', registered: true, package: { installed: true }, limits, ...status,
  },
  options: { agentId: id, config, ...options },
});

/** The suggestion for a session on `claude-code`, from what its computer answers. */
async function backupAmong(accounts, { config = SESSION, summaryModel = '', agentProviders = {} } = {}) {
  const wire = new LiveSessions('h1', 'Work Mac');
  wire.identify('Work Mac', 'dev-harmony', false);
  const answer = (request, result) => wire.receive({ type: 'response', id: request.id, ok: true, result });
  const own = account('claude-code', [used(100, { state: 'reached' })], [model('opus', OPUS)]);
  const all = [own, ...accounts];
  const agents = answer(wire.listAgents(), all.map((item) => item.status));
  const options = answer(wire.listAgentOptions(), all.map((item) => item.options));

  let hosts = [];
  const feed = new UsageLimitsFeed(
    async () => all.map((item) => item.status),
    (state) => { hosts = state.hosts; },
  );
  feed.updateHosts([{ id: 'h1', name: 'Work Mac', online: true }], ['h1']);
  feed.ensureHostAgents('h1');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(hosts[0]?.agents?.length, all.length);

  const choices = resolveSwitchAgentTargets({
    currentAgentId: 'claude-code',
    allAgents: agents.allAgents ?? [],
    liveAgents: agents.agents ?? [],
    agentOptions: options.agentStartOptions ?? [],
    providers: [{
      id: 'prov', name: 'My API', enabled: true,
      endpoints: { anthropic: 'https://example.invalid' }, models: [{ id: 'other-model', name: 'Other' }],
    }],
    agentProviders,
    language: 'en',
  });
  // The host names a backup only for a Bot's work, never for the user's own session.
  assert.equal(choices.backup, null);
  for (const target of choices.targets) {
    assert.equal(target.retryParams.provider?.providerId, agentProviders[target.agentId] && 'prov');
  }
  return resolveLimitBackupAccount({
    hosts,
    hostId: 'h1',
    currentAgentId: 'claude-code',
    config,
    summaryModel,
    targets: choices.targets,
    agentOptions: options.agentStartOptions ?? [],
    now: NOW,
  });
}

const OFFER = [model('opus', OPUS, SONNET)];

test('#792: the limit card offers the account with the most quota left on the same model and retries the turn on it', async () => {
  const picked = await backupAmong([
    account('claude-code~a', [used(60)], OFFER),
    account('claude-code~unread', [], OFFER),
    account('claude-code~b', [used(20), used(35, { window: 'seven_day', label: 'Weekly' })],
      [...OFFER, effort('low', 'low', 'medium', 'high'), mode('default', 'default', 'plan')]),
  ]);
  assert.deepEqual(picked, {
    agentId: 'claude-code~b',
    name: 'Name of claude-code~b',
    remainingPercent: 65,
    options: { model: 'opus', effort: 'high', mode: 'plan' },
  });

  const run = resolveBackupRetryExecution({ backup: picked, language: 'en', queuedCount: 0 });
  assert.equal(run?.kind, 'retry');
  assert.deepEqual(new LiveSessions('h1', 'Work Mac').retrySession('s-1', run.target).params, {
    sessionId: 's-1',
    switchAgent: {
      agentId: 'claude-code~b',
      options: { model: 'opus', effort: 'high', mode: 'plan' },
      provider: null,
      language: 'en',
    },
  });

  // Quota nobody read is still better than waiting, and is not told as a number.
  const unread = await backupAmong([account('claude-code~unread', [], OFFER)]);
  assert.equal(unread?.agentId, 'claude-code~unread');
  assert.equal(unread?.remainingPercent, null);
});

test('#792: an account that could not run the turn now is never offered', async () => {
  const id = 'claude-code~a';
  const pick = async (item, more) => (await backupAmong([item], more))?.agentId ?? null;
  assert.equal(await pick(account(id, [used(20)], OFFER)), id);

  assert.equal(await pick(account(id, [used(100)], OFFER)), null);
  assert.equal(await pick(account(id, [used(97, { state: 'reached', resetsAt: null })], OFFER)), null);
  assert.equal(await pick(account(id, [used(20)], OFFER, { signIn: 'required' })), null);
  assert.equal(await pick(account(id, [used(20)], OFFER, { disabled: true })), null);
  // #1484: a subscription past its day still runs until the vendor refuses it.
  const past = { date: { day: '2020-01-31', source: 'user' }, renews: false };
  assert.equal(await pick(account(id, [used(20)], OFFER, { subscription: past })), id);
  const stopped = { ...past, stopped: { at: NOW } };
  assert.equal(await pick(account(id, [used(20)], OFFER, { subscription: stopped })), null);
  assert.equal(await pick(account('codex', [used(20)], OFFER)), null);
  assert.equal(await pick(account(id, [used(20)], [model('sonnet', SONNET)])), null);
  assert.equal(await pick(account(id, [used(20)], [])), null);
  // What `default` stands for on one account says nothing about another one.
  assert.equal(await pick(account(id, [used(20)], [model('default')]), { config: [model('default')] }), null);

  // Only its own sign-in counts, also while the account is set to use the user's model API.
  const provider = {
    bindings: [{ providerId: 'prov', mainModel: 'other-model' }],
    defaultSelection: { kind: 'provider', providerId: 'prov' },
  };
  const item = account(id, [used(20)], OFFER);
  assert.equal(await pick(item, { agentProviders: { [id]: provider } }), id);
  assert.equal(await pick(item, { agentProviders: { [id]: { ...provider, officialDisabled: true } } }), null);

  // A window that has reset, one of another model and one that extra usage covers hold nothing back,
  // and say nothing about the quota left.
  const others = [
    { resetsAt: NOW - MINUTE },
    { extraUsage: true },
    { window: 'seven_day_sonnet', label: 'Weekly Sonnet' },
  ];
  for (const other of others) {
    assert.equal((await backupAmong([account(id, [used(100, other)], OFFER)]))?.remainingPercent, null);
    const both = [used(100, other), used(20, { window: 'seven_day', label: 'Weekly' })];
    assert.equal((await backupAmong([account(id, both, OFFER)]))?.remainingPercent, 80);
  }
});

test('#792: the account starts with the same model and an effort it has, never a higher one', async () => {
  const options = async (config, more, source) =>
    (await backupAmong([account('claude-code~a', [used(20)], config, {}, more)], source))?.options;
  assert.deepEqual(await options([...OFFER, effort('low', 'low', 'medium', 'max')]), { model: 'opus', effort: 'medium' });
  assert.deepEqual(await options([...OFFER, effort('max', 'xhigh', 'max')]), { model: 'opus' });
  assert.deepEqual(await options([...OFFER, mode('default', 'default')]), { model: 'opus' });
  // The levels listed for the model itself win over those shown for the account's default model.
  assert.deepEqual(
    await options([...OFFER, effort('high', 'high')], { levels: { opus: effort('low', 'low') } }),
    { model: 'opus', effort: 'low' });
  assert.deepEqual(await options([...OFFER, effort('high', 'high')], { noLevels: ['opus'] }), { model: 'opus' });

  // The model's own entry is taken over `default` standing for it, which will do when it is all there is.
  const alias = { value: 'default', name: 'Default', modelId: 'claude-opus-4-6' };
  assert.deepEqual(await options([model('default', alias, OPUS)]), { model: 'opus' });
  assert.deepEqual(await options([model('default', alias, SONNET)]), { model: 'default' });

  // A session whose options are not read yet goes by the model on its summary, dated or not.
  const unread = { config: [], summaryModel: 'claude-opus-4-6-20260301' };
  assert.deepEqual(await options(OFFER, {}, unread), { model: 'opus' });
  assert.equal(await options([model('qwen', { value: 'qwen', name: 'Qwen' })], {},
    { config: [], summaryModel: 'qwen-max' }), undefined);
});


const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('#2334: RateLimitCard.spendReset sends a UUID v4 requestId and reuses it on retry', async () => {
  const toasts = [];
  const sessionStrings = load('theme/SessionStrings.ets');
  const { RateLimitCard } = load('components/SessionSheets.ets', {
    util: { generateRandomUUID: () => randomUUID().toUpperCase() },
    usageLimitsForAgent,
    usageLimitsResetTime,
    usageLimitsText,
    ...sessionStrings,
    ...recoveryText,
    scaledFont: (n) => n,
    showAppToast: (...args) => toasts.push(args),
  });

  const sent = [];
  const refreshed = [];
  let credits = [{ id: 'credit-1', until: Date.now() + 3_600_000 }];
  let attempt = 0;
  const store = {
    get usageLimitHosts() {
      return [{
        id: 'h1',
        name: 'Work Mac',
        online: true,
        agents: [{
          id: 'codex',
          name: 'Codex',
          limits: [],
          resets: { count: credits.length, each: credits },
        }],
      }];
    },
    async spendUsageReset(hostId, agentId, creditId, requestId) {
      sent.push({ hostId, agentId, creditId, requestId });
      attempt += 1;
      if (attempt === 1) throw new Error('network timeout');
      return 'reset';
    },
    async refreshUsageLimit(hostId, agentId) {
      refreshed.push([hostId, agentId]);
    },
  };

  const card = open(RateLimitCard, {
    store,
    hostId: 'h1',
    fullSessionId: 'h1/s1',
    agentId: 'codex',
    agentName: 'Codex',
    limit: {
      window: 'five_hour',
      label: '5-hour',
      usedPercent: 100,
      resetsAt: Date.now() + 60_000,
      state: 'reached',
      observedAt: Date.now(),
    },
    palette: {},
    lang: 'en',
  });

  const openConfirm = controls(card).find((c) => c.label.endsWith('Use a reset…'));
  assert.ok(openConfirm, 'expected Use a reset… button');
  openConfirm.press();

  const confirm = controls(card).find((c) => c.label.endsWith('Use reset'));
  assert.ok(confirm, 'expected Use reset confirm button');

  await confirm.press();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 1);
  assert.match(sent[0].requestId, UUID_V4);
  assert.equal(card.confirmResetOpen, true);

  // Retrying the same credit after a lost response must reuse the same UUID v4.
  await controls(card).find((c) => c.label.endsWith('Use reset')).press();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].requestId, sent[0].requestId);
  assert.equal(card.confirmResetOpen, false);
  assert.deepEqual(refreshed, [['h1', 'codex']]);

  // A subsequent credit gets a fresh UUID v4.
  credits = [{ id: 'credit-2', until: Date.now() + 3_600_000 }];
  controls(card).find((c) => c.label.endsWith('Use a reset…')).press();
  await controls(card).find((c) => c.label.endsWith('Use reset')).press();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 3);
  assert.match(sent[2].requestId, UUID_V4);
  assert.notEqual(sent[2].requestId, sent[0].requestId);
  assert.ok(toasts.length >= 2);
});
