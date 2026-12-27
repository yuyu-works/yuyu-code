import test from 'node:test';
import assert from 'node:assert/strict';
import { inputHistory, mergeComposerCommands, newSessionCommands } from '../main/ets/state/ComposerInput.ts';
import { filterSlashCommands } from '@yuyu/kit';

const cmd = name => ({ name, description: name });
const plugin = (name, qualifier, pluginId) => ({ ...cmd(name), qualifier, pluginId });
const names = commands => commands.map(c => c.name);

test('slash completion uses the executable name even for plugins with the same qualifier', () => {
  const one = plugin('run', 'kit', 'p1');
  const files = [one, one, plugin('run', 'kit', 'p2'), plugin('run', 'bar', 'p3'),
    { ...cmd('run'), qualifier: 'user' }, plugin('solo', 'kit', 'p1')];
  const merged = mergeComposerCommands([cmd('run'), cmd('run')], files);
  assert.deepEqual(names(merged), ['kit:run#p1', 'kit:run#p2', 'bar:run', 'user:run', 'solo', 'run']);
  assert.deepEqual(names(filterSlashCommands('/run', merged)).slice(0, 2), ['run', 'kit:run#p1']);
  assert.deepEqual(names(mergeComposerCommands([cmd('run')], [])), ['run']);
});

test('new session excludes foreign, unknown and conflicting thread owners and keeps defaults', () => {
  const threads = {
    'a/s': { sessionId: 'a/s', agentId: 'codex', commands: [cmd('run')] },
    'b/s': { sessionId: 'b/s', agentId: 'codex', commands: [cmd('elsewhere')] },
    'a/t': { sessionId: 'a/t', agentId: 'pi', commands: [cmd('other')] },
    'a/u': { sessionId: 'a/u', commands: [cmd('unknown')] },
    'a/x': { sessionId: 'b/x', agentId: 'codex', commands: [cmd('bad')] },
  };
  const list = agent => names(newSessionCommands(threads, 'a', agent, [cmd('plan')], [plugin('run', 'kit', 'p1')]));
  assert.deepEqual(list('codex'), ['kit:run', 'run', 'plan']);
  assert.deepEqual(list('pi'), ['run', 'other', 'plan']);
  assert.deepEqual(list(''), ['run', 'plan']);
});

test('history is newest first, keeps equal text by ID and strips only complete mention blocks', () => {
  const user = (id, text, extra) => ({ id, kind: 'user', text, ...extra });
  const block = '\n\nReferenced project session (use `get_session`, `read_session_history`, or `send_message` with exact `id`):' +
    '\n- [Title](kettu://session/s1) (`sessionId`: `s1`, `project`: `/p`)';
  const ignored = [user('a', 'approve', { approval: true }), user('b', 'sent', { fromSessionId: 'x' }),
    user('c', 'system', { kettu: true }), user('d', '  '), user('e', undefined, { attachments: [{}] }),
    user('f', 'assistant', { kind: 'assistant' }), user('optimistic:1', 'pending'), user('g', block)];
  assert.deepEqual(inputHistory(ignored), []);
  const rows = inputHistory([user('1', 'same' + block), ...ignored, user('2', 'same'), user('3', 'part' + block + '!')]);
  assert.deepEqual(rows.map(row => [row.id, row.text]), [['3', 'part' + block + '!'], ['2', 'same'], ['1', 'same']]);
});
