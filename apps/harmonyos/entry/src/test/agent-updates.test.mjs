import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textNodes } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';
import { harnessesToAddTo, parseRichAgentStatus } from '../main/ets/state/HostAgentsProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { yuyuAgentText } from '../main/ets/yuyu/YuyuAgentText.ts';

/** An agent as `agents.list` sends it, up to date, with the program its user installed. */
const claude = {
  id: 'claude-code', name: 'Claude Code', harnessId: 'claude-code', harnessName: 'Claude Code', isDefault: true,
  state: 'ready', version: '2.0.0', release: null,
  package: { name: '@example/claude-adapter', version: '0.9.0', installed: true },
  cli: { command: 'claude', installed: { path: '/opt/bin/claude', version: '2.0.0' }, method: 'npm', update: null },
  update: null, updateCheckedAt: 1, updateSkipped: false, task: null, installMethods: [],
};
const cliUpdate = { ...claude, cli: { ...claude.cli, update: { version: '2.1.0', command: 'claude update' } } };
const packageUpdate = { ...claude, update: { adapterVersion: '1.0.0', cliVersion: null } };

const shown = (raw) => {
  const agent = parseRichAgentStatus(raw);
  return [agent.updateAvailable, agent.updateOnOwnPage, agent.updateRoute, agent.latestVersion];
};

test('an update the computer offers is shown with its version and what installs it', () => {
  assert.deepEqual(shown(cliUpdate), [true, true, 'cli', '2.1.0']);
  assert.deepEqual(shown(packageUpdate), [true, true, 'package', '1.0.0']);
  assert.deepEqual(shown({ ...cliUpdate, update: packageUpdate.update }), [true, true, 'cli', '2.1.0']);

  // A package that carries the agent is named by the agent's version, unless that stays the same.
  const own = { ...claude, cli: null };
  assert.deepEqual(shown({ ...own, update: { adapterVersion: '1.0.0', cliVersion: '2.1.0' } }), [true, true, 'package', '2.1.0']);
  assert.deepEqual(shown({ ...own, update: { adapterVersion: '1.0.0', cliVersion: '2.0.0' } }), [true, true, 'package', '1.0.0']);
  const release = { ...own, package: null, release: { version: '3.0.0', registry: true } };
  assert.deepEqual(shown({ ...release, update: { adapterVersion: '3.1.0', cliVersion: null } }), [true, true, 'package', '3.1.0']);
});

test('no update is shown for an agent that is up to date, or for a version that was skipped', () => {
  assert.deepEqual(shown(claude), [false, false, undefined, undefined]);
  for (const raw of [cliUpdate, packageUpdate]) {
    assert.deepEqual(shown({ ...raw, updateSkipped: true }).slice(0, 2), [false, false]);
  }
});

test('with the checks of the computer off, only the page of the agent shows what a check by hand found', () => {
  assert.deepEqual(shown({ ...cliUpdate, updateSkipped: true, updateChecksOff: true }).slice(0, 2), [false, true]);
  assert.deepEqual(shown({ ...claude, updateChecksOff: true }).slice(0, 2), [false, false]);
});

test('the version that runs and the output of a running update are read', () => {
  assert.equal(parseRichAgentStatus(claude).cli.version, '2.0.0');
  const task = { kind: 'update', state: 'running', command: 'claude update', method: 'npm', progress: ['Downloading'], error: null };
  const agent = parseRichAgentStatus({ ...cliUpdate, task });
  assert.deepEqual([agent.task.status, agent.task.lines], ['running', ['Downloading']]);
});

test('Update sends the request for the program it updates, and says why when it is refused', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const names = Object.keys(kit);
  // Only the methods run here matter; what the rest of the store imports is not needed.
  const method = /  async updateHostAgent\([\s\S]*?\n  \}\n/.exec(source)[0];
  const Store = new Function(...names, `return class { ${method} };`)(...names.map((name) => kit[name]));

  const sent = [];
  const toasts = [];
  let refused = false;
  let read = 0;
  const store = Object.assign(new Store(), {
    requireHostClient: () => ({
      wire: new LiveSessions('h1', 'Mac'),
      async call(request) {
        sent.push([request.method, request.params]);
        if (refused) throw new Error('No newer version');
      },
    }),
    hostRichAgents: () => [cliUpdate, { ...packageUpdate, id: 'codex' }].map(parseRichAgentStatus),
    refreshHostAgents: async () => { read++; },
    showToast: (message) => toasts.push(message),
  });
  await store.updateHostAgent('h1', 'claude-code');
  await store.updateHostAgent('h1', 'codex');
  assert.deepEqual(sent, [['agents.updateCli', { agentId: 'claude-code' }], ['agents.update', { agentId: 'codex' }]]);
  assert.deepEqual(toasts, []);

  refused = true;
  await store.updateHostAgent('h1', 'codex');
  assert.deepEqual(toasts, ['No newer version']);
  assert.equal(read, 3);
});

test('in the list of agents a long name is shortened, so that the badge does not cover the switch', () => {
  const { HostAgentsPage } = load('pages/HostAgentsPage.ets', {
    ...load('theme/HostAdminStrings.ets'), harnessesToAddTo, yuyuAgentText, scaledFont: (size) => size,
  });
  const name = 'A very long agent name '.repeat(12).trim();
  const agent = parseRichAgentStatus({ ...cliUpdate, name });
  const render = (item) => {
    const store = { hostRichAgentsByHost: { h1: [item] }, textSizeIndex: 2, async refreshHostAgents() {} };
    return textNodes(open(HostAgentsPage, { store, hostId: 'h1', palette: {}, strings: { language: 'en' } }));
  };
  const labels = render(agent);
  const title = labels.findIndex(({ text }) => text === name);
  assert.notEqual(title, -1);
  const { set } = labels[title];
  assert.deepEqual(set.maxLines, [1]);
  assert.deepEqual(set.textOverflow, [{ overflow: 'TextOverflow.Ellipsis' }]);
  assert.deepEqual(set.flexShrink, [1]);
  assert.equal(labels[title + 1].text, 'Update 2.1.0');
  for (const change of [{ installed: false }, { updateSkipped: true }, { updateAvailable: false }]) {
    const texts = render({ ...agent, ...change }).map(({ text }) => text);
    assert.ok(texts.includes(name));
    assert.ok(!texts.includes('Update 2.1.0'));
  }

  // The renderer flattens text nodes. Check the two labels share this exact full-width row.
  const page = blankComments(readFileSync(new URL('../main/ets/pages/HostAgentsPage.ets', import.meta.url), 'utf8'));
  const rows = [...page.matchAll(/\bRow\s*\([^()]*\)\s*(?=\{\s*Text\(\s*agent\.name\s*\))/g)];
  assert.equal(rows.length, 1);
  const start = rows[0].index + rows[0][0].length;
  const end = closing(page, start);
  const row = page.slice(start + 1, end).replace(/\s+/g, '');
  assert.match(row, /^Text\(agent\.name\)[^;]*;if\(this\.offersUpdate\(agent\)\)\{Text\([^;]*\.agentUpdateBadge\b[^;]*agent\.latestVersion\b[^;]*;\}$/);
  assert.match(page.slice(end + 1), /^\s*\.width\(\s*['"]100%['"]\s*\)\s*;/);
});
