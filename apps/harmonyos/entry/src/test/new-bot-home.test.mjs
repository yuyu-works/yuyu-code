import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { homeComputerSwitchedText } from '../main/ets/yuyu/YuyuNewBotText.ts';

const palette = {
  ink: '#111111',
  ink2: '#333333',
  ink3: '#666666',
  faint: '#999999',
  card: '#ffffff',
  desk: '#f5f5f5',
  subtle: '#f0f0f0',
  line: '#dddddd',
  lineSubtle: '#eeeeee',
  control: '#0066ff',
  controlTint: '#e6f0ff',
  primaryInk: '#0055dd',
  primaryBg: '#e6f0ff',
  danger: '#cc2222',
  dangerStrong: '#aa1111',
  dangerTint: '#ffeeee',
  att: '#d97706',
  attTint: '#fff7ed',
  attRing: '#fed7aa',
};

function makeStore(hosts, agentsByHost) {
  const connected = new Set(hosts.filter((h) => h.online).map((h) => h.id));
  return {
    hosts: hosts.map((h) => ({ id: h.id, name: h.name, platform: h.platform ?? 'darwin' })),
    hostAgentsByHost: { ...agentsByHost },
    agentOptionsByHost: {},
    botTargetsByHost: {},
    sshServersByHost: {},
    textSizeIndex: 1,
    reduceMotion: true,
    rev: 0,
    isHostConnected(id) {
      return connected.has(id);
    },
    hostById(id) {
      return this.hosts.find((h) => h.id === id);
    },
    defaultStartAgentForHost(hostId) {
      return (this.hostAgentsByHost[hostId] ?? [])[0];
    },
    agentNameForHost(hostId, agentId) {
      const list = this.hostAgentsByHost[hostId] ?? [];
      return list.find((a) => a.id === agentId)?.name ?? agentId;
    },
    hostSupportsPersonalAgent() {
      return false;
    },
    async refreshAgentOptions() {},
    async refreshBotTargets() {},
    sshServersForHost(hostId) {
      return this.sshServersByHost[hostId] ?? [];
    },
    setOnline(id, isOnline) {
      if (isOnline) connected.add(id);
      else connected.delete(id);
      this.rev += 1;
    },
    setHosts(nextHosts) {
      this.hosts = nextHosts.map((h) => ({ id: h.id, name: h.name, platform: h.platform ?? 'darwin' }));
      connected.clear();
      for (const h of nextHosts) {
        if (h.online) connected.add(h.id);
      }
      this.rev += 1;
    },
    setAgents(hostId, agents) {
      this.hostAgentsByHost = { ...this.hostAgentsByHost, [hostId]: agents };
      this.rev += 1;
    },
    showToast() {},
  };
}

function loadNewBotPage(extraParts = {}) {
  const botV2 = {
    agentDefault: 'Agent default',
    templatesBackLabel: 'Templates',
    livesOn: 'Home computer',
    startBlankAction: 'Start blank',
    homeComputerLabel: 'Home computer',
    agentLabel: 'Agent',
    modelLabel: 'Model',
    effortLabel: 'Effort',
    resources: 'Resources',
    addAction: 'Add',
    newBotResourcesOptional: 'Optional',
    alwaysAllowedBadge: 'Always allow',
    roleMarkdownPlaceholder: 'Role...',
    wholeComputer: 'Whole computer',
    fullAccessConfirmTitle: 'Grant full access?',
    fullAccessConfirmBody: 'Full access body',
    cancel: 'Cancel',
    grantFullAccessAction: 'Grant full access',
  };
  const botS = {
    newBot: 'New Bot',
    createAction: 'Create',
    startFromTemplate: 'Start from template',
    namePlaceholder: 'Name',
    oneLineRolePlaceholder: 'Summary',
  };
  return load('pages/NewBotPage.ets', {
    ...kit,
    homeComputerSwitchedText,
    botStrings: () => botS,
    botExampleDescription: (id) => `desc-${id}`,
    botExampleRoleMarkdown: (id) => `role-${id}`,
    botExampleTitle: (id) => `title-${id}`,
    botV2Strings: () => botV2,
    deriveBotHandle: (s) => s.toLowerCase(),
    grantLevelShort: (lvl) => lvl,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (size) => size,
    botActionErrorWords: () => 'failed',
    personalAgentCopy: () => ({ personalSetupSetPersonalFailed: 'failed', jobActionFailed: 'failed' }),
    BOTTOM_INSET_KEY: 'bottomInset',
    ...extraParts,
  });
}

test('HarmonyOS NewBotPage keeps chosen computer when another joins/leaves, reselects with notice when chosen computer disappears, and stabilizes agentId', () => {
  const { NewBotPage } = loadNewBotPage();
  const store = makeStore(
    [
      { id: 'host-a', name: 'Office Mac', online: true },
      { id: 'host-b', name: 'Linux Box', online: true },
    ],
    {
      'host-a': [
        { id: 'claude-code', name: 'Claude Code' },
        { id: 'codex', name: 'Codex' },
      ],
      'host-b': [
        { id: 'claude-code', name: 'Claude Code' },
        { id: 'codex', name: 'Codex' },
      ],
    },
  );

  const page = open(NewBotPage, {
    store,
    initialHostId: 'host-a',
    prefill: null,
    setAsPersonal: false,
    palette,
    strings: { language: 'zh-CN' },
    isDark: false,
    topInset: 0,
    bottomInset: 0,
    onBack: () => {},
    onCreated: () => {},
    getUIContext: () => ({ showAlertDialog() {} }),
  });

  // Go to form, pick Linux Box via HostMenu, pick Codex via AgentMenu.
  page.step = 'form';
  controls(page).find((c) => c.label.includes('Linux Box')).press();
  controls(page).find((c) => c.label.includes('Codex')).press();
  assert.equal(page.hostId, 'host-b');
  assert.equal(page.agentId, 'codex');

  // Computer C comes online and another agent appears on B: chosen host B and agent codex stay put!
  store.setHosts([
    { id: 'host-a', name: 'Office Mac', online: true },
    { id: 'host-b', name: 'Linux Box', online: true },
    { id: 'host-c', name: 'Mac mini', online: true },
  ]);
  store.setAgents('host-b', [
    { id: 'claude-code', name: 'Claude Code' },
    { id: 'codex', name: 'Codex' },
    { id: 'gemini', name: 'Gemini' },
  ]);
  textOn(page);
  assert.equal(page.hostId, 'host-b');
  assert.equal(page.agentId, 'codex');

  // Now B goes offline while A and C are online: page must reselect to an online host and show explicit notice naming both.
  store.setOnline('host-b', false);
  const shown = textOn(page);
  assert.notEqual(page.hostId, 'host-b', 'should reselect when chosen computer goes offline');
  assert.equal(store.isHostConnected(page.hostId), true);
  assert.match(shown, /Linux Box/, 'notice should name the computer that went away');
  assert.match(shown, /Office Mac/, 'notice should name the newly chosen computer');

  // If chosen agent disappears from current host's available agents, reselect to an available agent.
  store.setAgents(page.hostId, [{ id: 'claude-code', name: 'Claude Code' }]);
  textOn(page);
  assert.equal(page.agentId, 'claude-code');
});
