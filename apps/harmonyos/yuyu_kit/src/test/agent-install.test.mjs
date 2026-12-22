// Installing and updating an agent from its pages. The ways to install it come from the host's own code, and
// each request goes through the check the host runs on it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { hostModule } from './host-source.mjs';
import { controls, load, open, textOn } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import * as settingsModel from '../../../entry/src/main/ets/state/AgentSettingsModel.ts';
import { parseRichAgentStatus } from '../../../entry/src/main/ets/state/HostAgentsProtocol.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { yuyuAgentText } from '../../../entry/src/main/ets/yuyu/YuyuAgentText.ts';
import { codexSignInText } from '../../../entry/src/main/ets/yuyu/YuyuCodexSignInText.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';

const { installPlans } = await hostModule('agent-host/binary-install.ts');
const { buildCatalog } = await hostModule('agent-host/catalog.ts');
const { createValidators } = await hostModule('agent-host/validate.ts');

const validators = createValidators('darwin');
const wire = new LiveSessions();

const told = [];
// The task log and the agent menu, as a page last drew them.
let log;
let menu;
const parts = {
  ...kit, ...settingsModel, codexSignInText, rpcFailureWords, yuyuAgentText,
  scaledFont: (size) => size, buildAgentDisplayRows: () => [], ATTACHMENT_COUNT: 0,
  AppStorage: { get() {}, setOrCreate: (_, toast) => told.push(toast.message) },
  setTimeout() {}, clearTimeout() {},
  NewSessionAgentSheet: (props) => { menu = props; },
};
for (const path of [
  'theme/HomeNewSessionStrings.ets', 'theme/HostAdminStrings.ets', 'theme/ProvidersThemesStrings.ets',
  'components/ToastOverlay.ets', 'components/AgentKeySheet.ets',
]) Object.assign(parts, load(path, parts));
const { HarnessLogSheet } = parts;
parts.HarnessLogSheet = (props) => { log = open(HarnessLogSheet, props); };
const { HostHarnessesPage } = load('pages/HostHarnessesPage.ets', parts);
const { HostAgentDetailPage } = load('pages/HostAgentDetailPage.ets', parts);
const { NewSessionPage } = load('pages/NewSessionPage.ets', parts);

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

/** The store of a phone paired with a Mac that has one agent. Given an error, every request ends in it. */
function paired(agent, error) {
  const asked = [];
  const ask = async ({ method, params }) => {
    asked.push([method, validators[method](params)]);
    if (error) throw error;
  };
  told.length = 0;
  return {
    asked,
    report(status) { this.hostRichAgentsByHost = { mac: [parseRichAgentStatus(status)] }; return this; },
    installHostAgent: (_, id) => ask(wire.installAgent(id)),
    installHostAgentMethod: (_, id, method) => ask(wire.installAgentMethod(id, method)),
    updateHostAgent: (_, id) => ask(wire.updateAgent(id)),
    updateHostAgentCli: (_, id) => ask(wire.updateAgentCli(id)),
    reinstallHostAgent: (_, id) => ask(wire.reinstallAgent(id)),
    async refreshHostAgents() {}, async refreshHostEnvironment() {},
    async fetchHostClaudeSettings() {}, async fetchHostAutoCompact() {},
    hostById() {}, hostSignal: () => 'connected', offersCodexDeviceSignInFor: () => false,
    hostEnvironmentByHost: {}, textSizeIndex: 2,
    // What the New session page reads besides.
    sessions: [], artifacts: [], newTiles: [], threads: {}, allAgentsByHost: {}, agentProvidersByHost: {},
    agentOptionsByHost: {}, newSessionText: () => '', newSessionDraftHost() {}, shouldShowStarPrompt: () => false,
    canUpload: () => false, workflowsForHost: () => [], defaultStartAgentForHost() {}, providersForHost: () => [],
  }.report(agent);
}

const show = (page, store) =>
  open(page, { store, hostId: 'mac', agentId: 'claude-code', palette: {}, strings: { language: 'en' } });

async function press(page, label) {
  controls(page).find((control) => control.label === label).press();
  await new Promise(setImmediate);
}

/** The ways to install that can be pressed, marked or not. */
const offered = (page, { installMethods }) => {
  const labels = controls(page).map((control) => control.label);
  return installMethods.filter(({ label }) => labels.some((shown) => shown.endsWith(label))).map(({ id }) => id);
};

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
  const installed = { ...missing, state: 'ready', cli: { command: 'claude', installed: '2.1.0' }, updateAvailable: true };
  for (const [page, agent, label, method] of [
    [HostHarnessesPage, missing, missing.installMethods[0].label, 'agents.install'],
    [HostHarnessesPage, missing, 'Install', 'agents.install'],
    [HostHarnessesPage, installed, 'Update package', 'agents.update'],
    [HostHarnessesPage, installed, 'Update CLI', 'agents.updateCli'],
    [HostHarnessesPage, installed, 'Reinstall', 'agents.reinstall'],
    [HostAgentDetailPage, missing, 'Install', 'agents.install'],
    [HostAgentDetailPage, installed, 'Update package', 'agents.update'],
  ]) {
    const store = paired(agent, refusal);
    await press(show(page, store), label);
    assert.deepEqual([store.asked[0]?.[0], told], [method, [REASON]], label);
  }

  await press(show(HostHarnessesPage, paired(missing, new Error('offline'))), 'Install');
  assert.deepEqual(told, ['Computer is offline. Try again once it reconnects.']);

  const store = paired(missing, refusal);
  const page = open(NewSessionPage, { store, palette: {}, strings: { language: 'en' } });
  Object.assign(page, { hosts: [{ id: 'mac', name: 'Mac', connection: 'online' }], hostId: 'mac', showAgentSheet: true });
  textOn(page);
  menu.onInstallAgent('claude-code');
  menu.onUpdateAgent('claude-code');
  await new Promise(setImmediate);
  assert.deepEqual([store.asked.map(([method]) => method), told], [['agents.install', 'agents.update'], [REASON, REASON]]);
});

test('a refused retry says why on the log it was pressed on', async () => {
  const failed = { ...await claudeCode(CURL), task: { kind: 'install', state: 'failed', error: 'No network.' } };
  for (const [page, button] of [
    [HostHarnessesPage, 'View install log'],
    [HostAgentDetailPage, 'View install log chevron-right'],
  ]) {
    const store = paired(failed, refusal);
    const shown = show(page, store);
    await press(shown, button);
    textOn(shown);
    await press(log, 'Retry');
    assert.deepEqual([store.asked.length, told], [1, [REASON]]);
    assert.ok(textOn(log).includes(`No network. ${REASON}`), textOn(log));
  }
});
