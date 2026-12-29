import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textNodes } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { decodeReadAheadSnapshotBytes } from '../main/ets/state/LiveSessions.ts';
import { parseFromKettuEvent } from '../main/ets/state/RequestProtocol.ts';
import * as sessionText from '../main/ets/yuyu/YuyuSessionText.ts';

const parts = { ...kit, ...sessionText, ...load('theme/SessionStrings.ets'), scaledFont: n => n };
Object.assign(parts, load('components/ThreadParityCards.ets', parts));
const { ThreadEntryView } = load('components/ThreadEntryView.ets', parts);

function line(language, event, from = {}, sessions = []) {
  const entry = {
    kind: 'user', id: 'notice', senderId: 'fallback',
    content: [{ type: 'text', text: 'Agent-only details for request 234.' }],
    from: { sessionId: 'work', title: 'Review', ...from, event },
  };
  const snapshot = JSON.stringify({ session: { id: 'chat' }, seq: 1, entries: [entry] });
  const thread = decodeReadAheadSnapshotBytes(new TextEncoder().encode(snapshot), 'chat');
  const index = new kit.ThreadRefIndex();
  index.setSessions([sessions]);
  const opened = [];
  const page = open(ThreadEntryView, {
    row: new kit.ConversationRows().build(thread.entries)[0], hostId: 'home', palette: {}, strings: { language },
    threadRefs: { find: target => index.find(target, 'home') },
    onOpenSession: id => opened.push(id),
  });
  const words = textNodes(page).map(node => node.text);
  assert.equal(words.length, 1);
  assert.doesNotMatch(words[0], /Agent-only|work_stall|future_notice/);
  return { text: words[0], buttons: controls(page), opened };
}

test('only positive whole minutes decode as an inline work stall', () => {
  for (const minutes of [5, 1, 0, -1, 1.5, '5', true, null, undefined, 2 ** 53]) {
    const event = parseFromKettuEvent({ from: { event: { kind: 'work_stall', minutes } } });
    const valid = minutes === 5 || minutes === 1;
    assert.equal(event.kind, valid ? 'work_stall' : 'other');
    assert.equal(event.minutes, valid ? minutes : undefined);
    assert.equal(kit.isKettuInlineEvent(event), true);
  }
});

for (const language of ['en', 'zh-CN']) {
  const zh = language === 'zh-CN';
  test(`a stall shows the listed title and opens the right computer's work (${language})`, () => {
    const row = line(language, { kind: 'work_stall', minutes: 5 }, { hostName: 'Mac', hostId: 'away' }, [
      { id: 'home/work', hostId: 'home', title: 'Different work' },
      { id: 'away/work', hostId: 'away', title: 'Docs' },
    ]);
    assert.equal(row.text, zh ? 'Mac · Docs 还在运行，但已 5 分钟没有动静'
      : 'Mac · Docs is still running, with no activity for 5 minutes');
    assert.equal(row.buttons.length, 1);
    row.buttons[0].press();
    assert.deepEqual(row.opened, ['away/work']);
  });

  test(`unlisted local work never takes another computer's title or id (${language})`, () => {
    const row = line(language, { kind: 'work_stall', minutes: 5 }, {}, [
      { id: 'away/work', hostId: 'away', title: 'Different work' },
    ]);
    assert.match(row.text, /^Review /);
    row.buttons[0].press();
    assert.deepEqual(row.opened, ['home/work']);
    const untitled = line(language, { kind: 'work_stall', minutes: 1 }, { title: '', hostName: 'Mac' });
    assert.ok(untitled.text.startsWith(zh ? 'Mac · 工作会话 还在运行' : 'Mac · Work session is still running'));
  });

  test(`the sender title survives a missing link, with a singular minute (${language})`, () => {
    const row = line(language, { kind: 'work_stall', minutes: 1 }, { sessionId: '' });
    assert.equal(row.text, zh ? 'Review 还在运行，但已 1 分钟没有动静'
      : 'Review is still running, with no activity for 1 minute');
    assert.equal(row.buttons.length, 0);
  });

  test(`unknown and malformed notices never show the message for the agent (${language})`, () => {
    for (const event of [{ kind: 'future_notice' }, { kind: 'work_stall', minutes: 0 }]) {
      const row = line(language, event);
      assert.equal(row.text, zh ? '鱼鱼 Code 给这个会话发了一条消息' : 'Yuyu Code sent this session a message');
      assert.equal(row.buttons.length, 0);
    }
  });

  test(`unrelated event copy stays unchanged and has no work link (${language})`, () => {
    for (const [event, expected] of [
      [{ kind: 'resumed', reason: 'cut' }, zh ? '连接中断 — 已恢复。' : 'Connection dropped — resumed.'],
      [{ kind: 'decision_answer', answer: 'pick', optionLabel: 'A' }, zh ? '选择了 A' : 'Chose A'],
      [{ kind: 'decision_undo' }, zh ? '已撤销选择' : 'Undid choice'],
      [{ kind: 'inbox_answer', title: 'Update' }, zh ? '已回复 Update' : 'Answered Update'],
    ]) {
      const row = line(language, event);
      assert.equal(row.text, expected);
      assert.equal(row.buttons.length, 0);
    }
  });

  test(`work request titles and labels are inserted verbatim (${language})`, () => {
    const row = line(language, { kind: 'work_asks', ask: 'question', label: 'A $& B' }, { title: 'Test {label}' });
    assert.equal(row.text, zh ? 'Test {label} 向你提问：A $& B' : 'Test {label} has a question: A $& B');
  });

  test(`work requests use the sender title unless the event has its own (${language})`, () => {
    for (const ask of ['permission', 'question', 'plan', 'elicitation']) {
      for (const label of ['Details', undefined]) {
        const event = { kind: 'work_asks', ask, label };
        const row = line(language, event);
        assert.match(row.text, /^Review /);
        if (label && ask !== 'plan') assert.ok(row.text.includes(label));
        assert.equal(row.buttons.length, 1);
        row.buttons[0].press();
        assert.deepEqual(row.opened, ['home/work']);
        assert.match(line(language, { ...event, title: 'Older' }).text, /^Older /);
        const bare = line(language, event, { sessionId: '', title: '' });
        assert.match(bare.text, zh ? /^[^\s的]/ : /^[A-Z]/);
        assert.equal(bare.buttons.length, 0);
      }
    }
  });
}
