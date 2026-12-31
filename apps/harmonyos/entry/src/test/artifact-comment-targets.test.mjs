import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';

const folder = '/data/bots/writer/workspace';
const writer = parseBotView({
  id: 'writer', name: 'Writer', mainSessionId: 'main', defaultChatId: 'main',
  chats: [
    { id: 'main', kind: 'main', sessionId: 'main', title: 'Generated' },
    { id: 'design', kind: 'user', sessionId: 'design', title: 'Design' },
    { id: 'old', kind: 'user', sessionId: 'old', archived: true },
    { id: 'group', kind: 'channel', sessionId: 'group' },
  ],
}, 'desk');

function session(id, origin, updatedAt = 1, projectPath = folder, hostId = 'desk') {
  return { id: hostId + '/' + id, origin, updatedAt, projectPath, hostId, title: 'Session ' + id };
}

function targets(sessions, author, editing = [], bots = [writer]) {
  return kit.rankArtifactCommentSendTargets(sessions, 'desk', folder, author, editing, bots)
    .map(s => s.id);
}

test('a Bot artifact goes to its open chats with editors first, then its author', () => {
  const sessions = [
    session('main', 'bot_main', 9), session('design', 'bot_main', 3),
    session('old', 'bot_main', 8), session('group', 'bot_main', 7),
    session('left', 'bot_main', 6), session('work', 'bot_work', 5),
    session('nightly', 'routine', 4), { ...session('helper', 'subagent', 2), parentId: 'main' },
    session('design', 'bot_main', 20, folder, 'away'),
  ];
  assert.deepEqual(targets(sessions, 'design'), ['desk/design', 'desk/main']);
  assert.deepEqual(targets(sessions, 'design', ['main']), ['desk/main', 'desk/design']);
  assert.deepEqual(targets(sessions, 'old'), ['desk/main', 'desk/design']);
  assert.deepEqual(targets(sessions, 'design', [], []), []);
  assert.deepEqual(targets(sessions, 'design', [], [{ ...writer, hostId: 'away' }]), []);
});

test('an archived main session cannot become a new blank chat, but older hosts with no chat list work', () => {
  const sessions = [session('main', 'bot_main')];
  const closed = { ...writer, chats: [{ ...writer.chats[0], archived: true }] };
  assert.deepEqual(targets(sessions, 'main', [], [closed]), []);
  assert.deepEqual(targets(sessions, 'main', [], [{ ...writer, chats: undefined }]), ['desk/main']);
});

test('a project artifact keeps its own sessions and uses raw editing and author IDs', () => {
  const sessions = [
    session('plain', 'user'), session('newer', 'user', 9),
    { ...session('gone', 'user'), archivedAt: 5 }, { ...session('child', 'user'), parentId: 'plain' },
    session('elsewhere', 'user', 10, '/repo'), session('main', 'bot_main', 20, '/other'),
  ];
  assert.deepEqual(targets(sessions, 'plain'), ['desk/plain', 'desk/newer']);
  assert.deepEqual(targets(sessions, 'plain', [], []), ['desk/plain', 'desk/newer']);
  assert.deepEqual(targets(sessions, 'newer', ['plain']), ['desk/plain', 'desk/newer']);
  assert.deepEqual(targets(sessions, 'desk/newer', ['desk/plain']), ['desk/plain', 'desk/newer']);
});

test('the picker uses the Bot name unless the main chat was renamed', () => {
  const renamed = parseBotView({
    id: 'writer', name: 'Writer', mainSessionId: 'main',
    chats: [{ id: 'main', kind: 'main', sessionId: 'main', title: 'Stories', titleManuallySet: true }],
  }, 'desk');
  const title = (s, bot = writer) => kit.artifactCommentTargetTitle(s, [bot], 'New chat');
  assert.equal(title(session('main', 'bot_main')), 'Writer');
  assert.equal(title(session('main', 'bot_main'), renamed), 'Stories');
  assert.equal(title(session('design', 'bot_main')), 'Design');
  assert.equal(title(session('plain', 'user')), 'Session plain');
});
