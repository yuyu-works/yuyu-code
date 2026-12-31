import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { load } from './ets-page.mjs';

import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  AnswerNotShown, DrawnItem, ReviewDesk, SECOND_TAP_MS, SecondTap,
  pagerIndex, requestTakes, sendAnswer,
} from '../main/ets/index.ts';

const item = (key, ask = key) => ({ key, ask });
const queue = (...keys) => keys.map((key) => item(key));
/** A tap on a button of `it`, on a screen that shows what the desk says. */
const answers = (desk, it, live) => desk.mayAnswer(it, desk.view.item && desk.idOf(desk.view.item), live);
const deskOn = (key, items) => {
  const desk = new ReviewDesk((it) => it.key, (it) => it.ask, (it, sentTo) => it.ask === sentTo);
  desk.open(key, items);
  return desk;
};

/** The position and the item always name the same entry of the queue. */
function shows(desk, items, key) {
  assert.equal(desk.view.item?.key, key);
  assert.equal(desk.view.index, items.findIndex((it) => it.key === key));
  assert.equal(desk.view.count, items.length);
  assert.equal(desk.view.gone, false);
}

test('the arrows move the item shown together with its position, around both ends', () => {
  const items = queue('a', 'b', 'c');
  const desk = deskOn('a', items);
  desk.step(1, items);
  shows(desk, items, 'b');
  desk.step(1, items);
  desk.step(1, items);
  shows(desk, items, 'a');
  desk.step(-1, items);
  shows(desk, items, 'c');
});

test('after an answer the page shows the next item, and only its buttons may send', () => {
  const items = queue('a', 'b', 'c');
  const desk = deskOn('b', items);
  const rest = queue('a', 'c');
  assert.equal(desk.moveOn('b', rest), true);
  shows(desk, rest, 'c');
  assert.equal(answers(desk, items[1], rest), false);
  assert.equal(answers(desk, rest[1], rest), true);

  // One put off stays in the queue, at its end.
  const later = queue('a', 'b', 'c');
  desk.open('a', later);
  const putOff = queue('b', 'c', 'a');
  assert.equal(desk.moveOn('a', putOff), true);
  shows(desk, putOff, 'b');

  const last = deskOn('a', queue('a'));
  assert.equal(last.moveOn('a', []), false);
  assert.deepEqual({ ...last.view }, { index: -1, count: 0, gone: false });
});

test('an answer that comes back late leaves the item the user went to', () => {
  const items = queue('a', 'b', 'c');
  const desk = deskOn('a', items);
  desk.step(1, items);
  desk.step(1, items);
  const rest = queue('b', 'c');
  assert.equal(desk.moveOn('a', rest), true);
  shows(desk, rest, 'c');
});

test('a queue that changes on the computer keeps the item and corrects its position', () => {
  const desk = deskOn('b', queue('a', 'b'));
  const grown = queue('x', 'y', 'a', 'b');
  desk.refresh(grown);
  shows(desk, grown, 'b');
  desk.refresh(queue('b'));
  shows(desk, queue('b'), 'b');
});

test('an item handled elsewhere is not replaced by another one', () => {
  const items = queue('a', 'b', 'c');
  const desk = deskOn('b', items);
  const rest = queue('a', 'c');
  assert.equal(answers(desk, items[1], rest), false, 'the queue read at the tap has it no longer');
  desk.refresh(rest);
  assert.deepEqual({ ...desk.view }, { index: -1, count: 2, gone: true });
  assert.equal(answers(desk, items[1], items), false);
  desk.step(1, rest);
  shows(desk, rest, 'c');

  desk.open('b', items);
  desk.refresh(rest);
  desk.step(-1, rest);
  shows(desk, rest, 'a');

  // It waits again, for example once its computer is back.
  desk.open('b', items);
  desk.refresh(rest);
  desk.refresh(items);
  shows(desk, items, 'b');
});

test('an item stays while its own answer is being sent', () => {
  const items = queue('a', 'b');
  const desk = deskOn('a', items);
  desk.refresh(queue('b'), true);
  assert.equal(desk.view.item.key, 'a');
  desk.refresh(queue('b'));
  assert.equal(desk.view.gone, true);
});

test('opening another queue invalidates the previous item', () => {
  const all = queue('p1', 'd1', 'd2');
  const desk = deskOn('p1', all);
  const deliveries = queue('d1', 'd2');
  desk.open('', deliveries);
  shows(desk, deliveries, 'd1');
  assert.equal(answers(desk, all[0], deliveries), false);
});

test('nothing is sent once the computer asks something else under the same key', () => {
  const before = [item('a', 'ask-1')];
  const after = [item('a', 'ask-2')];
  const desk = deskOn('a', before);
  assert.equal(answers(desk, before[0], before), true);
  assert.equal(answers(desk, before[0], after), false);
  desk.refresh(after);
  assert.equal(answers(desk, before[0], after), false);
  assert.equal(answers(desk, after[0], after), true);
});

test('a session row becomes its first request once the requests are read', () => {
  const desk = deskOn('h/s', queue('h/s', 'z'));
  const read = queue('z', 'h/s::r1', 'h/s::r2');
  desk.refresh(read);
  shows(desk, read, 'h/s::r1');
  desk.refresh(queue('z', 'h/s::r2'));
  assert.equal(desk.view.gone, true);
});

/** The page around the desk: what is drawn, and what reaches the computer. */
function pageOn(key, items) {
  const desk = deskOn(key, items);
  const drawn = new DrawnItem();
  const wire = new LiveSessions('host');
  const sent = [];
  let title = drawn.enter(desk.idOf(desk.view.item));
  return {
    desk, drawn, sent,
    /** ArkUI draws the title of the item the desk shows. */
    draw() {
      const before = title;
      title = drawn.enter(desk.idOf(desk.view.item));
      drawn.leave(before);
    },
    /** Allow once on the buttons of `it`, for the request `sentTo`. */
    allow(it, sentTo = it.ask) {
      const check = (to) => {
        if (!desk.maySend(it, drawn.id, to)) throw new AnswerNotShown('changed');
      };
      return sendAnswer(sentTo, check, async () => {
        sent.push(wire.respond('s', sentTo, 'allow-once'));
      });
    },
  };
}

test('nothing is sent while the screen still shows the item before', async () => {
  const items = queue('question', 'rm -rf .cache');
  const page = pageOn('question', items);
  page.desk.step(1, items);
  // The buttons are those of the second item, the title is still the first one's.
  assert.equal(page.desk.mayAnswer(items[1], page.drawn.id, items), false);
  await assert.rejects(page.allow(items[1]), AnswerNotShown);
  assert.deepEqual(page.sent, []);

  page.draw();
  await page.allow(items[1]);
  assert.equal(page.sent.length, 1);
  assert.equal(page.sent[0].method, 'permissions.respond');
  assert.equal(page.sent[0].params.requestId, 'rm -rf .cache');
});

test('nothing is sent from buttons left over from the item before, or to another request', async () => {
  const items = queue('a', 'b');
  const page = pageOn('a', items);
  page.desk.step(1, items);
  page.draw();
  await assert.rejects(page.allow(items[0]), AnswerNotShown);
  await assert.rejects(page.allow(items[1], 'a'), AnswerNotShown);
  assert.deepEqual(page.sent, []);
});

test('nothing is sent while no title is on the screen', async () => {
  const items = queue('a');
  const page = pageOn('a', items);
  page.drawn.leave(1);
  await assert.rejects(page.allow(items[0]), AnswerNotShown);
  assert.deepEqual(page.sent, []);
});

test('a title that goes away late does not take the next one with it', () => {
  const drawn = new DrawnItem();
  const first = drawn.enter('a');
  const second = drawn.enter('b');
  drawn.change(first, 'c');
  drawn.leave(first);
  assert.equal(drawn.id, 'b');
  drawn.change(second, 'd');
  assert.equal(drawn.id, 'd');
  drawn.leave(second);
  assert.equal(drawn.id, undefined);
});

const source = (path) => readFileSync(new URL(`../../../entry/src/main/ets/${path}`, import.meta.url), 'utf8');

test('every answer given on the detail page is checked where it is sent', () => {
  const store = source('state/AppStore.ets');
  for (const [wire, id] of [
    ['botDeliveryAction', 'requestId'], ['answerBotChannelReply', 'replyId'],
  ]) {
    const calls = store.match(new RegExp(`[^\\n]*\\n[^\\n]*client\\.call\\(client\\.wire\\.${wire}\\(`, 'g'));
    assert.equal(calls.length, 1, wire);
    assert.ok(calls[0].includes(`sendAnswer(${id}, check, `), wire);
  }
  const inbox = store.slice(store.indexOf('async answerAgentInbox('), store.indexOf('async archiveAgentInbox('));
  assert.match(inbox, /check\?\.\(id\);[\s\S]*?this\.inboxWrites\.add\(writeKey\)/);
  assert.match(inbox, /const valid = [\s\S]*?!unlocked\(\) \|\| !current\(\)[\s\S]*?check\?\.\(id\)/);
  assert.match(inbox, /client\.wire\.archiveAgentInbox\(id\) : client\.wire\.answerAgentInbox\(id, answer, label\),\s*undefined, valid, 'noReplay'/);
  assert.match(inbox, /if \(!receipt \|\| receipt\.id !== id \|\| receipt\.sessionId !== prev\.sessionId/);
  assert.match(store, /return this\.answerAgentInbox\(hostId, id, 'archive', 'Archived', check\)/);
  const approval = store.slice(store.indexOf('private async callSessionApprovalWithBotWorkFallback('));
  assert.match(approval, /sendAnswer\(requestId, check, \(\): Promise<LiveSessionUpdate> =>\s*primaryTarget\.client\.call\(/);
  // Both permission entry points share one sender. Each must forward the check that guards the wire call.
  for (const method of ['resolvePermission', 'resolvePermissionOutcome']) {
    const start = store.indexOf('async ' + method + '(');
    const body = store.slice(start, store.indexOf('\n  }', start));
    assert.ok(body.includes('this.sendPermissionChoice(sessionId, requestId, optionId, note, check)'), method);
  }
  const page = source('yuyu/parity/YuyuInboxDetailPage.ets');
  for (const send of ['archiveAgentInbox', 'answerAgentInbox', 'laterAgentInbox', 'botDeliveryAction', 'replyToCompletedInbox']) {
    const calls = page.match(new RegExp(`store\\.${send}\\([^;]*;`, 'g'));
    assert.ok(calls.length > 0 && calls.every((call) => call.includes('this.checkFor(item)')), send);
  }
  // The form's option now uses the same outcome-returning sender as plan and permission.
  // Direct calls build the check in place. Each card callback must forward the check it receives.
  assert.match(page, /if \(!await send\(this\.checkFor\(item\)\)\) return;/);
  assert.doesNotMatch(page, /store\.resolvePermission\(/);
  for (const send of ['submitQuestion', 'submitElicitationForm', 'resolvePermissionOutcome']) {
    const calls = [...page.matchAll(new RegExp(`store\\.${send}\\([^;]*;`, 'g'))];
    assert.equal(calls.length, send === 'resolvePermissionOutcome' ? 3 : 1, send);
    let viaCard = 0;
    for (const call of calls) {
      if (call[0].includes('this.checkFor(item)')) continue;
      assert.match(call[0], /, check\);$/);
      const before = page.slice(0, call.index);
      assert.match(before.slice(before.lastIndexOf('this.answerOnCard(')),
        /^this\.answerOnCard\(item, async \(check: AnswerCheck\)[^}]*$/);
      viaCard++;
    }
    assert.equal(viaCard, 1, send);
  }
  for (const card of ['RequestDock', 'BotChannelReplyCard', 'BotWorkRequestCard']) {
    const at = page.indexOf(`      ${card}({`);
    assert.ok(page.slice(at, page.indexOf('\n      });', at)).includes('check: this.checkFor(item),'), card);
  }
  assert.match(page, /discardQuestion\([\s\S]*?this\.lang, this\.checkFor\(item\)\)/);

  const dock = source('components/RequestDock.ets');
  const sends = dock.slice(dock.indexOf('private async runAction('), dock.indexOf('private currentDecisionEntry('));
  assert.equal(sends.match(/this\.confirmShown\(req(?:\b|,)/g).length, sends.match(/private async /g).length);
});

test('the title on the screen names the item it draws', () => {
  const title = source('components/ReviewItemTitle.ets');
  assert.match(title, /@Prop @Watch\('onItemChanged'\) itemId: string;/);
  assert.match(title, /this\.drawn\?\.enter\(this\.itemId\)/);
  assert.match(title, /this\.drawn\?\.leave\(this\.token\)/);
  const page = source('yuyu/parity/YuyuInboxDetailPage.ets');
  assert.match(page, /ReviewItemTitle\(\{\s*title: reviewItemTitle\(item, this\.lang\),\s*itemId: this\.desk\.idOf\(item\),/);
});

// ArkUI builds the page once: a builder keeps the values it was called with. The queue or the item
// handed down from build() is what left the first item, and its buttons, on the page.
test('the Overview pages draw from their state, not from values handed to the root builder', () => {
  const page = (name) => readFileSync(new URL(`../../../entry/src/main/ets/yuyu/parity/${name}.ets`, import.meta.url), 'utf8');
  const detail = source('yuyu/parity/YuyuInboxDetailPage.ets');
  assert.match(detail, /ForEach\(\s*this\.stageItems\(\),\s*\(item: UnifiedReviewItem\) => \{ this\.Stage\(item\); \},\s*\(item: UnifiedReviewItem\): string => `\$\{this\.redraws\}\/\$\{reviewItemRevision\(/);
  const stage = detail.slice(detail.indexOf('private Stage('), detail.indexOf('private ContextSheetBuilder('));
  const scroll = detail.slice(detail.indexOf('private DetailStageScroll('), detail.indexOf('private StageHeader('));
  assert.match(stage, /this\.DetailStageScroll\(item\);/);
  assert.match(stage, /&& !this\.scrollActions\(\)\) {\s*this\.StickyActionDock\(item\);/);
  assert.match(scroll, /&& this\.scrollActions\(\)\) {\s*this\.StickyActionDock\(item\);/);
  assert.doesNotMatch(detail.replace(stage, '').replace(scroll, ''), /this\.(DetailStageScroll|StickyActionDock)\(/);
  for (const source of [detail, page('YuyuNeedPage')]) {
    const root = source.slice(source.indexOf('\n  build() {'), source.indexOf('\n  @Builder', source.indexOf('\n  build() {')));
    assert.doesNotMatch(root, /buildUnifiedReviewItems|queueItems/);
  }
});

// A Flex that may wrap leaves a gap after the last button of a row, so the row ends short of the
// dock's edge. Only the line that needs a second row may wrap, and it is wider by that gap.
test('the dock buttons reach both edges, in one row and in several', () => {
  const row = readFileSync(
    new URL('../../../entry/src/main/ets/components/DockActionRow.ets', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(row, /Flex\(\{\s*wrap: FlexWrap\.Wrap/);
  assert.match(
    row,
    /line === 'other' && !this\.fitsOneRow\(this\.otherActions\(\)\) \? FlexWrap\.Wrap : FlexWrap\.NoWrap/,
  );
  assert.match(row, /this\.wrapOf\(line\) === FlexWrap\.Wrap && this\.rowWidth > 0 \? this\.rowWidth \+ BUTTON_GAP : '100%'/);
  assert.match(row, /\.width\(this\.lineWidth\(line\)\)/);
});

test('a pager stays on the item shown, and takes the one in its place once that is gone', () => {
  assert.equal(pagerIndex(['new', 'a', 'b'], 'a', 0), 1);
  assert.equal(pagerIndex(['a', 'c'], 'b', 1), 1);
  assert.equal(pagerIndex(['a'], 'b', 1), 0);
  assert.equal(pagerIndex([], 'b', 1), 0);
});

test('a request takes only the answers sent with one of its own ids', () => {
  const request = { id: 'p-1', entryId: 'e-1', kind: 'permission', entry: { permission: { requestId: 'r-1' } } };
  assert.ok(['p-1', 'e-1', 'r-1'].every((id) => requestTakes(request, id)));
  assert.ok(!requestTakes(request, 'r-2'));
  assert.ok(!requestTakes(request, ''));
  const delivery = { id: 'd-1', entryId: 'e-2', kind: 'bot_delivery', entry: { botDelivery: { requestId: 'q-1' } } };
  assert.ok(requestTakes(delivery, 'q-1'));
});

test('the panel of waiting requests draws one item as a whole and checks every answer', () => {
  const sheet = source('components/RequestSheet.ets');
  assert.match(sheet, /ForEach\(\[this\.current\(\)!\], \(item: NeedItem\) => \{\s*this\.ItemPage\(item\);\s*\}, \(item: NeedItem\): string => this\.revisionOf\(item\)\);/);
  const revision = sheet.slice(sheet.indexOf('private revisionOf('), sheet.indexOf('private checkFor('));
  assert.ok(['this.redraws', 'this.answerIdOf(item)', 'item.title', 'item.hostOnline'].every((part) => revision.includes(part)));
  const drawn = sheet.slice(sheet.indexOf('private JustSaidBlock('), sheet.indexOf('  private Pager() {'));
  assert.ok(drawn.includes('private ItemPage('), 'the page of an item is in this part');
  assert.ok(!drawn.includes('this.current()'), 'the page of an item reads only that item');
  assert.match(drawn, /ReviewItemTitle\(\{\s*title: item\.title,\s*itemId: this\.answerIdOf\(item\),/);

  for (const card of ['RequestDock', 'BotChannelReplyCard', 'BotWorkRequestCard', 'BotDeliveryCard']) {
    const at = sheet.indexOf(`        ${card}({`);
    assert.ok(at > 0 && sheet.slice(at, sheet.indexOf('\n        });', at)).includes('check: this.checkFor(item),'), card);
  }
  assert.equal(sheet.match(/sendAnswer\(entryId, check, /g).length, 2);
  assert.match(sheet, /check: this\.compareCheck,/);
  const delivery = source('components/BotThreadCardsV2.ets');
  assert.match(delivery, /botDeliveryAction\(this\.hostId, this\.entry\.requestId, action, undefined, this\.check\)/);
});

test('the second tap of a double tap does not answer the request that came up in between', () => {
  const tap = new SecondTap();
  tap.choose('a');
  assert.ok(!tap.drops('a', 1000), 'the first request is answered at once');
  tap.show('b', 1100);
  assert.ok(tap.drops('b', 1100) && tap.drops('b', 1100 + SECOND_TAP_MS - 1));
  assert.ok(!tap.drops('b', 1100 + SECOND_TAP_MS));
  tap.show('b', 5000);
  assert.ok(!tap.drops('b', 5000), 'the same request shown again does not wait again');
  assert.ok(tap.drops('c', 6000), 'also when nobody said that another one shows');
  tap.choose('d');
  assert.ok(!tap.drops('d', 6001), 'one the user went to is answered at once');
});

test('the panel and the bottom of a session drop the second tap where an answer is sent', () => {
  const sheet = source('components/RequestSheet.ets');
  const check = sheet.slice(sheet.indexOf('private checkFor('), sheet.indexOf('private async answerOnCard('));
  assert.match(check, /if \(this\.secondTap\.drops\(id, Date\.now\(\)\)\) throw new AnswerNotShown\(''\);\s*return;/);
  assert.match(sheet, /this\.shownId = id;\s*this\.secondTap\.show\(this\.shownAnswerId\(\), Date\.now\(\)\);/);
  assert.match(sheet, /this\.shownId = this\.pagerId\(this\.items\(\)\[next\]\);\s*this\.secondTap\.choose\(this\.shownAnswerId\(\)\);/);
  const dock = source('components/RequestDock.ets');
  assert.match(dock, /if \(allow && this\.secondTap\.drops\(requestAnswerId\(req\), Date\.now\(\)\)\) throw new AnswerNotShown\(''\);/);
  assert.match(dock, /this\.secondTap\.appear\(answerId, Date\.now\(\)\);/);
  assert.match(dock, /this\.secondTap\.appear\(requestAnswerId\(req\), Date\.now\(\)\);/);
  assert.match(dock, /this\.syncActiveRequestState\(\);\s*this\.secondTap\.choose\(this\.lastRequestId\);/);
  const botViews = source('components/BotApprovalViews.ets');
  for (const name of ['BotNeedsApprovalCard', 'BotWorkApprovalDock']) {
    const view = botViews.split('export struct ' + name + ' {')[1].split('export struct ')[0];
    // Opening now calls the same handler as an item change. Check both entry paths and Expand.
    assert.match(view, /aboutToAppear\(\): void \{[^}]*this\.onItemsChanged\(\);/);
    assert.match(view, /onItemsChanged\(\): void \{[\s\S]*?this\.pause\.show\(asked\);[\s\S]*?this\.secondTap\.appear\(id, Date\.now\(\)\);/);
    assert.match(view, /private setOpen\(open: boolean\)[\s\S]*?if \(open\) \{[^}]*this\.secondTap\.appear\(id, Date\.now\(\)\);/);
    assert.match(view, /if \(approve && this\.secondTap\.drops\(expectedId, Date\.now\(\)\)\) throw new AnswerNotShown\(''\);/);
  }
});

test('SecondTap.appear pauses the first popup and re-arms after Expand while choose stays immediate', () => {
  const tap = new SecondTap();
  tap.appear('first', 1000);
  assert.equal(tap.drops('first', 1000), true, 'first auto-appearing request pauses immediately');
  assert.equal(tap.drops('first', 1000 + SECOND_TAP_MS - 1), true);
  assert.equal(tap.drops('first', 1000 + SECOND_TAP_MS), false);
  // Expanding the same request re-arms the cooldown so a double-tap on Expand cannot hit Allow.
  tap.appear('first', 2000);
  assert.equal(tap.drops('first', 2050), true, 'tap right after Expand is dropped');
  assert.equal(tap.drops('first', 2000 + SECOND_TAP_MS), false);
  // User-chosen item answers immediately.
  tap.choose('picked');
  assert.equal(tap.drops('picked', 2001), false);
});

test('SecondTap reports remainingMs/isCooling and UI cooldown visually disables Allow then auto-restores', () => {
  const tap = new SecondTap();
  tap.appear('req-1', 1000);
  assert.equal(tap.isCooling('req-1', 1000), true);
  assert.equal(tap.remainingMs('req-1', 1200), SECOND_TAP_MS - 200);
  assert.equal(tap.isCooling('req-1', 1000 + SECOND_TAP_MS), false);
  assert.equal(tap.remainingMs('req-1', 1000 + SECOND_TAP_MS), 0);
  assert.equal(tap.isCooling('req-other', 1000), false, 'isCooling must not mutate state for another id');
  tap.choose('req-1');
  assert.equal(tap.isCooling('req-1', 1000), false);
  assert.equal(tap.remainingMs('req-1', 1000), 0);

  for (const rel of [
    'components/RequestDock.ets',
    'components/BotApprovalViews.ets',
    'components/SwarmLanesView.ets',
  ]) {
    const src = readFileSync(new URL(`../../../entry/src/main/ets/${rel}`, import.meta.url), 'utf8');
    assert.match(src, /remainingMs\(/, `${rel} must schedule auto-restore timer using remainingMs`);
    assert.match(src, /isCooling\(/, `${rel} must reflect visual disabled state via isCooling`);
  }
});

test('a sheet answer belongs to the request that was actually drawn', async () => {
  const { RequestSheet } = load('components/RequestSheet.ets', {
    ...kit, ownAnswers: new kit.OwnAnswers(), overviewStrings: () => ({ detailItemChanged: 'changed' }),
  });
  for (const kind of ['questions', 'mcp_ask']) {
    const entry = kind === 'questions' ? { question: { requestId: 'q' } } :
      { permission: { requestId: 'p', elicitation: { url: 'https://example.org' } } };
    const request = { kind, entry, id: 'r', entryId: 'e' };
    const item = { id: 'row', hostId: 'h', sessionId: 'h/s', hostOnline: true, request };
    const sheet = Object.assign(new RequestSheet.struct(), {
      current: () => item, pagerCurrent: () => true, store: { pendingAsksBySession: {}, showToast() {} },
    });
    const id = kind === 'questions' ? 'q' : 'p';
    sheet.drawn.enter(sheet.answerIdOf(item));
    sheet.secondTap.choose(sheet.shownAnswerId());
    const link = kind === 'mcp_ask' ? sheet.linkFor(item, request) : undefined;
    const check = link?.check ?? sheet.checkFor(item);
    const sent = [];
    const answer = () => sendAnswer(id, check, async () => sent.push(id));
    await answer();
    if (link) {
      assert.equal(link.current(), true);
      entry.permission.elicitation.url += '/new';
      assert.equal(link.current(), false);
    } else entry.question.requestId = 'new';
    await assert.rejects(answer, AnswerNotShown);
    assert.deepEqual(sent, [id]);
  }
});
