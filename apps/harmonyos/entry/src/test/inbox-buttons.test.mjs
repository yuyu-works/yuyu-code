// The buttons under a message in Overview say what they do with the note as it is now.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { homeMessageSecondary, resolveHomeMessagePrimary } from '../../../yuyu_kit/src/main/ets/index.ts';

const page = readFileSync(new URL('../main/ets/pages/OverviewDetailPage.ets', import.meta.url), 'utf8');

/** The text from `start` to the brace that closes the first one opened after it. */
function block(start) {
  const from = page.indexOf(start);
  assert.ok(from >= 0, `${start} is gone`);
  let depth = 0;
  for (let i = page.indexOf('{', from); i < page.length; i++) {
    if (page[i] === '{') depth++;
    if (page[i] === '}' && --depth === 0) return page.slice(from, i + 1);
  }
  throw new Error(`${start} does not end`);
}

const names = { detailArchive: 'Archive', detailApprove: 'Approve', detailKeepDefault: 'Keep', detailSend: 'Send', detailDecline: 'Decline' };
const methods = ['inboxPrimaryAction', 'inboxSecondaryAction', 'inboxPrimaryLabel'].map((name) => block(`private ${name}(`)).join('\n');
const Page = new Function('homeMessageSecondary', 'resolveHomeMessagePrimary', 'overviewStrings',
  `${stripTypeScriptTypes(`class Page { ${methods} }`)}\nreturn Page;`)(homeMessageSecondary, resolveHomeMessagePrimary, () => names);

test('the buttons under a message follow the note as it is written', () => {
  const shown = Object.assign(new Page(), { selectedOptionId: '', noteText: '' });
  const failed = { kind: 'failed', renderKind: 'report' };
  assert.deepEqual([shown.inboxSecondaryAction(failed), shown.inboxPrimaryLabel(failed)], [undefined, 'Archive']);
  shown.noteText = 'Try again';
  assert.deepEqual([shown.inboxSecondaryAction(failed), shown.inboxPrimaryLabel(failed)], ['archive', 'Send']);
  shown.noteText = '';
  assert.deepEqual([shown.inboxSecondaryAction(failed), shown.inboxPrimaryLabel(failed)], [undefined, 'Archive']);
});

test('the bar reads the note where it is drawn, since a value given to a builder is not drawn again', () => {
  const bar = block('private AgentInboxDockButtons(');
  assert.match(bar, /^private AgentInboxDockButtons\(item: UnifiedReviewItem, msg: AgentInboxItem\) \{/);
  assert.match(bar, /if \(this\.inboxSecondaryAction\(msg\) !== undefined\) \{/);
  assert.match(bar, /Text\(this\.inboxPrimaryLabel\(msg\)\)/);
});
