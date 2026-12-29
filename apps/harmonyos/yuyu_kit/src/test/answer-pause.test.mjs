import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ANSWER_PAUSE_MS, AnswerPause, DockPlace, KEYBOARD_LIMIT_MS, OPEN_PAUSE_MS, OWN_ANSWER_MS, OwnAnswers,
  SLIDE_PAUSE_MS, WRITING_PAUSE_MS, answerNameOf, askedRequestOf, cardsStand,
} from '../main/ets/index.ts';

const ask = (id, more = {}) => ({ key: id, answers: [id], ...more });

function place(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_798_000_000_000 });
  const own = new OwnAnswers();
  const told = [];
  const pause = new AnswerPause(own, (waits) => told.push(waits));
  /** The computer took it as an answer. */
  const answered = (id) => { own.sending(id); own.sent(id); };
  const tick = (ms) => t.mock.timers.tick(ms);
  /** Opens the page on `req` and lets the user read it. */
  const settle = (req) => {
    pause.show(req);
    tick(OPEN_PAUSE_MS);
    told.length = 0;
  };
  return { own, pause, told, answered, tick, settle };
}

test('the pause lengths match the other platforms', () => {
  assert.equal(ANSWER_PAUSE_MS, 600);
  assert.equal(SLIDE_PAUSE_MS, 250);
  assert.equal(OPEN_PAUSE_MS, 850);
  assert.equal(WRITING_PAUSE_MS, 1000);
});

test('the first request on an opened page or sheet waits, and one after none was left waits too', (t) => {
  const { pause, told, tick } = place(t);
  pause.show(ask('a'));
  assert.equal(pause.waits, true, 'a second quick tap lands on it');
  assert.equal(pause.isOpening, true, 'the page itself is announced on open');
  tick(OPEN_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
  assert.equal(pause.isOpening, false);

  pause.show(undefined);
  assert.equal(pause.waits, false);
  pause.show(ask('b'));
  assert.equal(pause.waits, true, 'coming up after empty waits');
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
  assert.deepEqual(told, [true, false, true, false]);
});

test('a request handled elsewhere makes the buttons of the next one wait, and only for the pause', (t) => {
  const { pause, told, tick, settle } = place(t);
  settle(ask('a'));
  pause.show(ask('b'));
  assert.equal(pause.waits, true, 'already while the next one is drawn');
  assert.equal(pause.isOpening, false);
  tick(ANSWER_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
  assert.deepEqual(told, [true, false]);
});

test('drawing the same request again neither starts nor lengthens the pause', (t) => {
  const { pause, tick, settle } = place(t);
  settle(ask('a'));
  pause.show(ask('a'));
  assert.equal(pause.waits, false);
  pause.show(ask('b'));
  tick(ANSWER_PAUSE_MS - 100);
  pause.show(ask('b'));
  tick(100);
  assert.equal(pause.waits, false);
});

test('a second automatic switch starts the pause over', (t) => {
  const { pause, told, tick, settle } = place(t);
  settle(ask('a'));
  pause.show(ask('b'));
  tick(ANSWER_PAUSE_MS - 100);
  pause.show(ask('c'));
  tick(ANSWER_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
  assert.deepEqual(told, [true, false]);
});

test('stepping by hand once settled never waits and ends a switch pause, but does not skip opening', (t) => {
  const { pause, tick, settle } = place(t);
  // While still opening, stepping does not bypass the opening wait.
  pause.choose();
  pause.show(ask('open'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  settle(ask('a'));
  pause.choose();
  pause.show(ask('b'));
  assert.equal(pause.waits, false);
  pause.show(ask('c'));
  assert.equal(pause.waits, true);
  pause.choose();
  assert.equal(pause.waits, false);
  pause.show(ask('d'));
  tick(1);
  assert.equal(pause.waits, false);
});

test('answering one request after another never waits once settled', (t) => {
  const { own, pause, told, answered, tick, settle } = place(t);
  settle(ask('a'));
  answered('a');
  pause.show(ask('b'));
  tick(50);
  // The list may move on before the computer has said that the answer arrived.
  own.sending('b');
  pause.show(ask('c'));
  own.sent('b');
  tick(50);
  answered('c');
  pause.show(ask('d'));
  assert.deepEqual(told, []);
});

test('an answer that did not count does not explain the switch', (t) => {
  const { own, pause, settle } = place(t);
  settle(ask('a'));
  own.sending('a');
  own.failed('a');
  pause.show(ask('b'));
  assert.equal(pause.waits, true);
});

test('an answer given before a waiting step or Bot approval does not let the next one through', (t) => {
  const { pause, answered, tick, settle } = place(t);
  settle(ask('a'));
  answered('a');
  // A step, decision, or Bot approval comes up and waits.
  pause.show(ask('step', { waitsAfterAnswer: true }));
  assert.equal(pause.waits, true);
  // Within that pause, request B arrives: A being answered here no longer lets B through.
  tick(ANSWER_PAUSE_MS - 200);
  pause.show(ask('b'));
  assert.equal(pause.waits, true);
  tick(ANSWER_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  // If A itself comes back (its answer did not go), the user already read A.
  pause.show(ask('a'));
  assert.equal(pause.waits, false);
  // Once B settles, answering B lets C through immediately.
  pause.show(ask('b'));
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);
  answered('b');
  pause.show(ask('c'));
  assert.equal(pause.waits, false);
});

test('a Bot approval or decision after an own answer waits', (t) => {
  const { pause, answered, tick, settle } = place(t);
  settle(ask('a'));
  answered('a');
  pause.show(ask('bot-work', { waitsAfterAnswer: true }));
  assert.equal(pause.waits, true);
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('revealing the full command pauses answers without signaling a switched title', (t) => {
  const { own, tick } = place(t);
  const announcements = [];
  const pause = new AnswerPause(own, (waits) => {
    if (waits && !pause.isOpening && !pause.isRevealing) announcements.push('switch');
  });
  pause.show(ask('long-cmd'));
  tick(OPEN_PAUSE_MS);
  assert.deepEqual(announcements, [], 'opening does not announce a switch');
  assert.equal(pause.isRevealing, false);

  pause.reveal();
  assert.equal(pause.waits, true);
  assert.equal(pause.isOpening, false);
  assert.equal(pause.isRevealing, true);
  assert.deepEqual(announcements, [], 'revealing the same request does not blink or re-announce the title');
  tick(OPEN_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
  assert.equal(pause.isRevealing, false);

  // Backgrounding mid-reveal recovers cleanly on return to foreground.
  pause.reveal();
  tick(200);
  pause.setActive(false);
  tick(10_000);
  assert.equal(pause.waits, true);
  pause.setActive(true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
  assert.equal(pause.isRevealing, false);

  // A subsequent automatic switch still announces as a switched title.
  pause.show(ask('other-cmd'));
  assert.equal(pause.waits, true);
  assert.equal(pause.isRevealing, false);
  assert.deepEqual(announcements, ['switch']);
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('choosing when the same request stays shown does not let a later automatic switch skip the pause', (t) => {
  const { pause, tick, settle } = place(t);
  settle(ask('a'));
  pause.choose();
  pause.show(ask('a'));
  assert.equal(pause.waits, false);
  pause.show(ask('b'));
  assert.equal(pause.waits, true, 'stale choose() must not skip the pause for a later unsolicited switch');
  tick(ANSWER_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
});

test('leaving and coming back to a page waits even for the same or chosen request', (t) => {
  const { pause, answered, tick, settle } = place(t);
  settle(ask('a'));
  answered('a');
  pause.leave();
  pause.choose();
  pause.show(ask('a'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  pause.leave();
  pause.show(ask('b'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('an answer explains a switch for a while only', (t) => {
  const { own, answered, tick } = place(t);
  answered('a');
  own.sending('slow');
  tick(OWN_ANSWER_MS);
  assert.equal(own.has(['x', 'a']), true);
  tick(1);
  assert.equal(own.has(['a']), false);
  assert.equal(own.has(['slow']), true, 'still on its way');
});

test('loading to loaded always waits, because Allow replaces Open session or Review', (t) => {
  const { pause, answered, tick, settle } = place(t);
  // Page opens on an unloaded item, then it finishes loading.
  pause.show(ask('a?', { loading: true }));
  assert.equal(pause.waits, false);
  tick(3000);
  pause.show(ask('a'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  // Even after an own answer or a manual step, if the next item was still loading, Allow waits once loaded.
  settle(ask('a'));
  answered('a');
  pause.show(ask('b?', { loading: true }));
  assert.equal(pause.waits, false);
  pause.show(ask('b'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  pause.choose();
  pause.show(ask('c?', { loading: true }));
  assert.equal(pause.waits, false);
  pause.show(ask('c'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('stacked cards wait on open, when one arrives on top, reorders, or goes unhandled, and not when they stand', (t) => {
  const { own, pause, answered, tick } = place(t);
  // Unit check of cardsStand directly.
  answered('a');
  const stand = (now) => cardsStand([ask('a'), ask('b'), ask('c')], now.map((k) => ask(k)), own);
  assert.equal(stand(['b', 'c']), true, 'answered top card went, rest stayed in order');
  assert.equal(stand(['b', 'c', 'new']), true, 'new card arrived underneath');
  assert.equal(stand(['new', 'a', 'b', 'c']), false, 'new card on top moved others down');
  assert.equal(stand(['b', 'new', 'c']), false, 'new card in middle moved c down');
  assert.equal(stand(['b', 'a', 'c']), false, 'reordered cards moved');
  assert.equal(stand(['b']), false, 'c handled elsewhere');
  assert.equal(cardsStand([ask('a')], [ask('new')], own), false, 'only card replaced by unseen card');

  // Lifecycle check through showCards (fresh ids so own answers from cardsStand above do not leak).
  pause.showCards([ask('x'), ask('y'), ask('z')]);
  assert.equal(pause.waits, true, 'opening cards wait');
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  // Handled elsewhere: waits.
  pause.showCards([ask('y'), ask('z')]);
  assert.equal(pause.waits, true);
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);

  // Answered here: no wait.
  answered('y');
  pause.showCards([ask('z')]);
  assert.equal(pause.waits, false);

  // New card underneath: no wait.
  pause.showCards([ask('z'), ask('w')]);
  assert.equal(pause.waits, false);

  // New card on top: waits!
  pause.showCards([ask('top'), ask('z'), ask('w')]);
  assert.equal(pause.waits, true);
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);

  // Leaving and opening another session's cards waits.
  pause.leave();
  pause.showCards([ask('other')]);
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  // Nothing left clears wait.
  pause.showCards([]);
  assert.equal(pause.waits, false);
});

test('answers always recover after background, reconnect, rotation, and re-activation', (t) => {
  const { pause, tick } = place(t);

  // 1. Background mid-pause: pauses while hidden, recovers cleanly after returning to foreground.
  pause.show(ask('a'));
  assert.equal(pause.waits, true);
  tick(200);
  pause.setActive(false);
  tick(30_000);
  assert.equal(pause.waits, true, 'does not expire silently in background');
  pause.setActive(true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false, 'recovers after returning from background');

  // Already settled before background: stays clickable immediately on return.
  pause.setActive(false);
  tick(5000);
  pause.setActive(true);
  assert.equal(pause.waits, false);

  // 2. Reconnect: offline clears then online restores -> waits and recovers.
  pause.show(undefined);
  pause.show(ask('a'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);

  // 3. Rotation / repeated layout shifts: buttonsMoved extension is bounded so answers never stick.
  pause.leave();
  pause.comeUp('cameUp', false);
  pause.show(ask('rot'));
  for (let i = 0; i < 30; i++) {
    tick(100);
    pause.buttonsMoved();
  }
  assert.equal(pause.waits, false, 'bounded even under continuous layout shifts');

  // 4. Disposed mid-wait then shown again (e.g. cached component reused): re-arms timer and recovers.
  pause.leave();
  pause.show(ask('reused'));
  assert.equal(pause.waits, true);
  pause.dispose();
  tick(OPEN_PAUSE_MS);
  pause.show(ask('reused'));
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('a place that is gone is told nothing more', (t) => {
  const { pause, told, tick, settle } = place(t);
  settle(ask('a'));
  pause.show(ask('b'));
  pause.dispose();
  tick(ANSWER_PAUSE_MS);
  assert.deepEqual(told, [true]);
});

test('an answer sent to the computer is found again under the request it answers', () => {
  const entry = (over) => ({ id: 'e1', kind: 'permission', createdAt: 0, ...over });
  const request = (over, more = {}) => ({ id: 'e1', kind: 'permission', entryId: 'e1', entry: entry(over), ...more });
  const finds = (method, params, req) => {
    const own = new OwnAnswers();
    own.sending(answerNameOf(method, params));
    return own.has(askedRequestOf('mac/s1', req).answers);
  };
  assert.ok(finds('permissions.respond', { sessionId: 's1', requestId: 'p1' }, request({ permission: { requestId: 'p1' } })));
  assert.ok(finds('permissions.respond', { sessionId: 's1', requestId: 'q1' }, request({ question: { requestId: 'q1' } })));
  assert.ok(finds('bots.deliveryAction', { requestId: 'd1' }, request({ botDelivery: { requestId: 'd1' } })));
  assert.ok(finds('permissions.respond', { requestId: 'w1' }, request({ botWorkRequest: { permission: { requestId: 'w1' } } })));
  assert.ok(finds('bots.channelReplyAnswer', { botId: 'b', replyId: 'r1' }, request({ botChannelReply: { replyId: 'r1' } })));
  assert.ok(finds('workflows.answerSuggestion', { id: 'g1' }, request({}, { suggestion: { id: 'g1' } })));
  for (const method of ['decisions.answer', 'devices.answerAccess', 'sessions.answerSshExec', 'genui.submit',
    'genui.dismiss', 'fileAccess.decline', 'fileAccess.dismissFallback', 'computer.declineSetup']) {
    assert.ok(finds(method, { sessionId: 's1', entryId: 'e1' }, request({})), method);
    assert.ok(!finds(method, { sessionId: 's2', entryId: 'e1' }, request({})), `${method} in another session`);
  }
  assert.equal(answerNameOf('agentInbox.later', { id: 'm1' }), 'm1');
  assert.equal(answerNameOf('genui.saveState', { sessionId: 's1', entryId: 'e1' }), '');
  assert.equal(answerNameOf('sessions.open', { sessionId: 's1' }), '');
  assert.equal(answerNameOf('bots.answerChange', null), '');
});

test('a request that comes up by itself waits from when its buttons rest', (t) => {
  const { pause, told, tick } = place(t);
  pause.comeUp('cameUp', false);
  pause.show(ask('a'));
  assert.equal(pause.waits, true, 'before anything is drawn');
  tick(400);
  pause.buttonsMoved();
  tick(ANSWER_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
  pause.buttonsMoved();
  assert.equal(pause.waits, false, 'a button that moves later was read before');
  assert.deepEqual(told, [true, false]);
});

test('while a message is written it waits a second from when the keyboard has gone', (t) => {
  assert.equal(WRITING_PAUSE_MS, 1000);
  const { pause, tick } = place(t);
  pause.comeUp('cameUpWriting', true);
  pause.show(ask('a'));
  tick(300);
  pause.buttonsMoved();
  tick(WRITING_PAUSE_MS - 100);
  assert.equal(pause.waits, true, 'the keyboard is still going away');
  pause.keyboardGone();
  tick(WRITING_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
});

test('without a keyboard on the screen the second is counted at once, and it never waits for good', (t) => {
  const { pause, tick } = place(t);
  pause.comeUp('cameUpWriting', false);
  pause.show(ask('a'));
  tick(WRITING_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);

  pause.leave();
  pause.comeUp('cameUpWriting', true);
  pause.show(ask('b'));
  tick(300);
  pause.buttonsMoved();
  tick(KEYBOARD_LIMIT_MS + WRITING_PAUSE_MS - 300);
  assert.equal(pause.waits, false, 'nothing told that the keyboard has gone');
});

test('a request that comes up and is read later waits again once it shows', (t) => {
  const { pause, tick } = place(t);
  pause.comeUp('cameUp', false);
  pause.show(ask('a', { loading: true }));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
  pause.show(ask('a:1'));
  assert.equal(pause.waits, true);
  tick(OPEN_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('the longer pause is over with the request that came up', (t) => {
  const { pause, tick } = place(t);
  pause.comeUp('cameUpWriting', false);
  pause.show(ask('a'));
  assert.equal(pause.comesUp, true, 'the arrows take no taps either');
  tick(WRITING_PAUSE_MS);
  assert.equal(pause.comesUp, false);
  pause.show(ask('b'));
  tick(ANSWER_PAUSE_MS);
  assert.equal(pause.waits, false);
});

test('opening a session or coming back from Reply instead still waits OPEN_PAUSE_MS without blocking pager', (t) => {
  const { pause, tick } = place(t);
  pause.comeUp('asked', true);
  pause.show(ask('a'));
  assert.equal(pause.waits, true);
  assert.equal(pause.comesUp, false);
  tick(OPEN_PAUSE_MS - 1);
  assert.equal(pause.waits, true);
  tick(1);
  assert.equal(pause.waits, false);
});

test('a request that takes the composer\'s place is told from one the user opened', () => {
  const at = new DockPlace();
  at.open();
  at.update(true, false, false);
  assert.equal(at.entry, 'asked', 'it waited already, as saved on this phone');

  at.open();
  at.update(false, false, false);
  at.update(true, false, false);
  assert.equal(at.entry, 'asked', 'it waited already, as read from the computer');

  at.open();
  at.update(false, true, false);
  at.update(true, true, false);
  assert.equal(at.entry, 'cameUp');

  at.update(false, true, false);
  at.update(false, true, true);
  at.update(true, true, true);
  assert.equal(at.entry, 'cameUpWriting');
  at.update(true, true, false);
  assert.equal(at.entry, 'cameUpWriting', 'the composer lost the focus as the request came up');

  at.open();
  at.update(false, false, false);
  at.update(true, false, false);
  assert.equal(at.entry, 'asked', 'another session is read anew');
});

test('who writes before the session is read is not taken by surprise either', () => {
  const at = new DockPlace();
  at.open();
  at.update(false, false, true);
  at.update(true, false, true);
  assert.equal(at.entry, 'cameUpWriting');

  at.open();
  at.update(true, false, true);
  assert.equal(at.entry, 'asked', 'the focus was still in the session shown before');
});

test('a request that came while the connection was lost came up by itself', () => {
  const at = new DockPlace();
  at.open();
  at.update(false, true, false);
  at.update(false, false, false);
  at.update(true, false, false);
  assert.equal(at.entry, 'cameUp');
});

test('going back from "Reply instead" marks asked while another unsolicited request marks cameUpWriting', () => {
  const at = new DockPlace();
  at.open();
  at.update(false, true, false);
  at.update(true, true, false);
  at.update(false, true, true);
  at.ask();
  at.update(true, true, true);
  assert.equal(at.entry, 'asked');

  at.update(false, true, true);
  at.update(true, true, true);
  assert.equal(at.entry, 'cameUpWriting');
});
