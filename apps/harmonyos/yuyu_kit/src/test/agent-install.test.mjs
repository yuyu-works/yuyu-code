// Installing, updating and managing an agent from its pages. The ways to install it come from the host's own code, and
// each request goes through the check the host runs on it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { sampleOf } from './host-contract.mjs';
import { hostModule } from './host-source.mjs';
import { all, controls, load, mountedComponent, open, sheetsIn, textNodes, textOn } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import { newSessionCommands } from '../../../entry/src/main/ets/state/ComposerInput.ts';
import { formatAppActionFailure } from '../../../entry/src/main/ets/state/ActionFeedback.ts';
import * as format from '../../../entry/src/main/ets/state/UsageLimitsFormat.ts';
import * as model from '../../../entry/src/main/ets/state/UsageLimitsModel.ts';
import { usageText } from '../../../entry/src/main/ets/components/UsageFormat.ts';
import * as agentPlan from '../../../entry/src/main/ets/state/AgentSubscription.ts';
import * as subscriptions from '../../../entry/src/main/ets/state/UsageSubscriptions.ts';
import * as subscriptionText from '../../../entry/src/main/ets/state/UsageSubscriptionText.ts';
import { friendlyToastErrorWords } from '../../../entry/src/main/ets/state/ErrorWords.ts';
import * as settingsModel from '../../../entry/src/main/ets/state/AgentSettingsModel.ts';
import { parseHostSettings } from '../../../entry/src/main/ets/state/HostAdminProtocol.ts';
import { harnessesToAddTo, parseRichAgentStatus, takesStartMode } from '../../../entry/src/main/ets/state/HostAgentsProtocol.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { yuyuAgentText } from '../../../entry/src/main/ets/yuyu/YuyuAgentText.ts';
import { codexSignInText } from '../../../entry/src/main/ets/yuyu/YuyuCodexSignInText.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';

const { installPlans } = await hostModule('agent-host/binary-install.ts');
const { buildCatalog } = await hostModule('agent-host/catalog.ts');
const { createValidators } = await hostModule('agent-host/validate.ts');
const { updateOffer } = await hostModule('shared/agent-update-offer.ts');
const { validateSettingsPatch } = await hostModule('main/settings-schema.ts');

const validators = createValidators('darwin');

const told = [];
// The agent menu as the page last drew it.
let menu;
const parts = {
  formatAppActionFailure,
  takesStartMode, friendlyToastErrorWords, ...kit, ...agentPlan, ...subscriptions, ...model, ...format, ...subscriptionText, ...settingsModel, codexSignInText, rpcFailureWords, yuyuAgentText,
  scaledFont: (size) => size, ATTACHMENT_COUNT: 0, LengthMetrics: { vp: (size) => size },
  AppStorage: { get() {}, setOrCreate: (_, toast) => told.push(toast.message) },
  setTimeout() {}, clearTimeout() {},
  NewSessionAgentSheet: (props) => { menu = props; },
};
for (const path of [
  'components/UsageSubscriptionRow.ets', 'components/UsageSubscriptionPanel.ets',
  'theme/HomeNewSessionStrings.ets', 'theme/HostAdminStrings.ets', 'theme/OverviewStrings.ets',
  'theme/ProvidersThemesStrings.ets', 'components/ToastOverlay.ets', 'components/AgentKeySheet.ets',
]) Object.assign(parts, load(path, parts));
const { HarnessLogSheet } = parts;
const { HostAgentsPage } = load('pages/HostAgentsPage.ets', { ...parts, harnessesToAddTo });
const { HostHarnessesPage } = load('pages/HostHarnessesPage.ets', parts);
const { HostAgentDetailPage } = load('pages/HostAgentDetailPage.ets', parts);
const { NewSessionAgentBlock, NewSessionAgentSheet, NewSessionProjectSheet, buildAgentDisplayRows } =
  load('components/NewSessionBlocks.ets', { ...parts, agentMarkMedia: () => null, projectStrings: () => ({ noProject: 'No project' }) });
let projectsMenu;
let composer;
const { NewSessionPage } = load('pages/NewSessionPage.ets', {
  ...parts, buildAgentDisplayRows, newSessionCommands,
  NewSessionProjectSheet: (props) => { projectsMenu = props; },
  ComposerMenuLayer: (props) => { composer = props; },
});
const { OverviewAlertStrip } = load('components/OverviewAlertStrip.ets', { ...parts, usageLimitsFullest: () => null });

const CURL = ['/usr/bin/curl', '/bin/bash'];
const BREW = '/opt/homebrew/bin/brew';
const REASON = 'brew install --cask claude-code needs a program that was not found on PATH.';
const refusal = new HostCallError('invalid_params', REASON);

/** Claude Code as a Mac with these programs and no Claude Code reports it. */
async function claudeCode(programs) {
  const id = 'claude-code';
  const plans = await installPlans(buildCatalog(null, 'darwin', 'arm64').find((def) => def.id === id).installs, {
    platform: 'darwin', env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' }, npm: null, root: '/agents', agentId: id,
    isExecutable: async (file) => programs.includes(file),
  });
  const installMethods = plans.map(({ id, label, command, available }) => ({ id, label, command, available }));
  return { id, name: 'Claude Code', harnessId: id, isDefault: true, state: 'not-installed', installMethods, task: null };
}

const sharedFolder = new URL('../../../../../src/shared/', import.meta.url);
const shared = readdirSync(sharedFolder).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map((file) => readFileSync(new URL(file, sharedFolder), 'utf8'));
const sample = sampleOf('AgentStatus', shared);
/** Claude Code installed, as the host's own type has it. Each text is the path of the field it is in. */
const installed = { ...sample, state: 'ready', hidden: false, task: null, updateSkipped: false };
const cliOnly = { ...installed, update: null };
const packageOnly = {
  ...installed, cli: { ...installed.cli, update: null },
  update: { ...installed.update, cliVersion: null },
};

// Both buttons call the same store method. Run its real selection against the latest host report.
const storeSource = readFileSync(new URL('../../../entry/src/main/ets/state/AppStore.ets', import.meta.url), 'utf8');
const methods = storeSource.match(/^  async (?:installHostAgentMethod|updateHostAgent)\([\s\S]*?^  \}$/gm);
const storeClass = stripTypeScriptTypes(`class Store { ${methods.join('\n')} }`);
const { installHostAgentMethod, updateHostAgent } =
  new Function(...Object.keys(settingsModel), `return ${storeClass}`)(...Object.values(settingsModel)).prototype;

function updateStore(agent, error) {
  return Object.assign(paired(agent, error), {
    installHostAgentMethod, updateHostAgent, refreshes: [],
    async refreshHostAgents(host) { this.refreshes.push(host); },
  });
}

/** The store of a phone paired with a Mac that has one agent. Given an error, every request ends in it. */
function paired(agent, error) {
  const wire = new LiveSessions();
  const asked = [];
  const ask = async ({ method, params }) => {
    // Taking back a harness goes through host administration, outside the agent port.
    const checked = method === 'settings.update'
      ? { patch: validateSettingsPatch(params.patch) } : validators[method](params);
    if (params != null) assert.deepEqual(checked, params, method);
    asked.push([method, checked]);
    if (error) throw error;
    if (method === 'agents.check' && params?.agentId) {
      return { allAgents: [{ id: params.agentId, state: 'ready', registered: agent.registered !== false }] };
    }
  };
  told.length = 0;
  return {
    asked,
    report(status) {
      this.hostRichAgentsByHost = { mac: [wire.receive({ type: 'agent.status', status }).richAgentChanged] };
      return this;
    },
    list(status) {
      const { id } = wire.listAgents();
      this.hostRichAgentsByHost = { mac: wire.receive({ type: 'response', id, ok: true, result: [status] }).richAgents };
    },
    installHostAgent: (_, id) => ask(wire.installAgent(id)),
    installHostAgentMethod: (_, id, method) => ask(wire.installAgentMethod(id, method)),
    updateHostAgent: (_, id) => ask(wire.updateAgent(id)),
    requireHostClient(host) {
      assert.equal(host, 'mac');
      return { wire, call: ask };
    },
    hostRichAgents(host) { return this.hostRichAgentsByHost[host]; },
    showToast: message => told.push(message),
    updateHostAgentCli: (_, id) => ask(wire.updateAgentCli(id)),
    skipHostAgentUpdate: (_, id) => ask(wire.skipAgentUpdate(id)),
    reinstallHostAgent: (_, id) => ask(wire.reinstallAgent(id)),
    refreshHostAgentAccount: (_, id) => ask(wire.refreshAgentAccount(id)),
    logoutHostAgent: (_, id) => ask(wire.logoutAgent(id)),
    clearHostAgentApiKey: (_, id) => ask(wire.clearAgentApiKey(id)),
    uninstallHostAgent: (_, id) => ask(wire.uninstallAgent(id)),
    cancelHostAgentTask: (_, id) => ask(wire.cancelAgentTask(id)),
    reloadHostEnvironment: () => ask(wire.reloadEnvironment()),
    checkHostAgents: () => ask(wire.checkAgents()),
    async refreshHostAgents() {}, async refreshHostEnvironment() {},
    async refreshAgentOptions() { return true; }, async refreshHostSettings() { return true; },
    async fetchHostClaudeSettings() {}, async fetchHostAutoCompact() {},
    hostById() {}, hostSignal: () => 'connected', offersCodexDeviceSignInFor: () => false,
    hostEnvironmentByHost: {}, textSizeIndex: 2,
    // What the New session page reads besides.
    chosenModelWords: () => null,
    hostSettingsByHost: {}, noProjectByHost: {},
    sessions: [], artifacts: [], newTiles: [], threads: {}, commandsByHost: {}, draftImageUnsupported: {}, allAgentsByHost: {}, agentProvidersByHost: {},
    agentOptionsByHost: {}, newSessionText: () => '', newSessionDraftHost() {}, shouldShowStarPrompt: () => false,
    canUpload: () => false, startableWorkflows: () => [], defaultStartAgentForHost() {}, configuredStartAgentId: () => '', providersForHost: () => [],
  }.report(agent);
}

const show = (page, store) =>
  open(page, { store, hostId: 'mac', agentId: 'claude-code', palette: {}, strings: { language: 'en' } });

async function press(page, label) {
  const matches = controls(page).filter((control) => control.label === label);
  assert.equal(matches.length, 1, label);
  matches[0].press();
  await new Promise(setImmediate);
}

/** The ways to install that can be pressed, marked or not. */
const offered = (page, { installMethods }) => {
  const labels = controls(page).map((control) => control.label);
  return installMethods.filter(({ label }) => labels.some((shown) => shown.endsWith(label))).map(({ id }) => id);
};

test('missing and legacy Profer show setup guidance in the phone language without an install action', () => {
  const missing = {
    id: 'profer', name: 'Profer', state: 'not-installed', installMethods: [],
    detail: 'Add the configured standalone Profer CLI to PATH or choose its executable.',
    detailTemplate: { key: 'detect.hint.profer' },
  };
  const legacy = {
    ...missing, cli: { installed: { path: '/old/profer', problem: { kind: 'failed' } } },
    detail: 'Could not verify ACP support', detailTemplate: { key: 'detect.proferNoAcp' },
  };
  const store = paired(missing);
  const list = show(HostHarnessesPage, store);
  const detail = show(HostAgentDetailPage, store);
  detail.agentId = missing.id;
  for (const page of [list, detail]) {
    assert.ok(textOn(page).includes(missing.detail));
    assert.ok(!controls(page).some(({ label }) => /^(Install|Reinstall)$/.test(label)));
    page.strings = { language: 'zh-CN' };
  }
  for (const [status, words] of [[missing, '加入 PATH'], [legacy, '请选择独立版 Profer CLI']]) {
    store.report(status);
    for (const page of [list, detail]) {
      const shown = textOn(page);
      assert.ok(shown.includes(words), shown);
      assert.ok(!shown.includes(status.detail));
      assert.ok(!controls(page).some(({ label }) => /^(安装|重新安装)$/.test(label)));
    }
    const rows = buildAgentDisplayRows([], store.hostRichAgentsByHost.mac, [], '', 'zh-CN');
    assert.equal(rows[0].canInstall, false);
  }
  store.list({ ...legacy, detailTemplate: undefined, detail: 'Custom diagnostic' });
  assert.match(textOn(list), /Custom diagnostic/);
});

test('a way to install whose program is missing is marked and cannot be pressed', async () => {
  const agent = await claudeCode(CURL);
  const [script, brew, npm] = agent.installMethods;
  const store = paired(agent);
  const page = show(HostHarnessesPage, store);
  assert.deepEqual(offered(page, agent), ['script']);
  const marked = ({ label }) => textOn(page).includes(`Not found · ${label}`);
  assert.deepEqual([script, brew, npm].map(marked), [false, true, true]);

  store.report(await claudeCode([...CURL, BREW]));
  assert.deepEqual(offered(page, agent), ['script', 'brew']);
  await press(page, brew.label);
  assert.deepEqual(store.asked, [['agents.install', { agentId: 'claude-code', method: 'brew' }]]);
  assert.deepEqual(told, []);
});

test('each way to install is shown once, under the name of the agent', async () => {
  const agent = await claudeCode([...CURL, BREW]);
  const page = show(HostHarnessesPage, paired(agent));
  for (const { label } of agent.installMethods) {
    const [before, ...after] = textOn(page).split(label);
    assert.equal(after.length, 1, label);
    assert.ok(before.includes(agent.name), label);
  }
});

test('a computer that does not say which ways it has lets each be tried', async () => {
  const agent = await claudeCode(CURL);
  for (const method of agent.installMethods) delete method.available;
  const store = paired(agent, refusal);
  const page = show(HostHarnessesPage, store);
  assert.deepEqual(offered(page, agent), ['script', 'brew', 'npm']);
  await press(page, agent.installMethods[1].label);
  assert.deepEqual([store.asked.length, told], [1, [REASON]]);
});

test('an install, update or reinstall that is refused or fails says why', async () => {
  const missing = await claudeCode(CURL);
  const agentId = 'claude-code';
  for (const [page, agent, label, method, params = { agentId }] of [
    [HostHarnessesPage, missing, missing.installMethods[0].label, 'agents.install', { agentId, method: 'script' }],
    [HostHarnessesPage, missing, 'Install', 'agents.install'],
    [HostHarnessesPage, packageOnly, 'Update package', 'agents.update'],
    [HostHarnessesPage, cliOnly, 'Update CLI', 'agents.updateCli'],
    [HostHarnessesPage, installed, 'Update CLI', 'agents.updateCli'],
    [HostHarnessesPage, installed, 'Reinstall', 'agents.reinstall'],
    [HostAgentDetailPage, missing, 'Install', 'agents.install'],
    [HostAgentDetailPage, packageOnly, 'Update package update.adapterVersion', 'agents.update'],
    [HostAgentDetailPage, cliOnly, 'Update CLI cli.update.version', 'agents.updateCli'],
    [HostAgentDetailPage, installed, 'Update CLI cli.update.version', 'agents.updateCli'],
  ]) {
    const store = updateStore(agent, refusal);
    const shown = show(page, store);
    const before = store.refreshes.length;
    await press(shown, label);
    assert.deepEqual(store.asked, [[method, params]], label);
    assert.deepEqual(told, [REASON], label);
    assert.deepEqual(store.refreshes.slice(before), method.startsWith('agents.update') ? ['mac'] : [], label);
  }

  const offline = updateStore(missing, new Error('offline'));
  await press(show(HostHarnessesPage, offline), 'Install');
  assert.deepEqual(offline.asked, [['agents.install', { agentId }]]);
  assert.deepEqual(told, ['Computer is offline. Try again once it reconnects.']);

  const store = paired(missing, refusal);
  const page = open(NewSessionPage, { store, palette: {}, strings: { language: 'en' } });
  Object.assign(page, { hosts: [{ id: 'mac', name: 'Mac', connection: 'online' }], hostId: 'mac', showAgentSheet: true });
  textOn(page);
  menu.onInstallAgent('claude-code');
  menu.onUpdateAgent('claude-code');
  await new Promise(setImmediate);
  assert.deepEqual(store.asked, [['agents.install', { agentId }], ['agents.updateCli', { agentId }]]);
  assert.deepEqual(told, [REASON, REASON]);
  page.onOpenManageAgents = (...opened) => told.push(opened);
  menu.onOpenAgent('claude-code');
  assert.deepEqual(told.at(-1), ['mac', 'claude-code']);
});

/** Its program is there and does not run, which leaves Kettu's own package without an update. */
const stopped = (problem) => ({
  ...installed, state: 'not-installed', update: null, package: { ...sample.package, installed: false, isSdk: true },
  cli: { ...sample.cli, installed: { ...sample.cli.installed, problem } },
});
const tooOld = stopped({ kind: 'too-old', minimum: '2.1.0' });

const failed = stopped({ kind: 'failed', reason: 'It broke.' });
const notAdded = { ...installed, registered: false };

test('what the computer has is updated, added as an agent or not, and only what it lacks is installed', async () => {
  const cli = ['Update CLI', 'cli.update.version', 'agents.updateCli'];
  const pkg = ['Update package', 'update.adapterVersion', 'agents.update'];
  const install = ['Install', undefined, 'agents.install'];
  for (const [status, [label, version, method]] of [
    [installed, cli], [notAdded, cli], [cliOnly, cli], [{ ...cliOnly, registered: false }, cli],
    [packageOnly, pkg], [{ ...packageOnly, registered: false }, pkg], [tooOld, cli],
    [failed, install], [{ ...notAdded, harnessId: 'claude-code', uninstalled: true }, install],
    // The user's program is there, and Kettu runs a package of its own, which is not.
    [{ ...installed, state: 'available', update: null, package: { ...sample.package, installed: false } }, install],
  ]) {
    const store = updateStore(status);
    const list = show(HostHarnessesPage, store);
    const detail = show(HostAgentDetailPage, store);
    const shown = page => controls(page).map(c => c.label).filter(s => /^(Install|Update)\b/.test(s));
    const action = version ? `${label} ${version}` : label;
    assert.deepEqual([shown(list), shown(detail)], [[label], [action]]);
    // Until Kettu's own package is installed, its version is the one an install would bring.
    assert.equal(textOn(list).includes('Pkg'), status.package.installed);
    const agents = textOn(show(HostAgentsPage, store));
    assert.ok(agents.includes(version ? `name Update ${version} account.email` : 'name Not installed'), agents);
    const id = { agentId: 'claude-code' };
    // Taking a harness back finds an installed but unregistered agent. No reinstall is needed.
    const calls = status.uninstalled
      ? [
        ['settings.update', { patch: { agents: { 'claude-code': { uninstalled: false } } } }],
        ['agents.check', id],
        ['settings.update', { patch: { agents: { 'claude-code': { enabled: true } } } }],
      ]
      : version ? [[method, id]] : [[method, id], ['agents.check', id]];
    const before = store.refreshes.length;
    await press(list, label);
    assert.deepEqual(store.asked, calls);
    assert.deepEqual(store.refreshes.slice(before), ['mac']);
    await press(detail, action);
    assert.deepEqual(store.asked, [...calls, ...calls]);
    assert.deepEqual(store.refreshes.slice(before), ['mac', 'mac']);
    assert.deepEqual(told, []);
  }
});

test('New session updates an agent that cannot start without it, and does not offer to start it', () => {
  const statuses = { Ready: installed, 'Not added': notAdded, Old: tooOld, Broken: failed };
  const agents = Object.entries(statuses).map(([name, status]) => parseRichAgentStatus({ ...status, id: name, name }));
  const rows = buildAgentDisplayRows([], agents, [], '', 'en');
  assert.deepEqual(rows.filter((row) => row.updateAvailable).map(({ id }) => id), ['Old']);
  const asked = [];
  const [tiles, sheet] = [NewSessionAgentBlock, NewSessionAgentSheet].map((part) => open(part, {
    rows, palette: {}, lang: 'en', store: {},
    onSelectAgent: (id) => asked.push(['select', id]), onOpenAgent: (id) => asked.push(['open', id]),
    onUpdateAgent: (id) => asked.push(['update', id]), onInstallAgent: (id) => asked.push(['install', id]),
  }));
  assert.doesNotMatch(textOn(tiles), /Not added|Old|Broken/);
  assert.doesNotMatch(textOn(sheet), /Not added/);
  for (const { label, press } of controls(sheet)) if (/^(Ready|Not added|Old|Update|Install)/.test(label)) press();
  assert.match(textOn(sheet), /Old Update to cli\.update\.version Update/);
  assert.deepEqual(asked, [['select', 'Ready'], ['open', 'Old'], ['update', 'Old'], ['install', 'Broken']]);

  // Also when New session falls back to allStatuses without richAgents.
  const fallbackRows = buildAgentDisplayRows([], [], [
    { id: 'Ready', name: 'Ready', state: 'available', registered: true, uninstalled: false, cliInstalled: true, hasInstallMethods: false },
    { id: 'Not added', name: 'Not added', state: 'available', registered: false, uninstalled: false, cliInstalled: true, hasInstallMethods: false },
    { id: 'Missing', name: 'Missing', state: 'not-installed', registered: false, uninstalled: false, cliInstalled: false, hasInstallMethods: true },
  ], '', 'en');
  assert.deepEqual(fallbackRows.map(({ id, installed }) => [id, installed]), [['Ready', true], ['Missing', false]]);
});

test('an agent that has to sign in again says so in New session and over Overview', async () => {
  const signedOut = { ...installed, signIn: 'required', account: null };
  const parsed = (statuses) => Object.entries(statuses)
    .map(([name, status]) => parseRichAgentStatus({ ...status, id: name, name }));
  const agents = parsed({ Ready: installed, Out: signedOut, Old: { ...tooOld, signIn: 'required' } });
  const asked = [];
  const [tiles, sheet] = [NewSessionAgentBlock, NewSessionAgentSheet].map((part) => open(part, {
    rows: buildAgentDisplayRows([], agents, [], '', 'en'), palette: {}, lang: 'en', store: {},
    onSignInAgent: (id) => asked.push(id),
  }));
  assert.match(textOn(tiles), /Out Sign in required/);
  await press(sheet, 'Sign in');
  // One that is too old to start has to be updated first.
  assert.match(textOn(sheet), /Old Update to cli\.update\.version Update/);

  const quiet = { Off: { ...signedOut, disabled: true }, 'Not added': { ...signedOut, registered: false } };
  const strip = open(OverviewAlertStrip, {
    store: {
      hosts: [{ id: 'mac' }], hostOnline: () => true, sessions: [], botSessions: [], tasks: [], routines: [],
      usageLimits: { cards: [] }, hostUpdateTrackersByHost: {}, isOverviewAlertDismissed: () => false,
      hostRichAgentsByHost: { mac: [...agents, ...parsed(quiet)] },
    },
    palette: {}, lang: 'en', onOpenHostAgents: (id) => asked.push(id),
  });
  assert.match(textOn(strip), /^(\S+ )?Out needs you to sign in again/);
  await press(strip, 'Sign in');
  assert.deepEqual(asked, ['Out', 'mac']);
});

/** What Overview says over a computer whose signed-out agent is reported with these fields. */
function signInAlert(fields) {
  const { officialDisabled: _, hasUsableProvider: __, ...older } = installed;
  const agent = parseRichAgentStatus({ ...older, id: 'claude-code', name: 'Out', signIn: 'required', ...fields });
  return textOn(open(OverviewAlertStrip, {
    store: {
      hosts: [{ id: 'mac' }], hostOnline: () => true, sessions: [], botSessions: [], tasks: [], routines: [],
      usageLimits: { cards: [] }, hostUpdateTrackersByHost: {}, isOverviewAlertDismissed: () => false,
      hostRichAgentsByHost: { mac: [agent] },
    },
    palette: {}, lang: 'en',
  }));
}

test('Overview does not ask to sign in an agent with a usable model provider', () => {
  assert.equal(signInAlert({ hasUsableProvider: true }), '');
});

test('Overview does not ask to sign in an agent whose official source is off', () => {
  assert.equal(signInAlert({ officialDisabled: true }), '');
});

test('Overview asks to sign in a signed-out agent with only its official account', () => {
  assert.match(signInAlert({ officialDisabled: false }), /Out needs you to sign in again/);
});

test('Overview asks to sign in a signed-out agent none of whose providers can be used', () => {
  assert.match(signInAlert({ officialDisabled: false, hasUsableProvider: false }), /Out needs you to sign in again/);
});

test('Overview asks to sign in a signed-out agent on a computer that reports neither field', () => {
  assert.match(signInAlert({}), /Out needs you to sign in again/);
});

test('a program path refill does not count as an edit until the user changes it', async () => {
  const status = { ...installed, program: 'tool', binaryOverride: '/cached/tool' };
  const store = paired(status);
  const page = show(HostAgentDetailPage, store);
  const change = all(page, 'TextInput').at(-1).onChange[0];
  change(page.binaryDraft);
  assert.equal(page.binaryTouched, false);
  store.report({ ...status, binaryOverride: '/fresh/tool' });
  await new Promise(setImmediate);
  assert.equal(page.binaryDraft, '/fresh/tool');
  change('/edited/tool');
  assert.equal(page.binaryTouched, true);
  page.syncFromAgent(false);
  assert.equal(page.binaryDraft, '/edited/tool');
});

test('the agent program path keeps edits across the opening refresh, including an empty draft', async () => {
  for (const edit of [undefined, '/new/tool', '']) {
    const status = { ...installed, program: 'tool', binaryOverride: '/cached/tool' };
    const store = paired(status);
    const read = Promise.withResolvers();
    store.refreshHostAgents = () => read.promise;
    const page = show(HostAgentDetailPage, store);
    assert.equal(page.binaryDraft, '/cached/tool');
    if (edit !== undefined) all(page, 'TextInput').at(-1).onChange[0](edit);
    store.report({ ...status, binaryOverride: '/fresh/tool' });
    read.resolve();
    await new Promise(setImmediate);
    assert.equal(page.binaryDraft, edit ?? '/fresh/tool');
    assert.equal(page.canSaveBinary(), edit === '/new/tool');
  }
});

test('the agent program path stays editable after a failed refresh or save', async () => {
  const store = paired({ ...installed, program: 'tool', binaryOverride: '/cached/tool' });
  const page = show(HostAgentDetailPage, store);
  all(page, 'TextInput').at(-1).onChange[0]('/custom/tool');
  await new Promise(setImmediate);
  store.setHostAgentBinary = async () => { throw refusal; };
  await page.saveBinary();
  page.syncFromAgent(false);
  assert.equal(page.binaryDraft, '/custom/tool');
  assert.equal(page.canSaveBinary(), true);
});

test('the agent page shows the plan and which providers are signed in, and takes a key only where the host does', () => {
  const rawProvider = sampleOf('AgentProvider', shared);
  const provider = { ...rawProvider, accounts: rawProvider.accounts.map((a) => ({ ...a, needsAuth: false })) };
  const status = {
    ...installed, account: { ...sample.account, tier: '20x' },
    providers: [{ ...provider, id: 'a', name: 'One' }, { ...provider, id: 'b', name: 'Two', accounts: [] }],
  };
  const store = paired(status);
  const page = show(HostAgentDetailPage, store);
  for (const words of ['account.label 20x', 'One Connected Set API key Two Not set', 'API Key Configured Set API key']) {
    assert.ok(textOn(page).includes(words), `${words} in ${textOn(page)}`);
  }
  store.report({ ...status, providers: [], apiKey: null });
  assert.doesNotMatch(textOn(page), /API key/i);
});

test('a provider offers Set API key only when its methods include key or are absent on an older host', () => {
  const rawProvider = sampleOf('AgentProvider', shared);
  const provider = { ...rawProvider, accounts: rawProvider.accounts.map((a) => ({ ...a, needsAuth: false })) };
  const older = { ...provider, id: 'old', name: 'OlderHost', accounts: [] };
  delete older.methods;
  const status = {
    ...installed,
    apiKey: null,
    providers: [
      { ...provider, id: 'k', name: 'KeyOnly', methods: [{ type: 'key', label: 'API key' }], accounts: [] },
      { ...provider, id: 'o', name: 'OAuthOnly', methods: [{ type: 'oauth', label: 'Sign in' }], accounts: [] },
      { ...provider, id: 'oc', name: 'OAuthDone', methods: [{ type: 'oauth', label: 'Sign in' }] },
      { ...provider, id: 'empty', name: 'NoMethods', methods: [], accounts: [] },
      older,
    ],
  };

  const parsed = parseRichAgentStatus(status);
  assert.deepEqual(parsed.providers[0].methods, [{ type: 'key', label: 'API key' }]);
  assert.deepEqual(parsed.providers[1].methods, [{ type: 'oauth', label: 'Sign in' }]);
  assert.deepEqual(parsed.providers[3].methods, []);
  assert.equal(parsed.providers[4].methods, undefined);

  const store = paired(status);
  const enPage = show(HostAgentDetailPage, store);
  const enText = textOn(enPage);
  assert.ok(enText.includes('KeyOnly Not set Set API key'), enText);
  assert.ok(enText.includes('OAuthOnly Not signed in OAuthDone Connected NoMethods Not signed in OlderHost Not set Set API key'), enText);
  assert.equal(controls(enPage).filter((c) => c.label === 'Set API key').length, 2);

  const zhPage = open(HostAgentDetailPage, {
    store, hostId: 'mac', agentId: 'claude-code', palette: {}, strings: { language: 'zh-CN' },
  });
  const zhText = textOn(zhPage);
  assert.ok(zhText.includes('KeyOnly 未设置 设置 API 密钥'), zhText);
  assert.ok(zhText.includes('OAuthOnly 未登录 OAuthDone 已连接 NoMethods 未登录 OlderHost 未设置 设置 API 密钥'), zhText);
  assert.equal(controls(zhPage).filter((c) => c.label === '设置 API 密钥').length, 2);

  // Updating a provider in place to take a key redraws its row with the button.
  store.report({
    ...status,
    providers: [
      { ...provider, id: 'o', name: 'OAuthOnly', methods: [{ type: 'oauth', label: 'Sign in' }, { type: 'key', label: 'API key' }], accounts: [] },
    ],
  });
  assert.ok(textOn(enPage).includes('OAuthOnly Not set Set API key'), textOn(enPage));
  assert.equal(controls(enPage).filter((c) => c.label === 'Set API key').length, 1);

  // A provider whose accounts all require re-authentication shows Not signed in instead of Connected.
  store.report({
    ...status,
    providers: [
      {
        ...provider, id: 'exp', name: 'ExpiredOnly',
        methods: [{ type: 'oauth', label: 'Sign in' }, { type: 'key', label: 'API key' }],
        accounts: [{ id: 'c1', label: 'Work', method: 'oauth', needsAuth: true }],
      },
      {
        ...provider, id: 'mix', name: 'OneGood',
        methods: [{ type: 'oauth', label: 'Sign in' }],
        accounts: [
          { id: 'c1', label: 'Old', method: 'oauth', needsAuth: true },
          { id: 'c2', label: 'Fresh', method: 'oauth', needsAuth: false },
        ],
      },
    ],
  });
  assert.ok(textOn(enPage).includes('ExpiredOnly Not signed in Set API key OneGood Connected'), textOn(enPage));
  assert.ok(textOn(zhPage).includes('ExpiredOnly 未登录 设置 API 密钥 OneGood 已连接'), textOn(zhPage));
});

test('a harness installed from a release archive or uvx shows its current version beside an update', async () => {
  const base = { ...installed, cli: null, package: null, update: { adapterVersion: '1.3.0', cliVersion: null } };
  const withRelease = { ...base, release: { version: '1.2.3', registry: true } };
  assert.equal(parseRichAgentStatus(withRelease).releaseVersion, '1.2.3');

  const store = updateStore(withRelease);
  const list = show(HostHarnessesPage, store);
  const detail = show(HostAgentDetailPage, store);
  assert.ok(textOn(list).includes('name Pkg 1.2.3 → 1.3.0'), textOn(list));
  await press(detail, 'Update package 1.3.0');
  const call = ['agents.update', { agentId: 'claude-code' }];
  assert.deepEqual(store.asked, [call]);

  store.report({ ...withRelease, update: null });
  assert.ok(textOn(list).includes('name Pkg 1.2.3 Reinstall'), textOn(list));

  // When both package and release are reported, only one current version is shown.
  store.report({
    ...withRelease,
    package: { name: '@acme/agent', version: '2.0.0', installed: true },
  });
  assert.ok(textOn(list).includes('name Pkg 2.0.0 → 1.3.0'), textOn(list));
  assert.ok(!textOn(list).includes('1.2.3'), textOn(list));

  // An uninstalled package carries the version it would install, so release.version still wins.
  store.report({
    ...withRelease,
    package: { name: '@acme/agent', version: '2.0.0', installed: false },
  });
  assert.ok(textOn(list).includes('name Pkg 1.2.3 → 1.3.0'), textOn(list));

  // Older hosts omit release, and user-program installs send release: null.
  const older = { ...base };
  delete older.release;
  assert.equal(parseRichAgentStatus(older).releaseVersion, undefined);
  assert.equal(parseRichAgentStatus({ ...base, release: null }).releaseVersion, undefined);
  for (const status of [older, { ...base, release: null }]) {
    // An adapter version alone identifies neither an installed package nor a release.
    assert.equal(updateOffer(status), null);
    const parsed = parseRichAgentStatus(status);
    assert.deepEqual([parsed.latestVersion, parsed.updateRoute, parsed.updateAvailable], [undefined, undefined, false]);
    store.report(status);
    assert.ok(textOn(list).includes('name Installed Reinstall'), textOn(list));
    assert.doesNotMatch(textOn(list), /undefined|→|1\.3\.0/);
    for (const page of [list, detail]) assert.deepEqual(updateButtons(page), []);
  }
  // The same older host can still offer its package without a release field.
  const legacy = { ...older, package: { name: '@acme/agent', version: '1.2.3', installed: true } };
  assert.equal(updateOffer(legacy).to, '1.3.0');
  store.report(legacy);
  assert.ok(textOn(list).includes('name Pkg 1.2.3 → 1.3.0'), textOn(list));
  assert.deepEqual(updateButtons(detail), ['Update package 1.3.0', 'Skip version']);
  await press(list, 'Update package');
  assert.deepEqual(store.asked, [call, call]);
  assert.deepEqual(told, []);
});

// Where a log opens from.
const LOGS = [[HostHarnessesPage, 'View install log'], [HostAgentDetailPage, 'View install log chevron-right']];

const updateButtons = page => controls(page).map(({ label }) => label).filter(label => /^(Update|Skip)/.test(label));

test('an update on offer is shown with its version until there is none', async () => {
  const store = updateStore(installed);
  const [agents, list, detail] = [HostAgentsPage, HostHarnessesPage, HostAgentDetailPage].map((page) => show(page, store));
  const check = (versions, badge, buttons, actions) => {
    const captions = textNodes(list).map(node => node.text).filter(text => text.startsWith('CLI '));
    assert.deepEqual(captions, [versions]);
    assert.deepEqual(updateButtons(list), buttons);
    assert.deepEqual(updateButtons(detail), actions);
    const row = textOn(agents);
    assert.ok(row.includes(badge ? `name Update ${badge} account.email` : 'name account.email'), row);
  };
  const id = { agentId: 'claude-code' };
  const cli = ['agents.updateCli', id];
  const pkg = ['agents.update', id];
  const versions = 'CLI cli.installed.version · Pkg package.version';
  assert.equal(updateOffer(installed).to, 'cli.update.version');
  check('CLI cli.installed.version → cli.update.version · Pkg package.version', 'cli.update.version',
    ['Update CLI'], ['Update CLI cli.update.version', 'Skip version']);
  await press(detail, 'Update CLI cli.update.version');
  assert.deepEqual(store.asked, [cli]);
  store.report({ ...cliOnly, cli: { ...cliOnly.cli, update: { ...cliOnly.cli.update, version: '2.1.0' } } });
  check('CLI cli.installed.version → 2.1.0 · Pkg package.version', '2.1.0',
    ['Update CLI'], ['Update CLI 2.1.0', 'Skip version']);
  store.report(packageOnly);
  check(`${versions} → update.adapterVersion`, 'update.adapterVersion',
    ['Update package'], ['Update package update.adapterVersion', 'Skip version']);
  const newer = { ...packageOnly, update: { ...packageOnly.update, adapterVersion: 'newer' } };
  store.report(newer);
  check(`${versions} → newer`, 'newer', ['Update package'], ['Update package newer', 'Skip version']);
  await press(list, 'Update package');
  assert.deepEqual(store.asked, [cli, pkg]);
  await press(detail, 'Skip version');
  const skip = ['agents.skipUpdate', id];
  assert.deepEqual(store.asked, [cli, pkg, skip]);
  store.report({ ...newer, updateSkipped: true });
  check(`${versions} → newer`, null, [], []);
  // With automatic checks off, only a manual offer on the detail page remains actionable.
  store.report({ ...newer, updateSkipped: true, updateChecksOff: true });
  check(`${versions} → newer`, null, [], ['Update package newer']);
  await press(detail, 'Update package newer');
  store.report({ ...cliOnly, updateSkipped: true });
  const cliVersions = 'CLI cli.installed.version → cli.update.version · Pkg package.version';
  check(cliVersions, null, [], []);
  store.report({ ...cliOnly, updateSkipped: true, updateChecksOff: true });
  check(cliVersions, null, [], ['Update CLI cli.update.version']);
  await press(detail, 'Update CLI cli.update.version');
  store.report({ ...packageOnly, update: null });
  check(versions, null, [], []);
  assert.deepEqual(store.asked, [cli, pkg, skip, pkg, cli]);
  assert.deepEqual(told, []);
});

test('the log keeps up with the computer, which sends its latest lines, and stays when the install ends', async () => {
  for (const [page, button] of LOGS) {
    const task = { ...sample.task, error: null, progress: ['one'] };
    const store = paired({ ...installed, task });
    const shown = show(page, store);
    await press(shown, button);
    const log = mountedComponent(shown, HarnessLogSheet);
    assert.ok(log, button);
    const logged = (status) => {
      store.report({ ...installed, ...status });
      assert.equal(mountedComponent(shown, HarnessLogSheet), log, `${button} must keep the open log`);
      return /Close (.*)$/.exec(textOn(log))[1];
    };
    assert.equal(logged({ task }), 'one Copy log Cancel task');
    assert.equal(logged({ task: { ...task, progress: ['one', 'two'] } }), 'one two Copy log Cancel task');
    const progress = ['two', 'three', 'three', 'four', 'five'];
    assert.equal(logged({ task: { ...task, progress } }), 'two three three four five Copy log Cancel task');
    // Done or cancelled, the task is gone. What it printed can still be read.
    assert.deepEqual(controls(log).map(c => c.label), ['Close', 'Copy log', 'Cancel task']);
    assert.equal(logged({ task: null }), 'two three three four five Copy log');
    assert.equal(log.task, undefined);
    assert.deepEqual(controls(log).map(c => c.label), ['Close', 'Copy log']);
    assert.equal(controls(shown).some(c => c.label === button), false);
    assert.deepEqual(store.asked, []);
    assert.equal(logged({ task: { ...task, progress, state: 'failed', error: 'No network.' } }),
      'No network. two three three four five Copy log Retry');
    // Kettu installs its own package as the agent's state, without a task, and drops the lines when it ends.
    const own = { state: 'installing', package: { ...sample.package, installed: false }, progress: ['fetching'] };
    assert.equal(logged(own), 'fetching Copy log Cancel task');
    const failure = { ...own, state: 'failed', detail: 'No network.', progress: [] };
    assert.equal(logged(failure), 'No network. fetching Copy log Retry');
    store.list({ ...installed, ...failure });
    textOn(shown);
    assert.equal(textOn(log).endsWith('No network. fetching Copy log Retry'), true);
    assert.equal(logged({ ...own, progress: [] }), 'Cancel task');
    assert.equal(logged(failure), 'No network. Retry');
    await press(log, 'Close');
    assert.equal(mountedComponent(shown, HarnessLogSheet), undefined);
    assert.deepEqual(store.asked, []);
  }
});

test('a failed install or update is run again the way it ran', async () => {
  const agentId = 'claude-code';
  for (const [kind, method, request, status = installed] of [
    ['install', 'brew', ['agents.install', { agentId, method: 'brew' }]],
    ['update', 'brew', ['agents.updateCli', { agentId }]],
    ['update', null, ['agents.update', { agentId }]],
    ['update', 'npm', ['agents.updateCli', { agentId }], tooOld],
  ]) {
    for (const [page, button] of LOGS) {
      const store = paired({ ...status, task: { ...sample.task, kind, method, state: 'failed' } });
      const shown = show(page, store);
      await press(shown, button);
      const log = mountedComponent(shown, HarnessLogSheet);
      await press(log, 'Retry');
      assert.deepEqual(store.asked, [request]);
    }
  }
});

test('a refused retry says why on the log it was pressed on', async () => {
  const failed = { ...await claudeCode(CURL), task: { kind: 'install', state: 'failed', error: 'No network.' } };
  for (const [page, button] of LOGS) {
    const store = paired(failed, refusal);
    const shown = show(page, store);
    await press(shown, button);
    const log = mountedComponent(shown, HarnessLogSheet);
    await press(log, 'Retry');
    assert.deepEqual([store.asked.length, told], [1, [REASON]]);
    assert.ok(textOn(log).includes(`No network. ${REASON}`), textOn(log));
  }
});

test('a request on the agent page that is refused says why and leaves the page as it was', async () => {
  const status = { ...installed, canLogout: true, canUninstall: true, apiKey: { ...sample.apiKey, set: true } };
  for (const [method, ...labels] of [
    ['agents.refreshAccount', 'Refresh'],
    ['agents.logout', 'Sign out'],
    ['agents.clearApiKey', 'Clear key'],
    ['agents.skipUpdate', 'Skip version'],
    ['agents.uninstall', 'Uninstall', 'Uninstall'],
  ]) {
    for (const error of [refusal, undefined]) {
      const store = paired(method === 'agents.uninstall' ? { ...status, registered: false } : status, error);
      const page = show(HostAgentDetailPage, store);
      const before = textOn(page);
      for (const label of labels) await press(page, label);
      assert.deepEqual([store.asked.map(([asked]) => asked), told], [[method], error ? [REASON] : []], method);
      assert.equal(textOn(page), before, method);
    }
  }
});

test('a refused cancel says why on the log it was pressed on', async () => {
  const running = { ...installed, task: { ...sample.task, error: null, progress: ['one'] } };
  for (const [page, button] of LOGS) {
    for (const error of [refusal, undefined]) {
      const store = paired(running, error);
      const shown = show(page, store);
      await press(shown, button);
      const log = mountedComponent(shown, HarnessLogSheet);
      await press(log, 'Cancel task');
      assert.deepEqual([store.asked.map(([asked]) => asked), told], [['agents.cancelTask'], error ? [REASON] : []]);
      assert.equal(/Close (.*)$/.exec(textOn(log))[1], `one ${error ? `${REASON} ` : ''}Copy log Cancel task`);
    }
  }
});

test('reloading the shell PATH says why when it is refused', async () => {
  const unavailable = new HostCallError('unavailable', 'unavailable');
  for (const [language, label, lead, reason, done] of [
    ['en', 'Reload shell PATH', 'Could not reload environment. ', 'This computer is temporarily unavailable. Try again in a moment.', 'Done'],
    ['zh-CN', '重载 Shell PATH', '未能重新加载环境。', '这台电脑暂时无法处理这个请求，请稍后再试。', '完成'],
  ]) {
    for (const [error, words] of [[refusal, lead + REASON], [unavailable, lead + reason], [undefined, done]]) {
      const store = paired(installed, error);
      const page = open(HostHarnessesPage, { store, hostId: 'mac', palette: {}, strings: { language } });
      await press(page, label);
      assert.deepEqual(told, [words]);
      const reload = ['agents.reloadEnvironment', undefined];
      assert.deepEqual(store.asked, error ? [reload] : [reload, ['agents.check', {}]]);
      assert.equal(page.reloadingEnv, false);
    }
  }
});

// The system draws its own close button over the top right corner of a sheet unless it is told not to.
test('only a sheet that leaves room for it has the close button of the system', () => {
  const sheets = sheetsIn();
  const roomy = [
    'pages/GlobalSearchPage.ets Detail',
    'pages/HostsView.ets HostDetailSheet',
    'yuyu/parity/YuyuThemeAdjustment.ets Options', // Heading reserves 40 vp on its right.
  ];
  assert.deepEqual(sheets.filter(({ options }) => !/showClose: false\b/.test(options))
    .map(({ file, content }) => `${file} ${content}`).sort(), roomy);

  // Draw each replacement through its owner's builder. Press the sheet's actual control and
  // check the very flag bound to that sheet, without starting the enclosing page's services.
  const scope = { ...parts, usageText, util: { generateRandomUUID: () => 'test' } };
  for (const file of [
    'theme/McpStrings.ets', 'theme/ProjectStrings.ets', 'components/McpImportSheet.ets',
    'components/ProjectIconPickerSheet.ets', 'components/YuyuControls.ets', 'components/UsageLimitsResetSheet.ets',
  ]) Object.assign(scope, load(file, scope));
  const card = { key: 'plan', name: 'Plan', limits: [], places: [],
    resets: { connected: true, each: [{ id: 'credit', until: null }] } };
  const store = {
    activeSummary: { hostId: 'mac' }, textSizeIndex: 2, hostById() {}, isHostConnected: () => true,
    hostPairingKey: () => 'first',
    onHostEvent: () => () => {}, usageLimits: { cards: [card] },
  };
  const server = { id: 'test', title: 'Example', spec: { type: 'http', url: 'https://example.invalid',
    oauthFlow: 'browser', headers: [{ name: 'Example', input: true }], env: [] } };
  const dismiss = (file, builder, flag, label, props, condition = `$$this.${flag}`) => {
    const bindings = sheets.filter(sheet => sheet.file === file && sheet.content === builder &&
      sheet.options.startsWith(`.bindSheet(${condition},`));
    assert.equal(bindings.length, 1, `${file} ${condition}`);
    assert.match(bindings[0].options, /showClose: false\b/);
    const name = file.split('/').at(-1).split('.')[0];
    const proto = load(file, scope)[name].struct.prototype;
    const owner = Object.assign(Object.create(proto), {
      build: proto[builder], store, strings: { language: 'en' }, palette: {},
      [flag]: true, ...props,
    });
    const buttons = controls(owner).filter(control => control.label === label);
    assert.equal(buttons.length, 1, `${file} ${builder} ${label}`);
    assert.equal(owner[flag], true);
    buttons[0].press();
    assert.equal(owner[flag], false, `${file} ${builder}`);
  };
  dismiss('components/ContextSheet.ets', 'McpConnectSheetBuilder', 'connectSheetOpen', 'Cancel',
    { connectServerId: 'test', connectServerName: 'Example', connectFlow: 'browser' });
  dismiss('pages/HostViewPage.ets', 'IconPickerModal', 'showIconPicker', 'close',
    { hostId: 'mac', iconPickerProject: { path: '/test', name: 'Test', icon: { kind: 'emoji', value: '🌱' } } });
  dismiss('pages/McpServerPage.ets', 'ConnectSheetBuilder', 'connectSheetOpen', 'Cancel',
    { hostId: 'mac', server, serverId: 'test' });
  dismiss('pages/McpServerPage.ets', 'KeysSheetBuilder', 'keysSheetOpen', 'Cancel',
    { hostId: 'mac', server, configuredKeys: [], heldKeys: [] });
  for (const accountOpen of [true, false]) {
    const condition = `this.resetOpen && ${accountOpen ? '' : '!'}this.accountOpen`;
    for (const [resetKey, label] of [['plan', 'Cancel'], ['gone', 'Close']]) {
      dismiss('pages/UsageTabView.ets', 'Reset', 'resetOpen', label,
        { accountOpen, resetKey, originHost: '', originAgent: '' }, condition);
    }
  }
});

test('does not mark a wrongProgram CLI override as cliInstalled in LiveSessions', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const req = wire.listAgents();
  const update = wire.receive({
    type: 'response',
    id: req.id,
    result: [
      {
        id: 'pi',
        name: 'Pi',
        harnessId: 'pi',
        harnessName: 'Pi',
        state: 'not-installed',
        cli: {
          command: 'pi',
          installed: {
            path: '/opt/other/bin/pi',
            version: null,
            variable: null,
            problem: { kind: 'failed', reason: "Unknown option '--mode'", wrongProgram: true },
          },
          method: null,
          update: null,
        },
        installMethods: [],
      },
      {
        id: 'codex',
        name: 'Codex',
        harnessId: 'codex',
        harnessName: 'Codex',
        state: 'not-installed',
        cli: {
          command: 'codex',
          installed: {
            path: '/usr/local/bin/codex',
            version: '0.100.0',
            variable: null,
            problem: { kind: 'too-old', minimum: '0.166.0' },
          },
          method: 'npm',
          update: null,
        },
        installMethods: [],
      },
    ],
  });
  const byId = new Map((update?.allAgents ?? []).map((a) => [a.id, a]));
  assert.equal(byId.get('pi')?.cliInstalled, false);
  assert.equal(byId.get('pi')?.hasInstallMethods, false);
  assert.equal(byId.get('codex')?.cliInstalled, true);
  assert.equal(byId.get('codex')?.cliTooOld, true);
});

test('only a regular new session offers No project', async () => {
  const store = paired(installed);
  const page = open(NewSessionPage, { store, palette: {}, strings: { language: 'en' } });
  const resume = [];
  store.newDraftKey = id => id;
  const payload = kit.normalizeIncomingShareRecords('incoming', 1, [{ content: 'hello' }]);
  const share = { owner: 'first', payload, note: '', newSession: true, hostId: 'mac', projectPath: '/x' };
  store.shareTarget = (id, hostId, path) =>
    id === payload.id && hostId === share.hostId && path === share.projectPath ? share : undefined;
  Object.assign(page, {
    initialHostId: share.hostId, initialProjectPath: share.projectPath,
    hosts: [{ id: 'mac' }], hostId: 'mac', projects: [{ path: '/x', name: 'x' }], projectPath: '/x',
    showProjectSheet: true, onResumeShare: (...args) => resume.push(args),
  });
  for (const shareId of ['incoming', '']) {
    page.shareId = shareId;
    textOn(page);
    assert.equal(textOn(open(NewSessionProjectSheet, projectsMenu)).includes('No project'), !shareId);
    assert.equal(composer.allowNoProject, !shareId);
  }
  page.shareId = 'incoming';
  await page.chooseProject(null);
  assert.deepEqual(resume, []);
  await page.chooseProject('/y');
  assert.deepEqual(resume, [['incoming', 'mac', '/y']]);
});

test('New session orders pinned projects before recents, including when searching', () => {
  const store = paired(installed);
  const page = open(NewSessionPage, { store, palette: {}, strings: { language: 'en' } });
  const projects = ['second', 'older', 'first', 'recent'].map((name, index) =>
    ({ name, path: '/' + name, lastOpenedAt: index, pinnedAt: index % 2 === 0 ? index + 1 : undefined }));
  store.noProjectByHost.mac = { pinnedProjectOrder: ['/first', '/second'] };
  Object.assign(page, { hosts: [{ id: 'mac' }], hostId: 'mac', projects, showProjectSheet: true });
  textOn(page);
  const sheet = open(NewSessionProjectSheet, projectsMenu);
  const names = () => sheet.shownProjects().map((project) => project.name).join(',');
  assert.equal(names(), 'first,second,recent,older');
  sheet.query = 'e';
  assert.equal(names(), 'second,recent,older');
  assert.deepEqual(composer.projectsList, projectsMenu.projects);
});

test('New session orders accounts within install groups as each computer reports its settings', () => {
  const store = paired(installed);
  store.hostRichAgentsByHost = {};
  const page = open(NewSessionPage, { store, palette: {}, strings: { language: 'en' } });
  const agents = ['pi', 'codex', 'codex~work', 'cline'].map((id) => ({ id, name: id }));
  store.allAgentsByHost.mac = ['amp', 'gemini'].map((id) => ({ id, name: id, state: 'not-installed' }));
  Object.assign(page, { hosts: [{ id: 'mac' }, { id: 'pc' }], hostId: 'mac', agents, showAgentSheet: true });
  const ids = () => {
    textOn(page);
    const sheet = open(NewSessionAgentSheet, menu);
    return [...sheet.readyRows(), ...sheet.notInstalledRows()].map((row) => row.id).join(',');
  };
  assert.equal(ids(), 'pi,codex,codex~work,cline,amp,gemini');
  store.hostSettingsByHost.mac = parseHostSettings({ general: {}, agentOrder: ['gemini', 'codex~work', 'codex', 'codex~work'] });
  assert.equal(ids(), 'codex~work,codex,pi,cline,gemini,amp');
  assert.deepEqual(composer.agents.map((agent) => agent.id), ['codex~work', 'codex', 'pi', 'cline']);
  store.hostSettingsByHost.pc = parseHostSettings({ general: {}, agentOrder: ['cline'] });
  page.hostId = 'pc';
  assert.equal(ids(), 'cline,pi,codex,codex~work');
  assert.equal(page.agents[0].id, 'pi');
});

test('an agent status received during an agents.list read wins on the detail page', () => {
  const client = new LiveSessions('mac', 'Studio Mac');
  const before = { id: 'codex', name: 'Desk', state: 'ready', subscription: { renews: false } };
  const request = client.listAgents();
  const stopped = { ...before, subscription: { renews: true, stopped: { at: 1234 } } };
  client.receive({ type: 'agent.status', status: stopped });
  const late = client.receive({ type: 'response', id: request.id, ok: true, result: [before] });
  assert.equal(late.richAgents[0].subscription.stoppedAt, 1234);
  assert.equal(late.allAgents[0].subscriptionStopped, true);
  const next = client.listAgents();
  client.receive({ type: 'agent.status', status: before });
  assert.equal(client.receive({ type: 'response', id: next.id, ok: true, result: [stopped] })
    .richAgents[0].subscription.stoppedAt, undefined);
});

function subscriptionPage(status, extra = {}) {
  const store = paired(status);
  const calls = [];
  Object.assign(store, {
    hostById: () => ({ name: 'Studio Mac' }), usageLimitHosts: [], usageLimits: { cards: [] },
    ensureOverviewUsageLimits() {},
    refreshUsageLimit: async (...args) => calls.push(args),
    offersCodexDeviceSignInFor: () => status.id === 'codex',
  });
  const Page = load('pages/HostAgentDetailPage.ets', { ...parts, SUBSCRIPTION_DATES: true }).HostAgentDetailPage;
  const page = open(Page, { store, hostId: 'mac', agentId: status.id, palette: {}, strings: { language: 'en' }, ...extra });
  return { store, page, calls };
}

test('agent dates precede settings, follow live stops and recovery, and never replace login refresh', async () => {
  const status = { id: 'claude-code', name: 'Studio', state: 'ready', supportsLogout: false, isDefault: false,
    subscription: { renews: false } };
  const { store, page, calls } = subscriptionPage(status);
  assert.match(textOn(page), /Enabled.*Account.*No expiry date yet.*Display name.*Badge color.*Program Save/);
  const { page: localized } = subscriptionPage(status, { strings: { language: 'zh-CN' } });
  assert.match(textOn(localized), /启用.*账号.*还没有到期日.*显示名称.*标识颜色.*程序 保存/);
  const path = all(page, 'TextInput').at(-1);
  assert.equal(path.enabled[0], true);
  path.onChange[0]('/example/agent');
  assert.equal(page.binaryDraft, '/example/agent');
  assert.equal(page.binaryTouched, true);
  const { page: noProgram } = subscriptionPage({ ...status, program: null });
  assert.doesNotMatch(textOn(noProgram), /Program Save/);
  assert.equal(all(noProgram, 'TextInput').length, all(page, 'TextInput').length - 1);
  const stopped = { ...status, subscription: { renews: true, stopped: { at: 1234 }, routines: 2 } };
  store.report(stopped);
  assert.match(textOn(page), /Stopped .*payment failed.*Check again.*Open website.*Already stopped.*2 routines/);
  assert.doesNotMatch(textOn(page), /0 Bots/);
  await press(page, 'Check again');
  assert.deepEqual(calls, [['mac', 'claude-code']]);
  controls(page).find(c => c.label.endsWith('Choose another account chevron-right')).press();
  assert.match(textOn(page), /Studio Mac/);
  assert.deepEqual(store.asked, []);
  store.report({ ...status, subscription: { renews: false, date: { day: '2030-10-20', source: 'user' } } });
  assert.match(textOn(page), /Oct 20.*Entered by you/);
  assert.doesNotMatch(textOn(page), /Stopped |Already stopped|Choose another account/);
  store.report({ ...status, subscription: undefined });
  assert.doesNotMatch(textOn(page), /Set date|Renews automatically/);
  const off = load('pages/HostAgentDetailPage.ets', { ...parts, SUBSCRIPTION_DATES: false });
  assert.doesNotMatch(textOn(show(off.HostAgentDetailPage, paired(stopped))), /Stopped |Open website/);
});

test('only a supported device sign-in offers a phone login after expiry', async () => {
  const status = { id: 'claude-code', name: 'Studio', state: 'ready', credentialExpired: true };
  const { page, store } = subscriptionPage(status);
  assert.match(textOn(page), /Sign in again on Studio Mac/);
  assert.doesNotMatch(textOn(page), /device code/);
  store.report({ ...status, credentialExpired: false, signIn: 'required' });
  assert.doesNotMatch(textOn(page), /expired/i);
  const codex = subscriptionPage({ ...status, id: 'codex', signIn: 'expired' }).page;
  assert.match(textOn(codex), /expired.*device code/);
  await press(codex, 'Sign in with a device code');
  assert.equal(codex.showCodexSignInSheet, true);
});

test('changing accounts is an explicit choice and excludes the stopped account and other stopped agents', async () => {
  const status = { id: 'claude-code', name: 'Studio', state: 'ready', signIn: 'signed-in',
    subscription: { renews: true, stopped: { at: 1234 } }, account: { id: 'team', email: 'mail@example.invalid' } };
  const picked = [];
  const { page, store } = subscriptionPage(status, { onOpenAgent: id => picked.push(id) });
  const available = { ...status, id: 'claude-code~other', name: 'Other', subscription: { renews: true },
    account: { id: 'other', email: 'mail@example.invalid' } };
  store.hostRichAgentsByHost.mac.push(...[available, { ...available, id: 'claude-code~same', name: 'Same',
    account: status.account }, { ...status, id: 'claude-code~off', name: 'Off' }].map(parseRichAgentStatus));
  assert.doesNotMatch(textOn(page), /View Other/);
  controls(page).find(c => c.label.endsWith('Choose another account chevron-right')).press();
  assert.deepEqual(picked, []);
  assert.doesNotMatch(textOn(page), /View Same|View Off/);
  await press(page, 'View Other');
  assert.deepEqual(picked, ['claude-code~other']);
  assert.deepEqual(store.asked, []);
});

test('the limits link passes only the original computer and agent', async () => {
  const calls = [];
  const { page } = subscriptionPage({ id: 'claude-code~team', name: 'Studio', state: 'ready',
    account: { email: 'example@example.invalid' }, subscription: { renews: true } },
    { onOpenLimits: (...ids) => calls.push(ids) });
  await press(page, 'View limits for this account chevron-right');
  assert.deepEqual(calls, [['mac', 'claude-code~team']]);
});

test('account actions stay separate from viewing and uninstall in both layouts', async () => {
  for (const dates of [false, true]) {
    const row = { id: 'codex', name: 'Work', state: 'ready', isDefault: true, supportsUninstall: true,
      account: { id: 'opaque', label: 'Work', email: 'long-account-only-for-testing@example.invalid' } };
    const store = paired(row);
    let alert;
    const changes = [];
    Object.assign(store, {
      hostById: () => ({ name: 'Studio' }),
      hostSettingsByHost: { mac: parseHostSettings({ general: { defaultAgent: null }, disabledAgents: [] }) },
      configuredStartAgentId: () => '', canSetHostDefaultAgent: () => true,
      hostAccountGuard: (_, __, open) => open,
      setHostDefaultAgent: (host, id) => changes.push([host, id]),
      removeHostAgent: (host, id) => changes.push(['remove', host, id]),
    });
    const Page = load('pages/HostAgentDetailPage.ets', { ...parts, SUBSCRIPTION_DATES: dates }).HostAgentDetailPage;
    const page = open(Page, { store, hostId: 'mac', agentId: 'codex', palette: {}, strings: { language: 'en' },
      getUIContext: () => ({ showAlertDialog: options => { alert = options; } }) });
    const action = label => controls(page).find(button => button.label === label);
    assert.equal(action('Uninstall'), undefined);
    assert.deepEqual(changes, []);
    action('Set as default for new sessions').press();
    await new Promise(setImmediate);
    assert.deepEqual(changes, [['mac', 'codex']]);
    const remove = () => action('Remove from this computer').press();
    remove();
    assert.match(alert.title + alert.message, /Studio/);
    assert.match(alert.title + alert.message, /codex/);
    assert.match(alert.message, /running sessions/i);
    alert.primaryButton.action();
    remove();
    page.hostId = 'pc';
    alert.secondaryButton.action();
    assert.equal(changes.length, 1);
    page.hostId = 'mac';
    remove();
    alert.secondaryButton.action();
    alert.secondaryButton.action();
    assert.deepEqual(changes.at(-1), ['remove', 'mac', 'codex']);
    assert.equal(changes.length, 2);
  }
});

test('turning off even an idle account requires a current confirmation', async () => {
  const { AgentSwitch } = load('components/AgentSettingsControls.ets', parts);
  let alert;
  const changes = [];
  const store = paired({ id: 'codex', name: 'Work', state: 'ready' });
  Object.assign(store, {
    hostById: () => ({ name: 'Studio' }), hostAccountGuard: (_, __, open) => open,
    hostSettingsByHost: { mac: parseHostSettings({ general: {}, disabledAgents: [] }) },
    setHostAgentEnabled: (host, id, enabled) => changes.push([host, id, enabled]),
  });
  const toggle = open(AgentSwitch, { store, hostId: 'mac', agentId: 'codex', on: true, agentName: 'Work',
    language: 'zh-CN', palette: {}, getUIContext: () => ({ showAlertDialog: options => { alert = options; } }) });
  toggle.choose(false);
  assert.deepEqual(changes, []);
  assert.match(alert.title + alert.message, /Studio/);
  alert.primaryButton.action();
  toggle.choose(false);
  toggle.agentId = 'different';
  alert.secondaryButton.action();
  assert.deepEqual(changes, []);
  toggle.agentId = 'codex';
  toggle.choose(false);
  alert.secondaryButton.action();
  assert.deepEqual(changes, [['mac', 'codex', false]]);
});

test('HostHarnessesPage shows Can’t run and localized detail for wrongProgram and failed agents', () => {
  const wrongRaw = {
    id: 'pi',
    name: 'Pi',
    harnessId: 'pi',
    harnessName: 'Pi',
    state: 'not-installed',
    uninstalled: false,
    detail: '/opt/other/bin/pi is another program, not Pi. Choose another path, or install Pi.',
    detailTemplate: { key: 'detect.cliWrongProgram', params: { agent: 'Pi', path: '/opt/other/bin/pi' } },
    cli: {
      command: 'pi',
      installed: {
        path: '/opt/other/bin/pi',
        version: null,
        problem: { kind: 'failed', reason: "Unknown option '--mode'", wrongProgram: true },
      },
      method: null,
      update: null,
    },
    installMethods: [{ id: 'npm', label: 'npm', available: true, recommended: true }],
  };
  const missingRaw = {
    id: 'pi',
    name: 'Pi',
    harnessId: 'pi',
    harnessName: 'Pi',
    state: 'not-installed',
    uninstalled: false,
    installMethods: [{ id: 'npm', label: 'npm', available: true, recommended: true }],
  };
  const failedRaw = {
    id: 'codex',
    name: 'Codex',
    harnessId: 'codex',
    harnessName: 'Codex',
    state: 'failed',
    detail: 'Binary crashed during probe',
    installMethods: [],
  };

  const parsedWrong = parseRichAgentStatus(wrongRaw);
  assert.equal(parsedWrong?.broken, true);
  assert.equal(parsedWrong?.wrongProgram, true);
  assert.equal(parsedWrong?.installed, false);
  assert.equal(parsedWrong?.supportsUninstall, false);
  assert.equal(
    kit.agentProblemDetail(parsedWrong, 'en'),
    '/opt/other/bin/pi is another program, not Pi. Choose another path, or install Pi.',
  );
  assert.equal(
    kit.agentProblemDetail(parsedWrong, 'zh-CN'),
    '/opt/other/bin/pi 不是 Pi，是别的程序。请换一个路径，或安装 Pi。',
  );

  const parsedFailed = parseRichAgentStatus(failedRaw);
  assert.equal(parsedFailed?.detail, 'Binary crashed during probe');

  const palette = {
    ink: '#111', ink2: '#444', ink3: '#777', card: '#fff', line: '#ddd', subtle: '#eee',
    control: '#06f', controlTint: '#def', onFill: '#fff', success: '#090',
    dangerStrong: '#c00', dangerTint: '#fee',
  };
  const { HostHarnessesPage } = load('pages/HostHarnessesPage.ets', parts);
  const store = {
    textSizeIndex: 2,
    hostAdminRevision: 0,
    hostById: () => ({ id: 'h1', name: 'Mac', platform: 'macos' }),
    hostRichAgentsByHost: { h1: [parseRichAgentStatus(missingRaw)] },
    hostEnvironmentByHost: {},
    refreshHostEnvironment: async () => {},
    refreshHostAgents: async () => {},
    reloadHostEnvironment: async () => {},
    installHostAgentMethod: async () => {},
    updateHostAgent: async () => {},
    reinstallHostAgent: async () => {},
  };
  const page = open(HostHarnessesPage, { store, hostId: 'h1', palette, isDark: false, strings: { language: 'en' }, onBack: () => {} });
  assert.ok(textOn(page).includes('Not installed'));
  assert.ok(!textOn(page).includes('Can’t run'));

  // Transition to wrongProgram on the same card: cardKey must rebuild and show red badge + detail, never Not installed.
  store.hostRichAgentsByHost = { h1: [parsedWrong] }; store.hostAdminRevision++;
  const enText = textOn(page);
  assert.ok(!enText.includes('Not installed'), enText);
  assert.ok(enText.includes('Can’t run'), enText);
  assert.ok(enText.includes('/opt/other/bin/pi is another program, not Pi.'), enText);
  assert.ok(controls(page).some(c => c.label === 'Install'));
  const badge = textNodes(page).find(n => n.text === 'Can’t run');
  assert.equal(badge?.set.fontColor?.[0], palette.dangerStrong);
  assert.equal(badge?.set.backgroundColor?.[0], palette.dangerTint);
  const detailNode = textNodes(page).find(n => n.text.includes('/opt/other/bin/pi'));
  assert.equal(detailNode?.set.fontColor?.[0], palette.dangerStrong);

  // Switching to Chinese updates both badge and localized template detail.
  page.strings = { language: 'zh-CN' };
  const zhText = textOn(page);
  assert.ok(!zhText.includes('未安装'), zhText);
  assert.ok(!zhText.includes('is another program'), zhText);
  assert.ok(zhText.includes('无法运行'), zhText);
  assert.ok(zhText.includes('/opt/other/bin/pi 不是 Pi，是别的程序。'), zhText);

  // Plain failed state with raw detail also shows Can't run + raw detail.
  store.hostRichAgentsByHost = { h1: [parsedFailed] }; store.hostAdminRevision++;
  const failedZh = textOn(page);
  assert.ok(failedZh.includes('无法运行'), failedZh);
  assert.ok(failedZh.includes('Binary crashed during probe'), failedZh);
});
