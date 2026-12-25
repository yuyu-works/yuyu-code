// A theme change draws the texts under the four tabs of Home again on its own, before the `if` around
// them is checked again (#267). ArkUI does not run here, so each text that shows something which can
// go away is taken from its file and drawn once more after that thing is gone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

/** The first argument of every `component(...)` in `source` that mentions `about`. */
function drawn(source, component, about) {
  const found = [];
  for (const match of source.matchAll(new RegExp(`\\b${component}\\(`, 'g'))) {
    const from = match.index + match[0].length;
    let depth = 1;
    let to = from;
    while (depth > 0) {
      if (source[to] === '(') depth += 1;
      else if (source[to] === ')') depth -= 1;
      to += 1;
    }
    const argument = source.slice(from, to - 1);
    if (argument.includes(about)) found.push(argument);
  }
  return found;
}

/** What it draws, with the `!` of ArkTS left out, as they are when it runs. */
const draw = (expression, page) =>
  new Function(`return (${expression.replace(/([\w)])!(?=[.,)\s])/g, '$1')});`).call(page);

const usage = (over) => ({ store: { usage: { status: null, page: null, ...over } }, t: (en) => en });

const CASES = [
  ['the chosen computer', 'components/ComputerPicker.ets', 'Text', 'this.selectedHost()', 1,
    { selectedHost: () => undefined }, { selectedHost: () => ({ name: 'Demo Mac' }) }, /Demo Mac/],
  ['the icon of the chosen computer', 'components/ComputerPicker.ets', 'HostIcon', 'this.selectedHost()', 1,
    { selectedHost: () => undefined, palette: {} }, { selectedHost: () => ({ platform: 'macos' }), palette: {} }, /macos/],
  ['the pull request of a task', 'components/HomeTreeRows.ets', 'Text', 'this.endedPullRequest()', 1,
    { endedPullRequest: () => undefined }, { endedPullRequest: () => ({ number: 7 }) }, /#7/],
  ['the changed lines of a session', 'components/HomeTreeRows.ets', 'Text', '.diffStat', 2,
    { session: () => ({}) }, { session: () => ({ diffStat: { added: 3, removed: 3 } }) }, /[+-]3/],
  ['the logs being read', 'pages/UsageTabView.ets', 'Text', '.scanning', 1,
    usage({}), usage({ status: { scanning: { doneFiles: 2, files: 9 } } }), /2 \/ 9/],
  ['how far the logs are read', 'pages/UsageTabView.ets', 'Progress', '.scanning', 1,
    usage({}), usage({ status: { scanning: { doneBytes: 2, bytes: 9 } } }), /"value":2,"total":9/],
  ['the day of the prices', 'pages/UsageTabView.ets', 'Text', '.pricesAsOf', 1,
    usage({}), usage({ page: { summary: { pricesAsOf: '2026-12-01' } } }), /2026-12-01/],
];

for (const [what, path, component, about, count, gone, there, shows] of CASES) {
  test(`${what} can be drawn again once it is gone`, () => {
    const found = drawn(read(path), component, about);
    assert.equal(found.length, count);
    for (const expression of found) {
      assert.match(JSON.stringify(draw(expression, there)), shows);
      assert.doesNotThrow(() => draw(expression, gone), expression);
    }
  });
}
