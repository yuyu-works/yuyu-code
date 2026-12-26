import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';

// The ArkUI compiler drops struct accessors and leaves $$ unresolved in these bindings.
// Both work in the Node page harness.
function unsupported(source) {
  const code = blankComments(source).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gs,
    text => text.replace(/[^\n]/g, ' '));
  const found = [];
  const line = index => code.slice(0, index).split('\n').length;
  for (const match of code.matchAll(/\bstruct\s+([\w$]+)\s*\{/g)) {
    const start = match.index + match[0].length;
    const body = code.slice(start, closing(code, start - 1));
    for (const field of body.matchAll(/\b(get|set)\s+([\w$]+)\s*\(/g)) {
      found.push(`${line(start + field.index)} ${field[1]} ${match[1]}.${field[2]}`);
    }
  }
  for (const match of code.matchAll(/\b(bindMenu|bindPopup|bindContextMenu)\s*\(/g)) {
    const start = match.index + match[0].length;
    const args = code.slice(start, closing(code, start - 1));
    if (args.includes('$$')) found.push(`${line(match.index)} $$ in ${match[1]}`);
  }
  return found;
}

test('ArkUI structs use methods and menu and popup arguments avoid $$ bindings', () => {
  assert.deepEqual(unsupported(`class Model { get value() { return 0; } }
    struct View {
      private get value() { return 1; }
      set value(next: number) {}
      build() {
        Text('$$').bindSheet($$this.open, this.Content)
          .bindMenu(/* $$ */ this.menu()).bindPopup(
            $$this.show, { message: 'hello' })
          .bindContextMenu(this.options(), $$this.trigger)
          .bindMenu($$this.menuOpen, this.Menu)
      }
    }`), ['3 get View.value', '4 set View.value', '7 $$ in bindPopup',
    '9 $$ in bindContextMenu', '10 $$ in bindMenu']);

  const root = new URL('../../../', import.meta.url);
  const found = [];
  for (const name of readdirSync(root, { recursive: true }).sort()) {
    if (!name.endsWith('.ets')) continue;
    const source = readFileSync(new URL(name, root), 'utf8');
    for (const issue of unsupported(source)) found.push(`${name}:${issue}`);
  }
  assert.deepEqual(found, []);
});
