import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';

const source = readFileSync(new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url), 'utf8');
const method = name => source.match(new RegExp(`^  private ${name}\\([\\s\\S]*?^  }$`, 'm'))[0];
const onSend = /onSend: ([\s\S]*?),\n\s*onSwitchAgentSend/.exec(source)[1];
const ScrollState = { Idle: 0, Scroll: 1, Fling: 2 };
const PORTRAIT = [340, 560];
const LANDSCAPE = [680, 120];

// The page's own scroll code on a list that acts as ArkUI's Scroll does. A layout first draws the offset in to fit,
// reports that as an idle step, and only then tells the page about the new area. scrollEdge glides, which is reported
// like a fling by hand and is still under way at the next layout, unless the list is moved before.
function openThread([width, view], parity = false) {
  const timers = new Map();
  let nextTimer = 1;
  const Page = new Function('ThreadPlace', 'ScrollState', 'Edge', 'IOS_PARITY_UI', 'setTimeout', 'clearTimeout',
    `${stripTypeScriptTypes(`class Page {
      ${['cancelSearch', 'holdSearch', 'toBottom', 'toPlace', 'listLaidOut', 'contentLaidOut', 'didScroll',
        'compactNow', 'async handleSwitchAgentSend', 'jumpToOutlineEntry', 'resolvedJumpEntryId'].map(method).join('\n')}
      ${source.includes('private followToEnd(') ? method('followToEnd') : ''}
      ${source.match(/^  searchChanged\([\s\S]*?^  }$/m)[0]}
      scheduleSearch() {}
      composerSend() { return ${onSend}; }
    }`)}\nreturn Page;`,
  )(ThreadPlace, ScrollState, { Bottom: 'bottom' }, parity,
    run => { timers.set(nextTimer, run); return nextTimer++; }, id => timers.delete(id));

  const list = { width: 0, view: 0, height: 0, offset: 0, text: 2_000_000 };
  const end = () => Math.max(0, list.height - list.view);
  let glide;
  const move = (offset, state) => {
    glide = undefined;
    const dy = Math.max(0, Math.min(offset, end())) - list.offset;
    list.offset += dy;
    if (dy !== 0) page.didScroll(dy, state);
  };
  const page = Object.assign(new Page(), {
    place: new ThreadPlace(), contentHeight: 0, scrollGeneration: 0, followReplies: true, hasNewBelow: false, searching: false,
    scroller: {
      isAtEnd: () => list.offset >= end(),
      currentOffset: () => ({ xOffset: 0, yOffset: list.offset }),
      scrollEdge: () => {
        const to = end();
        move((list.offset + to) / 2, ScrollState.Fling);
        glide = () => move(to, ScrollState.Fling);
      },
      scrollTo: ({ yOffset }) => move(yOffset, ScrollState.Idle),
    },
  });
  const layout = (nextWidth, nextView) => {
    const old = { ...list };
    Object.assign(list, { width: nextWidth, view: nextView, height: list.text / nextWidth });
    glide?.();
    move(list.offset, ScrollState.Idle);
    if (list.width !== old.width || list.height !== old.height) page.contentLaidOut(old, list);
    if (list.width !== old.width || list.view !== old.view) page.listLaidOut();
    for (const [id, run] of timers) {
      timers.delete(id);
      run();
    }
  };
  layout(width, view);
  glide?.();
  return {
    page, list, layout, end,
    drag: offset => move(offset, ScrollState.Scroll),
    jump: offset => {
      page.jumpToOutlineEntry('earlier');
      move(offset, ScrollState.Idle);
      page.cancelSearch();
    },
    reply: () => { list.text += 200_000; layout(list.width, list.view); },
  };
}

// The camera's inset arrives after the new size, so the page passes through a third width each way.
function watchFullScreen(thread) {
  thread.layout(...LANDSCAPE);
  thread.layout(LANDSCAPE[0] - 80, LANDSCAPE[1]);
  thread.layout(PORTRAIT[0] - 80, PORTRAIT[1]);
  thread.layout(...PORTRAIT);
}

test('a thread at its end follows a reply that keeps growing', () => {
  const thread = openThread(PORTRAIT);
  thread.reply();
  thread.reply();
  assert.equal(thread.list.offset, thread.end());
  assert.equal(thread.page.followReplies, true);
});

test('a thread at its end is still there after a video was full screen, and follows the next reply', () => {
  const thread = openThread(PORTRAIT);
  watchFullScreen(thread);
  assert.equal(thread.list.offset, thread.end());
  thread.reply();
  assert.equal(thread.list.offset, thread.end());
});

test('a thread stopped in the middle goes back to the same place, with no sign of a new reply', () => {
  const thread = openThread(PORTRAIT);
  thread.drag(4000);
  watchFullScreen(thread);
  assert.equal(thread.list.offset, 4000);
  assert.equal(thread.page.followReplies, false);
  assert.equal(thread.page.hasNewBelow, false);
  watchFullScreen(thread);
  assert.equal(thread.list.offset, 4000);
});

test('a reply that arrives during the video is announced, and the thread still goes back', () => {
  const thread = openThread(PORTRAIT);
  thread.drag(4000);
  thread.layout(...LANDSCAPE);
  thread.reply();
  thread.layout(...PORTRAIT);
  assert.equal(thread.list.offset, 4000);
  assert.equal(thread.page.hasNewBelow, true);
});

test('the keyboard does not cover the end of a thread or stop it from following', () => {
  const thread = openThread(PORTRAIT);
  thread.layout(PORTRAIT[0], 260);
  assert.equal(thread.list.offset, thread.end());
  thread.layout(...PORTRAIT);
  thread.reply();
  assert.equal(thread.list.offset, thread.end());
});

test('a thread moved on the wide page stays where it was moved to', () => {
  const thread = openThread(PORTRAIT);
  thread.drag(4000);
  thread.layout(...LANDSCAPE);
  thread.drag(500);
  thread.layout(...PORTRAIT);
  assert.equal(thread.list.offset, 500);
});

test('a jump to an earlier entry stops the thread from following', () => {
  for (const parity of [false, true]) {
    const thread = openThread(PORTRAIT, parity);
    thread.jump(1000);
    assert.equal(thread.page.followReplies, false);
    thread.reply();
    assert.equal(thread.list.offset, 1000);
    assert.equal(thread.page.hasNewBelow, true);
  }
});

test('an idle keyboard adjustment before the new end is measured keeps following', () => {
  const thread = openThread([PORTRAIT[0], 260]);
  thread.page.didScroll(-100, ScrollState.Idle);
  thread.list.offset -= 200;
  thread.page.didScroll(-200, ScrollState.Idle);
  thread.layout(...PORTRAIT);
  thread.reply();
  assert.equal(thread.page.followReplies, true);
  assert.equal(thread.list.offset, thread.end());
});

test('a fling toward a growing reply keeps following until the reader scrolls up', () => {
  const thread = openThread(PORTRAIT);
  thread.list.height += 200;
  thread.page.didScroll(10, ScrollState.Fling);
  assert.equal(thread.page.followReplies, true);
  thread.page.didScroll(-10, ScrollState.Fling);
  assert.equal(thread.page.followReplies, false);
  thread.drag(thread.end() - 10);
  assert.equal(thread.page.followReplies, false);
  thread.drag(thread.end());
  assert.equal(thread.page.followReplies, true);
});

test('sending resumes following and preserves the source of the message', async () => {
  const ways = [
    [page => page.composerSend()('draft', 'send', []), 'draft', true],
    [page => page.composerSend()('suggestion', 'now', [], false), 'suggestion', false],
    [page => page.handleSwitchAgentSend('switch', []), 'switch', true],
    [page => page.compactNow(), '/compact', undefined],
    [page => page.composerSend()('with summary', 'send', [], true, true), 'with summary', true, true],
  ];
  for (const [send, text, fromDraft, compact = false] of ways) {
    const thread = openThread(PORTRAIT);
    const sent = [];
    thread.page.store = {
      activeDraft: { switchAgentId: 'agent' },
      sendMessage: async (...args) => { sent.push([args[1], args[4], args[5] ?? false]); return true; },
      switchSessionAgent: async (...args) => { sent.push([args[2], args[7], false]); return true; },
    };
    thread.drag(1000);
    thread.reply();
    assert.equal(thread.page.hasNewBelow, true);
    await send(thread.page);
    assert.deepEqual(sent, [[text, fromDraft, compact]]);
    assert.equal(thread.page.hasNewBelow, false);
    thread.layout(...PORTRAIT);
    assert.equal(thread.list.offset, thread.end());
    thread.reply();
    assert.equal(thread.list.offset, thread.end());
    thread.drag(2000);
    thread.reply();
    assert.equal(thread.list.offset, 2000);
  }
});
