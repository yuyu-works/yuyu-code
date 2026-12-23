// ArkUI attributes that compile and do nothing, or not what they seem to, found on screen (#408).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { blankComments, closing } from './host-contract.mjs';

const ets = new URL('../../../entry/src/main/ets/', import.meta.url);
const files = readdirSync(ets, { recursive: true }).filter((name) => name.endsWith('.ets'))
  .map((name) => name.replaceAll('\\', '/')).sort();

/** Each component of a kind with its attributes, in the order they are set. */
function* components(source, kind) {
  const code = blankComments(source);
  for (const found of code.matchAll(new RegExp(`(?<![.\\w])${kind}\\(`, 'g'))) {
    let at = closing(code, found.index + found[0].length - 1) + 1;
    const content = at + /^\s*/.exec(code.slice(at))[0].length;
    if (code[content] === '{') at = closing(code, content) + 1;
    const set = [];
    for (let next; (next = /^\s*\.(\w+)\(/.exec(code.slice(at)));) {
      const open = at + next[0].length - 1;
      at = closing(code, open) + 1;
      set.push([next[1], code.slice(open + 1, at - 1)]);
    }
    yield { line: code.slice(0, found.index).split('\n').length, inside: code.slice(content, at), set };
  }
}

/** The lines of the Buttons whose corners are square: a Button's `border` resets the radius set before it. */
const squared = (source) => [...components(source, 'Button')].filter(({ set }) => {
  const names = set.map(([name]) => name);
  return names.includes('borderRadius') && names.indexOf('borderRadius') < names.lastIndexOf('border');
}).map(({ line }) => line);

test('no Button sets its corner radius before its border, which would draw it square', () => {
  assert.deepEqual(squared(`
    Button('a').borderRadius(9).border({ width: 1 });
    Button() { Row().borderRadius(9).border({ width: 1 }); }.border({ width: 1 }).borderRadius(9);
    Button({ type: ButtonType.Normal }) { Text('b') }
      .borderRadius(9) // round
      .onClick(() => { this.press(); })
      .border({ width: 1 });
  `), [2, 4]);

  const found = files.flatMap((name) => squared(readFileSync(new URL(name, ets), 'utf8')).map((line) => `${name}:${line}`));
  assert.deepEqual(found, [], 'set borderRadius after border');
});

test('the title of a Bot\'s chat gives way to what stands beside it', () => {
  const page = readFileSync(new URL('pages/BotChatPage.ets', ets), 'utf8');
  // The innermost row of the title. Without a width it grows with the title, under the button on the right.
  const row = [...components(page, 'Row')].filter(({ inside }) => inside.includes('this.chatDisplayTitle(bot)')).at(-1);
  assert.deepEqual(row.set.find(([name]) => name === 'width'), ['width', "'100%'"]);
});

test('a short Overview starts at the top', () => {
  const page = readFileSync(new URL('pages/OverviewPage.ets', ets), 'utf8');
  // A Scroll centers what is shorter than itself unless told otherwise.
  const lists = [...components(page, 'Scroll')].filter(({ inside }) => inside.includes('this.TierSectionHeader('));
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].set.find(([name]) => name === 'align'), ['align', 'Alignment.Top']);
});
