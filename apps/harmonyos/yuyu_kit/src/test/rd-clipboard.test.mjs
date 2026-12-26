import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';

const part = (id, part, parts, text) => ({ type: 'clipboard', id, part, parts, text });

test('50,000 UTF-16 units round-trip in order with line breaks and code intact', () => {
  const share = new kit.RemoteDesktopClipboardShare();
  const text = 'if (x) {\n\treturn "中";\r\n}\n'.repeat(2000);
  assert.equal(text.length, 50_000);
  const parts = share.paste(text, true);
  assert.equal(parts.length, 5);
  for (const [index, message] of parts.entries()) {
    assert.deepEqual(message, { ...part(0, index, 5, text.slice(index * 10000, (index + 1) * 10000)), paste: true });
    assert.equal(share.receive(message), index === 4 ? text : undefined);
  }
});

test('a surrogate pair at the cut stays together and even six-byte escapes fit the control frame', () => {
  const share = new kit.RemoteDesktopClipboardShare();
  const parts = share.paste('a'.repeat(9999) + '😀!', true);
  assert.equal(parts[0].text.length, 9999);
  assert.equal(parts[1].text, '😀!');
  const escaped = share.paste('\u0001'.repeat(10000), true);
  assert.equal(escaped.length, 1);
  const bytes = kit.encodeRemoteDesktopControlMessage(escaped[0]);
  assert.ok(bytes.length > 60000 && bytes.length <= 64 * 1024);
});

test('only consecutive matching parts finish the newest clipboard text', () => {
  const share = new kit.RemoteDesktopClipboardShare();
  for (const invalid of [part(-1, 0, 1, 'x'), part(1, 0, 102, 'x'), part(2.5, 0, 1, 'x'),
    part(1, 0, 1, ''), part(1, 0, 1, 'x'.repeat(10001)), part(1, 0, 1, 5), part(1, 0, 0, 'x')]) {
    assert.equal(share.receive(invalid), undefined);
  }
  assert.equal(share.receive(part(1, 0, 2, 'old')), undefined);
  assert.equal(share.receive(part(2, 0, 3, 'new')), undefined);
  assert.equal(share.receive(part(1, 1, 2, 'tail')), undefined);
  assert.equal(share.receive(part(2, 2, 3, 'late')), undefined);
  assert.equal(share.receive(part(2, 1, 2, 'wrong count')), undefined);
  assert.equal(share.receive(part(2, 1, 3, ' ')), undefined);
  assert.equal(share.receive(part(2, 2, 3, 'text')), 'new text');
});

test('neither clipboard nor typing can carry more than a million units', () => {
  const share = new kit.RemoteDesktopClipboardShare();
  const limit = 'x'.repeat(1_000_000);
  assert.equal(share.paste(limit, true).length, 100);
  for (const allowed of [true, false]) assert.equal(share.paste(limit + '!', allowed), 'long');
  for (let i = 0; i < 101; i++) {
    assert.equal(share.receive(part(5, i, 101, 'x'.repeat(10000))), undefined);
  }
});

test('only confirmed shared text uses the shortcut, and reset drops both text and partial input', () => {
  const share = new kit.RemoteDesktopClipboardShare();
  const first = share.paste('one', true);
  assert.ok(Array.isArray(first));
  assert.ok(Array.isArray(share.paste('one', true)));
  share.took('one');
  assert.equal(share.paste('one', true), 'shortcut');
  assert.equal(share.paste('one', false), 'type');
  share.reset();
  assert.ok(Array.isArray(share.paste('one', true)));
  share.receive(part(3, 0, 2, 'old'));
  share.reset();
  assert.equal(share.receive(part(3, 1, 2, 'tail')), undefined);
});
