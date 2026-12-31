import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

const { DecisionDock, DecisionThreadCard, DecisionCompareSheet } = load('components/DecisionCards.ets', {
  ...kit, ...load('theme/RequestStrings.ets', kit), ...load('theme/Typography.ets'),
  PendingActionTracker,
  ownAnswers: new kit.OwnAnswers(),
  ANSWER_WAIT_OPACITY: 0.45,
  webview: { WebviewController: class {} },
  LengthMetrics: { vp: n => n },
});

function dock(kind, answers = []) {
  return open(DecisionDock, {
    entry: { id: 'choice', title: 'Style', status: 'waiting', compare: 'side',
      options: [{ id: 'a', label: 'Compact', summary: '', preview: { kind } }] },
    palette: {}, store: {}, lang: 'en',
    onOpenCompare: (entry, id) => answers.push(['compare', entry.id, id]),
    onSubmitDecision: (...args) => answers.push(args),
  });
}

test('decision actions can wrap and grow with the labels without clipping them at 36 vp', () => {
  const card = dock('html');
  const buttons = () => all(card, 'Button').slice(1);
  const normal = buttons();
  card.textSizeIndex = 6;
  assert.match(textOn(card), /Compare None of these Ask for another version/);
  const large = buttons();
  assert.equal(large.length, 3);
  for (const button of large) {
    assert.equal(button.height, undefined);
    assert.equal(button.constraintSize[0].minHeight, 36);
  }
  assert.equal(all(card, 'Flex').length, 1);
  for (const i of [1, 2]) {
    assert.equal(normal[i].flexGrow[0], i === 1 ? 1 : 1.1);
    assert.ok(parseFloat(large[i].width[0]) > parseFloat(normal[i].width[0]));
  }
});

test('decision actions keep the selection, note and busy state with or without previews', () => {
  const answers = [];
  const card = dock('html', answers);
  card.textSizeIndex = 6;
  all(card, 'TextInput')[0].onChange[0]('  prefer blue  ');
  for (const label of ['Compare', 'None of these', 'Ask for another version']) {
    controls(card).find(button => button.label.endsWith(label)).press();
  }
  assert.deepEqual(answers, [
    ['compare', 'choice', 'a'], ['none', undefined, 'prefer blue'], ['revise', undefined, 'prefer blue'],
  ]);
  card.busy = true;
  card.spinnerAction = 'decision:revise';
  assert.equal(all(card, 'TurnDots').length, 1);
  assert.ok(!controls(card).some(button => /None of these|Ask for another version/.test(button.label)));
  const plain = dock('none');
  assert.doesNotMatch(textOn(plain), /Compare/);
  assert.equal(all(plain, 'Button').length, 3);
});


test('#2334: DecisionThreadCard and DecisionCompareSheet action buttons wrap without fixed 36 vp height', (t) => {
  const entry = {
    id: 'choice',
    title: 'Style',
    status: 'waiting',
    compare: 'side',
    options: [{ id: 'a', label: 'Compact', summary: '', preview: { kind: 'html', html: '<p>a</p>' } }],
  };
  const store = {
    reduceMotion: false,
    sessionBlobUrl: () => '',
    ensureSessionBlob() {},
    onPhoneClock: (_h, ts) => ts,
  };
  const views = [
    open(DecisionThreadCard, {
      store,
      hostId: 'h1',
      fullSessionId: 'h1/s1',
      entry,
      online: true,
      answersInDock: false,
      palette: {},
      lang: 'en',
    }),
    open(DecisionCompareSheet, {
      store,
      hostId: 'h1',
      fullSessionId: 'h1/s1',
      entry,
      initialOptionId: 'a',
      online: true,
      palette: {},
      lang: 'en',
    }),
  ];
  t.after(() => {
    for (const view of views) view.aboutToDisappear();
  });

  for (const view of views) {
    const buttons = () => all(view, 'Button').slice(1);
    const normal = buttons();
    view.textSizeIndex = 6;
    assert.match(textOn(view), /None of these Ask for another version/);
    const large = buttons();
    assert.equal(large.length, 2);
    for (const button of large) {
      assert.equal(button.height, undefined);
      assert.equal(button.layoutWeight, undefined);
      assert.equal(button.constraintSize[0].minHeight, 36);
    }
    assert.equal(all(view, 'Flex').length, 1);
    for (const i of [0, 1]) {
      assert.equal(normal[i].flexGrow[0], i === 0 ? 1 : 1.1);
      assert.ok(parseFloat(large[i].width[0]) > parseFloat(normal[i].width[0]));
    }
  }
});
