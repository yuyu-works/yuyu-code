import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const text = readFileSync(new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url), 'utf8');
const ScrollState = { Idle: 0, Scroll: 1, Fling: 2 };
const ScrollSource = {
  DRAG: 0,
  FLING: 1,
  EDGE_EFFECT: 2,
  OTHER_USER_INPUT: 3,
  SCROLL_BAR: 4,
  SCROLL_BAR_FLING: 5,
  SCROLLER: 6,
  SCROLLER_ANIMATION: 7,
};
const TouchType = { Down: 0, Up: 1, Move: 2, Cancel: 3 };

/** The text from `start` to the brace that closes the first one opened after it. */
function block(start) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `${start} is gone`);
  let depth = 0;
  for (let i = text.indexOf('{', from); i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  throw new Error(`${start} does not end`);
}

/** The page's own methods, run as they are written there, over a list `height` tall in a window `view` tall. */
function conversation(options = {}) {
  const names = [
    'cancelSearch',
    'toBottom',
    'followToEnd',
    'didScroll',
    'willScroll',
    'onTranscriptTouch',
    'onScrollStopped',
    'compactNow',
    'handleSwitchAgentSend',
    'onThreadFieldFocus',
    'onThreadFieldBlur',
    'onViewportAreaChanged',
    'contentLaidOut', 'toPlace',
    'onKeyboardChanged',
    'scheduleKeepFocusedFieldVisible',
    'keepFocusedFieldVisible',
  ].filter((name) => text.includes(`private ${name}(`) || text.includes(`private async ${name}(`) || text.includes(`  ${name}(`));
  const methods = names.map((name) => {
    if (text.includes(`private ${name}(`)) return block(`private ${name}(`);
    if (text.includes(`private async ${name}(`)) return block(`private async ${name}(`);
    return block(`  ${name}(`);
  });
  const onSend = /onSend: ([\s\S]*?),\n\s*onSwitchAgentSend/.exec(text)[1];
  const scrollOffsetSrc = text.includes('scrollOffsetToShowField')
    ? stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/ThreadFieldScroll.ts', import.meta.url), 'utf8'))
        .replace(/^export /gm, '')
    : '';
  const page = new Function('ScrollState', 'ScrollSource', 'TouchType', 'Edge',
    `${scrollOffsetSrc}\n${stripTypeScriptTypes(`class Page { ${methods.join('\n')}\n composerSend() { return ${onSend}; } }`)}\nreturn new Page();`,
  )(ScrollState, ScrollSource, TouchType, { Bottom: 'bottom' });
  const list = { height: options.height ?? 2000, view: options.view ?? 400, y: options.y ?? 1600 };
  const fields = options.fields ?? {};
  const end = () => Math.max(0, list.height - list.view);
  Object.assign(page, {
    place: new ThreadPlace(), list, sessionId: 's1', searching: false, searchRowId: '', scrollGeneration: 0, scrollTimer: -1, searchTimer: -1,
    revealTimer: -1, focusedFieldId: '', viewportHeight: list.view, contentHeight: list.height, keyboardUp: false,
    fieldScrolledAway: false, touchActive: false, touchDragging: false, touchStartY: 0, userScrollGesture: false,
    revealingFocusedField: false,
    followReplies: true, hasNewBelow: false, switchingToAgentId: 'codex', switchSummarize: false, sent: [],
    chooseSwitchAgent() {},
    getUIContext() {
      return {
        px2vp: (px) => px,
        getComponentUtils: () => ({
          getRectangleById: (id) => {
            if (id === `transcript:${encodeURIComponent(page.sessionId)}`) {
              return { windowOffset: { x: 0, y: 100 }, size: { width: 390, height: list.view } };
            }
            const field = fields[id];
            if (field !== undefined) {
              return { windowOffset: { x: 16, y: 100 + field.top - list.y }, size: { width: 358, height: field.height } };
            }
            return { windowOffset: { x: 0, y: 0 }, size: { width: 0, height: 0 } };
          },
        }),
      };
    },
    scroller: {
      isAtEnd: () => list.y >= end(),
      currentOffset: () => ({ xOffset: 0, yOffset: list.y }),
      scrollEdge: () => { list.y = end(); },
      scrollTo: ({ yOffset }) => { list.y = Math.max(0, Math.min(end(), yOffset)); },
    },
  });
  page.store = {
    activeDraft: { switchAgentId: 'codex', switchSummarize: false },
    sendMessage: async (_id, message) => { page.sent.push(message); return true; },
    switchSessionAgent: async (_id, _agent, message) => { page.sent.push(message); return true; },
  };
  page.scrollBy = (dy, state) => {
    const to = Math.max(0, Math.min(end(), list.y + dy));
    const moved = to - list.y;
    list.y = to;
    page.didScroll(moved, state);
  };
  page.resize = (view) => {
    list.view = view;
    if (typeof page.onViewportAreaChanged === 'function') page.onViewportAreaChanged(view);
    page.scrollBy(0, ScrollState.Idle);
  };
  page.reply = async (more) => {
    const old = { width: 390, height: list.height };
    list.height += more;
    page.contentLaidOut(old, { width: 390, height: list.height });
    await new Promise((done) => setTimeout(done, 30));
    return end() - list.y;
  };
  return page;
}

test('the keyboard closing does not stop following the reply', async () => {
  const page = conversation();
  page.resize(700);
  assert.equal(page.list.y, 1300);
  assert.equal(page.followReplies, true);
  assert.equal(await page.reply(500), 0);
});

test('the user scrolling up stops following, and coming back to the end starts it again', async () => {
  for (const state of [ScrollState.Scroll, ScrollState.Fling]) {
    const page = conversation();
    page.scrollBy(-300, state);
    assert.equal(page.followReplies, false);
    assert.equal(await page.reply(500), 800);
    page.scrollBy(100, state);
    assert.equal(page.followReplies, false);
    page.scrollBy(5000, state);
    assert.equal(page.followReplies, true);
    assert.equal(await page.reply(500), 0);
  }
});

test('a reply that grows while the user scrolls down does not stop following', async () => {
  const page = conversation();
  page.list.height += 200;
  page.toBottom();
  page.scrollBy(10, ScrollState.Fling);
  assert.equal(await page.reply(0), 0);
  assert.equal(await page.reply(500), 0);
});

test('sending goes to the end and follows the reply', async () => {
  const ways = [
    (page) => page.composerSend()('hello', 'send', []),
    (page) => page.handleSwitchAgentSend('hello', []),
    (page) => page.compactNow(),
  ];
  for (const send of ways) {
    const page = conversation();
    page.scrollBy(-900, ScrollState.Scroll);
    page.hasNewBelow = true;
    await send(page);
    assert.equal(page.sent.length, 1);
    assert.deepEqual([page.followReplies, page.hasNewBelow], [true, false]);
    page.resize(700);
    assert.equal(await page.reply(500), 0);
  }
});

test('opening the keyboard while focused on a question note keeps that field visible instead of scrolling to the end', async () => {
  // Content is 1400 tall; the question note field sits at y=900..944, with 456 vp of later content below it.
  // Before the keyboard opens, viewport is 700 tall and y=700 (at the end, followReplies=true).
  const fieldId = 'transcript:s1:q1:q-input';
  const page = conversation({
    height: 1400,
    view: 700,
    y: 700,
    fields: { [fieldId]: { top: 900, height: 44 } },
  });
  assert.equal(typeof page.onThreadFieldFocus, 'function', 'SessionDetailPage must track focused thread fields');

  // Tap the question's note field and open the keyboard (viewport shrinks from 700 to 320).
  page.onThreadFieldFocus(fieldId);
  page.keyboardUp = true;
  if (typeof page.onKeyboardChanged === 'function') page.onKeyboardChanged();
  page.resize(320);
  // Something below the question (e.g. "Bot paused" event) arrives or relayout triggers content area change.
  await page.reply(40);

  // Field must stay inside [0, 320] relative to viewport (not scrolled above top by Edge.Bottom=1120).
  const relTop = 900 - page.list.y;
  const relBottom = relTop + 44;
  assert.ok(relTop >= 0, `field scrolled above viewport top (relTop=${relTop}, y=${page.list.y})`);
  assert.ok(relBottom <= 320, `field covered by keyboard (relBottom=${relBottom}, y=${page.list.y})`);
});

test('opening the keyboard while focused on the composer still follows the latest message', async () => {
  // Viewport shrinks from 700 to 320 with no thread field focused: should stay at the end (1400 - 320 = 1080).
  const page = conversation({ height: 1400, view: 700, y: 700 });
  page.keyboardUp = true;
  if (typeof page.onKeyboardChanged === 'function') page.onKeyboardChanged();
  page.resize(320);
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(page.list.y, 1080);
});

test('after blurring the thread field, incoming replies are followed again', async () => {
  const fieldId = 'transcript:s1:q1:q-input';
  const page = conversation({
    height: 1400,
    view: 700,
    y: 700,
    fields: { [fieldId]: { top: 900, height: 44 } },
  });
  assert.equal(typeof page.onThreadFieldFocus, 'function');
  assert.equal(typeof page.onThreadFieldBlur, 'function');
  page.onThreadFieldFocus(fieldId);
  page.keyboardUp = true;
  page.resize(320);
  await new Promise((done) => setTimeout(done, 30));
  assert.ok(page.list.y < 1400 - 320);

  page.onThreadFieldBlur(fieldId);
  page.keyboardUp = false;
  page.resize(700);
  assert.equal(await page.reply(200), 0);
});

test('system keyboard-resize scrolling does not push a focused question field off the top or break post-dismiss follow', async () => {
  // Reproduces #342: question field sits at y=900..944 with later bot events down to y=1400.
  // List starts pinned to the bottom (y=700, view=700, followReplies=true).
  const fieldId = 'transcript:s1:q1:q-input';
  const page = conversation({
    height: 1400,
    view: 700,
    y: 700,
    fields: { [fieldId]: { top: 900, height: 44 } },
  });

  // Tap field (no drag), focus arrives, keyboard opens and viewport shrinks by 314vp (1099px).
  if (typeof page.onTranscriptTouch === 'function') {
    page.onTranscriptTouch({ type: TouchType.Down, touches: [{ y: 300 }] });
    page.onTranscriptTouch({ type: TouchType.Up, touches: [{ y: 300 }] });
  }
  page.onThreadFieldFocus(fieldId);
  page.keyboardUp = true;
  page.onKeyboardChanged();
  page.list.view = 386;
  page.onViewportAreaChanged(386);

  // ArkUI's keyboard-resize spring animation pushes the scroll down frame-by-frame without user drag.
  for (const step of [33, 61, 72, 60, 48, 40]) {
    if (typeof page.willScroll === 'function') {
      const veto = page.willScroll(step, ScrollState.Scroll, ScrollSource.SCROLLER_ANIMATION);
      if (veto && veto.yOffset === 0) continue;
    }
    page.scrollBy(step, ScrollState.Scroll);
  }
  page.scrollBy(0, ScrollState.Idle);
  await new Promise((done) => setTimeout(done, 30));

  const relTop = 900 - page.list.y;
  const relBottom = relTop + 44;
  assert.equal(page.fieldScrolledAway, false, 'non-user keyboard animation must not mark fieldScrolledAway');
  assert.ok(relTop >= 0, `question field pushed above top edge (relTop=${relTop}, y=${page.list.y})`);
  assert.ok(relBottom <= 386, `question field covered by keyboard (relBottom=${relBottom}, y=${page.list.y})`);
  assert.equal(page.followReplies, true, 'revealing the field must not disable followReplies after keyboard closes');

  // Also verify recovery if system scroll bypasses onWillScroll and reaches didScroll directly.
  for (const step of [80, 120, 114]) {
    page.scrollBy(step, ScrollState.Scroll);
  }
  page.scrollBy(0, ScrollState.Idle);
  await new Promise((done) => setTimeout(done, 30));
  const relTop2 = 900 - page.list.y;
  const relBottom2 = relTop2 + 44;
  assert.equal(page.fieldScrolledAway, false, 'bypassed non-user scroll must still not mark fieldScrolledAway');
  assert.ok(relTop2 >= 0 && relBottom2 <= 386, `field must recover into [0, 386] (got ${relTop2}..${relBottom2})`);
  assert.equal(page.followReplies, true, 'recovery scroll must preserve followReplies');

  // Dismiss keyboard (onBlur + keyboard hide) and verify follow-to-bottom still works on 2nd tap too.
  page.onThreadFieldBlur(fieldId);
  page.keyboardUp = false;
  page.onKeyboardChanged();
  page.resize(700);
  assert.equal(await page.reply(100), 0, 'after dismissing keyboard, list must keep following new replies');

  // Explicit user drag while focused must still stop auto-pulling back to the field.
  page.onThreadFieldFocus(fieldId);
  page.keyboardUp = true;
  page.onKeyboardChanged();
  page.list.view = 386;
  page.onViewportAreaChanged(386);
  await new Promise((done) => setTimeout(done, 30));
  if (typeof page.onTranscriptTouch === 'function') {
    page.onTranscriptTouch({ type: TouchType.Down, touches: [{ y: 200 }] });
    page.onTranscriptTouch({ type: TouchType.Move, touches: [{ y: 260 }] });
    page.onTranscriptTouch({ type: TouchType.Up, touches: [{ y: 260 }] });
  }
  page.scrollBy(-200, ScrollState.Scroll);
  assert.equal(page.fieldScrolledAway, true, 'explicit user drag must mark fieldScrolledAway');
});
