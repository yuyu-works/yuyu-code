import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const licenses = new URL('../main/resources/rawfile/licenses/', import.meta.url);

test("the third-party notices open with the repository's LICENSE-EXCEPTION, word for word", () => {
  const ours = readFileSync(new URL('../../../../../LICENSE-EXCEPTION', import.meta.url));
  assert.ok(readFileSync(new URL('LICENSE-EXCEPTION', licenses)).equals(ours));

  const page = readFileSync(new URL('../main/ets/yuyu/ThirdPartyNotices.ets', import.meta.url), 'utf8');
  const shown = Array.from(page.match(/const NOTICES: string\[\] = \[(.*)\];/)[1].matchAll(/'(.+?)'/g), m => m[1]);
  assert.equal(shown[0], 'LICENSE-EXCEPTION');
  assert.deepEqual(shown.toSorted(), readdirSync(licenses).toSorted());
});
