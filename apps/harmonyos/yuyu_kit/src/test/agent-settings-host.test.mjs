// An agent's settings, sent to the host's own code: each request here is judged by the module that
// answers it on the computer, and what this client reads back comes from that module too.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostModule } from './host-source.mjs';
import { AGENT_DOT_COLORS } from '../main/ets/model/HostAdminModels.ts';
import { ADDABLE_HARNESSES, compactRows, compactSteps, disabledAgentsWith, parseCompactInput } from '../../../entry/src/main/ets/state/AgentSettingsModel.ts';
import { encodeHostSettingsPatch, parseHostSettings } from '../../../entry/src/main/ets/state/HostAdminProtocol.ts';
import { parseClaudeSettings, parseRichAgentStatus } from '../../../entry/src/main/ets/state/HostAgentsProtocol.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { parseAutoCompactSettings } from '../../../entry/src/main/ets/state/SessionInfoModel.ts';

const { HostAdmin } = await hostModule('main/host-admin.ts');
const { SettingsStore } = await hostModule('main/settings.ts');
const { AgentFolders } = await hostModule('main/agent-folders.ts');
const { createValidators } = await hostModule('agent-host/validate.ts');
const { AGENT_COLORS } = await hostModule('shared/settings.ts');
const { MULTI_AGENT_HARNESSES } = await hostModule('shared/agents.ts');
const { readAutoCompact, writeAutoCompact } = await hostModule('agent-host/auto-compact/settings.ts');
const { readClaudeSettings, writeClaudeSetting } = await hostModule('agent-host/claude/user-settings.ts');

const validators = createValidators('darwin');
const wire = new LiveSessions();

/** A computer with its settings in a folder of its own, answering as it answers a paired phone. */
async function computer(t) {
  const home = await mkdtemp(join(tmpdir(), 'agent-settings-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const settings = await SettingsStore.load(home);
  const agentFolders = new AgentFolders(settings, join(home, 'agents'), async () => {}, () => {}, home);
  const marketKeys = { editedBy: (_from, edit) => edit() };
  const admin = new HostAdmin({ settings, agentFolders, marketKeys, platform: 'darwin' });
  const send = async (request) => {
    const answer = await admin.answer('0123456789abcdef'.repeat(2), request.method, request.params);
    if (answer.error) throw new Error(`${request.method}: ${answer.error.code} ${answer.error.message}`);
    return answer.result;
  };
  const turn = async (agentId, on) => {
    const read = parseHostSettings(await send(wire.getHostSettings()));
    await send(wire.updateHostSettings({ disabledAgents: disabledAgentsWith(read, agentId, on) }));
  };
  return { home, settings, send, turn };
}

test('turning an agent off and on keeps the others that are off', async (t) => {
  const { settings, turn } = await computer(t);
  await turn('codex', false);
  await turn('claude-code', false);
  assert.deepEqual(settings.get().disabledAgents, ['codex', 'claude-code']);
  await turn('claude-code', false);
  assert.deepEqual(settings.get().disabledAgents, ['codex', 'claude-code']);
  await turn('codex', true);
  assert.deepEqual(settings.get().disabledAgents, ['claude-code']);
});

test('two switches from the same host snapshot keep both accounts off', async (t) => {
  const { settings, send } = await computer(t);
  const read = parseHostSettings(await send(wire.getHostSettings()));
  const disable = (id) => send(wire.updateHostSettings({ disabledAgents: disabledAgentsWith(read, id, false) }));
  await Promise.all([disable('codex'), disable('claude-code')]);
  assert.deepEqual([...settings.get().disabledAgents].sort(), ['claude-code', 'codex']);
});

test('a list the host did not send is not replaced', () => {
  assert.throws(() => disabledAgentsWith(undefined, 'codex', false));
  assert.throws(() => disabledAgentsWith(parseHostSettings({ general: {} }), 'codex', false));
  assert.deepEqual(encodeHostSettingsPatch({ general: { theme: 'dark' } }), { general: { theme: 'dark' } });
});

test('an agent is added, renamed, colored and removed', async (t) => {
  const { home, settings, send } = await computer(t);
  const id = await send(wire.addAgent('claude-code', 'Work', null));
  assert.equal(settings.get().addedAgents[0].created, true);

  await mkdir(join(home, 'mine'));
  const second = await send(wire.addAgent('codex', 'Home', join(home, 'mine')));
  await assert.rejects(send(wire.addAgent('codex', 'Other', 'relative')), /invalid_params/);

  await send(wire.renameAgent(id, 'Office'));
  for (const { id: color } of AGENT_DOT_COLORS) await send(wire.setAgentColor(id, color));
  const [agent] = settings.get().addedAgents;
  assert.deepEqual([agent.name, agent.color], ['Office', AGENT_DOT_COLORS.at(-1).id]);

  await send(wire.removeAgent(id, false));
  assert.deepEqual(settings.get().addedAgents.map((added) => added.id), [second]);
});

test('the harnesses and colors offered are the ones the host takes', () => {
  assert.deepEqual(ADDABLE_HARNESSES, [...MULTI_AGENT_HARNESSES]);
  assert.deepEqual(AGENT_DOT_COLORS.map(({ id }) => id), [...AGENT_COLORS]);
});

test("a harness's program is set by its harness and a path", async (t) => {
  const { home, settings, send } = await computer(t);
  const program = join(home, 'codex');
  await writeFile(program, '#!/bin/sh\n', { mode: 0o755 });
  await send(wire.setAgentBinary('codex', program));
  assert.equal(settings.get().agents.codex.binaryPath, program);
});

test("Claude Code's prompt cache is written and read back", async (t) => {
  const { home } = await computer(t);
  const file = join(home, 'settings.json');
  await writeFile(file, '{}');
  const read = async () => {
    const { params } = wire.claudeSettings('claude-code~work');
    assert.deepEqual(validators['agents.claudeSettings'](params), { agentId: 'claude-code~work' });
    return parseClaudeSettings(await readClaudeSettings(file, []));
  };
  for (const ttl of ['5m', '1h', null]) {
    const { method, params } = wire.setPromptCacheTtl('claude-code~work', ttl);
    await writeClaudeSetting(file, validators[method](params).change);
    assert.equal((await read()).promptCacheTtl, ttl ?? undefined);
  }
});

test('auto-compact is written and read back, for every model and for one', async (t) => {
  const { home } = await computer(t);
  const file = join(home, 'settings.json');
  await writeFile(file, '{}');
  const place = { harness: 'claude-code', file, version: '2.1.0' };
  const read = async () => {
    const { method, params } = wire.autoCompactSettings('claude-code');
    assert.deepEqual(validators[method](params), { agentId: 'claude-code' });
    return parseAutoCompactSettings(await readAutoCompact(place));
  };
  const write = async (model, value) => {
    const { method, params } = wire.setAutoCompact('claude-code', model, value);
    await writeAutoCompact(place, validators[method](params).change);
  };

  await write(null, 200_000);
  await write('claude-opus-5-6', parseCompactInput(await read(), '272k'));
  assert.deepEqual(compactRows(await read()).map(({ model, value }) => [model, value]),
    [['', 200_000], ['claude-opus-5-6', 272_000]]);
  for (const step of compactSteps(await read())) await write(null, step);
  await write(null, null);
  assert.equal((await read()).all, undefined);
});

test('a typed value is read in the unit of the harness and kept in its range', () => {
  const tokens = { unit: 'window', min: 100_000, max: 1_000_000 };
  assert.deepEqual(['1M', '1.5m', '272,000', '50k', 'x', ''].map((text) => parseCompactInput(tokens, text)),
    [1_000_000, undefined, 272_000, undefined, undefined, undefined]);
  const percent = { unit: 'percent', min: 50, max: 99 };
  assert.deepEqual(['85%', '85', '40', '85k'].map((text) => parseCompactInput(percent, text)), [85, 85, undefined, undefined]);
});

test("an agent is read from the fields of the host's AgentStatus", () => {
  const added = parseRichAgentStatus({
    id: 'claude-code~work', name: 'Work', harnessId: 'claude-code', isDefault: false, disabled: true, color: 'teal',
    binaryOverride: '/opt/claude', program: { command: 'claude', onPath: true }, state: 'ready', apiKey: null,
  });
  assert.deepEqual(
    [added.custom, added.enabled, added.color, added.binary, added.takesBinary, added.supportsClaudeSettings],
    [true, false, AGENT_DOT_COLORS[0].hex, '/opt/claude', true, true]);
  const own = parseRichAgentStatus({ id: 'pi', name: 'Pi', harnessId: 'pi', isDefault: true, program: null, state: 'ready' });
  assert.deepEqual([own.custom, own.enabled, own.binary, own.takesBinary, own.supportsClaudeSettings],
    [false, true, undefined, false, false]);
});

test('#1484: an agent says when its subscription ends and that it stopped, and an older host nothing', () => {
  const read = (subscription) =>
    parseRichAgentStatus({ id: 'codex', name: 'Codex', state: 'ready', ...(subscription && { subscription }) }).subscription;
  assert.equal(read(), undefined);
  assert.deepEqual(
    read({
      date: { day: '2027-01-24', source: 'exact', checkedAt: 1_797_000_000_000, asOf: '2026-12-11' },
      renews: false, renewsSet: true, stopped: { at: 1_798_000_000_000 }, routines: 2, bots: 1,
    }),
    {
      date: { day: '2027-01-24', source: 'exact', checkedAt: 1_797_000_000_000, asOf: '2026-12-11' },
      renews: false, renewsSet: true, stoppedAt: 1_798_000_000_000, routines: 2, bots: 1,
    });
  // Nothing tells the day, and nothing is counted yet.
  const unknown = { date: undefined, renewsSet: false, stoppedAt: undefined, routines: undefined, bots: undefined };
  assert.deepEqual(read({ renews: true }), { ...unknown, renews: true });
  // What a newer host adds does not hide the agent.
  const later = read({ date: { day: '2027-01-24', source: 'invoice' }, renews: true, price: { amount: 20 } });
  assert.equal(later.date.source, 'invoice');
});

test('enabling or taking back a default harness updates agents.<id> on the host', async (t) => {
  const { settings, send } = await computer(t);
  await send(wire.updateHostSettings({ agents: { codex: { uninstalled: true } } }));
  assert.equal(settings.get().agents.codex?.uninstalled, true);
  await send(wire.updateHostSettings({ agents: { codex: { uninstalled: false } } }));
  assert.equal(settings.get().agents.codex?.uninstalled, undefined);
  await send(wire.updateHostSettings({ agents: { codex: { enabled: true } } }));
  assert.equal(settings.get().agents.codex?.enabled, true);
});
