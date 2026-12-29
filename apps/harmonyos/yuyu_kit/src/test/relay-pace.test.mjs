import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UploadPace } from '../main/ets/protocol/RelayPace.ts';
import { CancelController } from '../main/ets/transport/Transport.ts';

const vectors = JSON.parse(readFileSync(new URL('../../../../../src/shared/remote/relay-pace-vectors.json',
  import.meta.url), 'utf8'));
const settle = () => new Promise(resolve => setImmediate(resolve));

class Clock {
  time = 0;
  tasks = [];
  now() { return this.time; }
  after(ms, wake) {
    const task = { at: this.time + ms, wake };
    this.tasks.push(task);
    return () => { this.tasks = this.tasks.filter(t => t !== task); };
  }
  async tick() {
    this.tasks.sort((a, b) => a.at - b.at);
    this.time = this.tasks[0].at;
    while (this.tasks[0]?.at === this.time) this.tasks.shift().wake();
    await settle();
  }
}

for (const trace of vectors.cases) {
  test('replay the shared ' + trace.name + ' relay trace', async () => {
    const clock = new Clock();
    const pieces = [];
    const delays = [];
    let free = 0;
    const pace = new UploadPace(clock, () => {
      const owner = pace.pinged();
      const delay = Math.ceil(Math.max(0, free - clock.time)) + 40;
      delays.push(delay);
      clock.after(delay, () => owner.answered());
    });
    let complete = 0;
    async function upload(size) {
      const cut = new CancelController();
      while (size > 0) {
        let left = await pace.acquire(size, cut.signal);
        assert.ok(left > 0);
        pieces.push([clock.time, left]);
        size -= left;
        free = Math.max(free, clock.time);
        while (left > 0) {
          const i = trace.line.findLastIndex(([at]) => at <= free);
          const rate = trace.line[i][1];
          const until = trace.line[i + 1]?.[0] ?? Infinity;
          if (!rate) {
            free = until;
            continue;
          }
          const n = Math.min(left, (until - free) * rate);
          left -= n;
          free = left > 0 ? until : free + n / rate;
        }
      }
      complete++;
    }
    for (const [at, size] of trace.uploads) {
      if (at) clock.after(at, () => upload(size));
      else void upload(size);
    }
    await settle();
    while (complete < trace.uploads.length && clock.tasks.length && clock.time < 120000) await clock.tick();
    pace.close();
    assert.equal(complete, trace.uploads.length);
    assert.deepEqual(delays, trace.delays);
    assert.deepEqual(pieces, trace.pieces);
  });
}

test('only sustained native writes reduce the next piece and closing releases all waiters', async () => {
  const clock = new Clock();
  let owner;
  const pace = new UploadPace(clock, () => { owner = pace.pinged(); });
  const cut = new CancelController();
  const first = await pace.acquire(50000, cut.signal);
  assert.equal(first, 8185);
  clock.time = 40;
  owner.answered();
  const write = () => {
    const since = clock.time;
    clock.time += 1200;
    pace.written(65512, since);
  };
  for (let i = 0; i < 4; i++) write();
  clock.time += 1000;
  for (let i = 0; i < 4; i++) write();
  assert.equal(await pace.acquire(50000, cut.signal), 8185);
  write();
  owner.answered();
  assert.equal(await pace.acquire(50000, cut.signal), 2041);
  const a = pace.acquire(50000, cut.signal);
  const b = pace.acquire(50000, cut.signal);
  await settle();
  pace.close();
  assert.deepEqual(await Promise.all([a, b]), [0, 0]);
  assert.equal(clock.tasks.length, 0);
});
