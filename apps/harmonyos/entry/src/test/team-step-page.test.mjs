import assert from 'node:assert/strict';
import test from 'node:test';
import { all, textNodes } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { TeamDigitEntry } from '../main/ets/yuyu/YuyuTeamDigits.ts';
import { teamStep } from '../main/ets/yuyu/YuyuTeamFlow.ts';
import { Pages } from './team-pages.mjs';

const layout = (input) => input.onAreaChange[0]({}, { width: 100, height: 40 });

function digitsPage() {
  const pages = new Pages();
  const requested = [];
  const digits = new TeamDigitEntry();
  const expected = { matches: (group, index) => group === ['12345', '67890', '54321'][index] };
  const page = pages.open('TeamStepPage', {
    view: teamStep({ id: 'scan', title: 'Scan' }),
    getUIContext: () => ({
      getFocusController: () => ({
        requestFocus: (id) => requested.push(id),
      }),
    }),
    onGroup: (index) => digits.go(index, expected),
    onType: (value) => { digits.type(value, expected); show(); },
    onErase: () => { digits.erase(); show(); },
  });
  const show = () => {
    page.view = teamStep({
      id: 'enter', title: 'Enter digits',
      entry: {
        groups: [...digits.groups], active: digits.active, results: digits.results(expected),
        hint: '', isHintWrong: false, timeLeft: '', isOff: false,
      },
    });
  };
  const inputs = () => all(page, 'TextInput');
  return { pages, page, digits, requested, show, inputs };
}

test('digit focus waits for layout, advances after typing and cancels when the page leaves', () => {
  const { pages, page, digits, requested, show, inputs } = digitsPage();
  assert.deepEqual(inputs(), []);
  show();
  const first = inputs()[0];
  pages.pass(0);
  assert.deepEqual(requested, []);

  layout(first);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0']);

  first.onChange[0]('1');
  inputs()[0].onChange[0]('12');
  inputs()[0].onChange[0]('1');
  assert.equal(digits.groups[0], '1');
  for (const text of ['12', '123', '1234', '12345']) inputs()[0].onChange[0](text);
  const second = inputs()[1];
  assert.deepEqual(digits.groups, ['12345', '', '']);
  assert.equal(second.enabled[0], true);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0']);

  layout(second);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0', 'team-digits-1']);

  second.onChange[0]('67890');
  layout(inputs()[2]);
  page.aboutToDisappear();
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0', 'team-digits-1']);
});

test('an unavailable focus controller does not crash the page and can be retried after layout', () => {
  const { pages, page, requested, show, inputs } = digitsPage();
  const context = page.getUIContext;
  page.getUIContext = () => { throw new Error('focus controller unavailable'); };
  show();
  layout(inputs()[0]);
  assert.doesNotThrow(() => pages.pass(0));

  page.getUIContext = context;
  layout(inputs()[0]);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0']);
});

test('a digit group can receive focus again after its layout goes to zero', () => {
  const { pages, requested, show, inputs } = digitsPage();
  show();
  const [first, second] = inputs();
  layout(first);
  layout(second);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0']);

  second.onAreaChange[0]({}, { width: 0, height: 40 });
  first.onChange[0]('12345');
  assert.equal(inputs()[1].enabled[0], true);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0']);

  layout(second);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0', 'team-digits-1']);

  second.onAreaChange[0]({}, { width: 100, height: 0 });
  layout(second);
  pages.pass(0);
  assert.deepEqual(requested, ['team-digits-0', 'team-digits-1', 'team-digits-1']);
});

test('a mounted invite drops the loading message and follows the current approval step', () => {
  const page = new Pages().open('TeamStepPage', {
    view: teamStep({ id: 'invite-loading', title: 'Invite', wait: 'Reading the invite…' }),
  });
  // ArkUI retains builder arguments when the same page presents the next step.
  const copy = page.Copy.bind(page);
  const mounted = [];
  let index = 0;
  page.Copy = (value) => copy(mounted[index++] ??= value);
  const labels = () => {
    index = 0;
    return textNodes(page).map((node) => node.text);
  };
  assert.ok(labels().includes('Reading the invite…'));
  page.view = teamStep({ id: 'invite-preview', title: 'Team', text: 'Review the team details' });
  assert.ok(!labels().includes('Reading the invite…'));
  assert.ok(labels().includes('Review the team details'));
  page.view = teamStep({ id: 'waiting', title: 'Approval', remark: '47 hours left' });
  assert.ok(!labels().includes('Review the team details'));
  assert.ok(labels().includes('47 hours left'));
});
