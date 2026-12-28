// A terminal's replay and the output around its answer (docs/terminals.md), with the data the iOS and Android tests use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  currentCryptoPrimitives, encodeBase64Url, EncryptedChannel, HostLink, NoiseHandshake, TerminalOutput,
} from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

const REPLAY = '$ ls\r\n';
const printed = (data) => ({ kind: 'json', value: { type: 'event', event: { type: 'terminal.data', id: 't1', data } } });

/** What a screen shows after the steps it took, and what it acknowledged. */
class Screen {
  text = '';
  acked = '';
  take(step) {
    if (step === null) return;
    if (step.replay !== null) {
      this.text = step.replay;
      this.acked = '';
    }
    this.text += step.output;
    this.acked += step.output;
  }
}

/** What the host sends for an attach: the replay whole or, `split`, in two parts, with output around it. */
function answer(id, split) {
  const result = { replay: REPLAY, cols: 80, rows: 24 };
  const bytes = new TextEncoder().encode(JSON.stringify(result));
  const half = bytes.length >> 1;
  return [
    printed('$ '), printed('ls\r\n'),
    ...(split
      ? [
        { kind: 'json', value: { type: 'response.stream', id, stream: 2, size: bytes.length } },
        { kind: 'bytes', stream: 2, data: bytes.slice(0, half) },
        printed('a.txt\r\n'),
        { kind: 'bytes', stream: 2, data: bytes.slice(half) },
        { kind: 'json', value: { type: 'stream.end', stream: 2 } },
      ]
      : [{ kind: 'json', value: { type: 'response', id, result } }, printed('a.txt\r\n')]),
    printed('b.txt\r\n'), printed('$ '),
  ];
}

for (const split of [false, true]) {
  test(`output before, during and after the answer is drawn once (${split ? 'in parts' : 'whole'})`, async (t) => {
    const crypto = currentCryptoPrimitives();
    const hostKey = await crypto.generateX25519KeyPair();
    let connected = false;
    let frameHandler;
    let channel;
    const dialer = {
      async dialDirect() {
        const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
        return {
          onFrame(handler) { frameHandler = handler; },
          onClose() {},
          close() {},
          async send(frame) {
            if (handshake.finished) return channel.receive(frame);
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message({ kind, value }) {
                if (kind !== 'json') return;
                if (value.type === 'hello') {
                  void channel.send({ kind: 'json', value: {
                    type: 'welcome', protocol: 4, features: ['bytes', 'response-stream'], terminal: true,
                    host: { name: 'Studio', platform: 'darwin', version: '1' }, device: { id: 'phone' },
                  } });
                } else if (value.type === 'request') {
                  for (const message of answer(value.id, split)) void channel.send(message);
                }
              },
              end() {},
            });
            frameHandler(reply);
          },
        };
      },
    };
    const output = new TerminalOutput();
    const screen = new Screen();
    let events = 0;
    const link = new HostLink(dialer, { appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' } }, {
      onState() {},
      onConnected() { connected = true; },
      onReceive(raw) { sessions.receive(JSON.parse(raw)); },
      onAnswering(id) { sessions.answering(id); },
    });
    t.after(() => link.close());
    const sessions = new HostSessions('h1', 'Studio', (...args) => link.send(...args), (update) => {
      if (update.hostEvent?.type !== 'terminal.data') return;
      events++;
      screen.take(output.data(update.hostEvent.raw.data));
    });
    const id = encodeBase64Url(hostKey.publicKey);
    link.start({ id, hostKey: id, name: 'Studio', platform: 'darwin', version: '1', route: 'direct',
      addresses: [{ host: '127.0.0.1', port: 1234 }] }, await crypto.generateX25519KeyPair());
    for (let i = 0; i < 1000 && !connected; i++) await delay(1);

    const mark = output.attach();
    const update = await sessions.call(sessions.wire.request('terminals.attach', { id: 't1' }), undefined, undefined,
      undefined, undefined, undefined, () => output.answered(mark));
    screen.take(output.attached(mark, update.result.replay));
    for (let i = 0; i < 1000 && events < 5; i++) await delay(1);
    assert.equal(events, 5);
    assert.equal(screen.text, '$ ls\r\na.txt\r\nb.txt\r\n$ ');
    assert.equal(screen.acked, 'a.txt\r\nb.txt\r\n$ ');
  });
}

test('output that reads like the replay is kept: only its place tells', () => {
  const output = new TerminalOutput();
  const screen = new Screen();
  const mark = output.attach();
  screen.take(output.data('y\n'));
  output.answered(mark);
  screen.take(output.data('y\n'));
  screen.take(output.attached(mark, 'y\n'));
  screen.take(output.data('y\n'));
  assert.equal(screen.text, 'y\ny\ny\n');
});

test('without a place, what came before the request returned is taken to be in the replay', () => {
  const output = new TerminalOutput();
  const screen = new Screen();
  const mark = output.attach();
  screen.take(output.data('a'));
  screen.take(output.attached(mark, 'a'));
  screen.take(output.data('b'));
  assert.equal(screen.text, 'ab');
});

test('a later attach replaces an earlier one', () => {
  const output = new TerminalOutput();
  const screen = new Screen();
  const first = output.attach();
  const second = output.attach();
  output.answered(first);
  screen.take(output.data('a'));
  assert.equal(output.attached(first, ''), null);
  assert.equal(output.failed(first), null);
  output.answered(second);
  screen.take(output.attached(second, 'a'));
  screen.take(output.data('b'));
  assert.equal(screen.text, 'ab');
});

test('the newest replay counts', () => {
  const output = new TerminalOutput();
  const screen = new Screen();
  const mark = output.attach();
  screen.take(output.replay('old'));
  output.answered(mark);
  screen.take(output.data('lost'));
  screen.take(output.replay('a, b'));
  screen.take(output.data(', c'));
  screen.take(output.attached(mark, 'a'));
  assert.equal(screen.text, 'a, b, c');
  assert.equal(screen.acked, ', c');
  screen.take(output.replay('a, b, c, d'));
  assert.equal(screen.text, 'a, b, c, d');
});

test('what came is shown when the attach fails', () => {
  const output = new TerminalOutput();
  const screen = new Screen();
  const mark = output.attach();
  screen.take(output.data('a'));
  screen.take(output.failed(mark));
  screen.take(output.data('b'));
  assert.equal(screen.text, 'ab');
});
