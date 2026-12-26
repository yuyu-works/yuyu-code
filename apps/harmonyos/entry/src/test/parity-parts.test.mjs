import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

test('the new layout is off in the public kit', () => {
  assert.equal(kit.IOS_PARITY_UI, false);
});
