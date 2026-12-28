import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const at = (path) => new URL(`../main/ets/${path}`, import.meta.url);
const { headerButtonIconOnly } = existsSync(at('state/BotHeaderFit.ts')) ? await import(at('state/BotHeaderFit.ts')) : {};

const phone = { header: 360, taken: 132, title: 200, titleRoom: 90, button: 60 };

test('the button of a Bot chat keeps its words while the title has room for six characters', () => {
  assert.equal(headerButtonIconOnly(phone), false);
  assert.equal(headerButtonIconOnly({ ...phone, button: 138 }), false, 'just enough');
  assert.equal(headerButtonIconOnly({ ...phone, button: 139 }), true);
  assert.equal(headerButtonIconOnly({ ...phone, titleRoom: 180 }), true, 'the largest text');
  assert.equal(headerButtonIconOnly({ ...phone, header: 270 }), true, 'a narrow column');
});

test('a short title asks for no more than it needs', () => {
  assert.equal(headerButtonIconOnly({ ...phone, titleRoom: 180, title: 30 }), false);
});

test('nothing shrinks before the header was measured', () => {
  assert.equal(headerButtonIconOnly({ ...phone, header: 0 }), false);
});

test('the button is as wide as what is in it', () => {
  const source = readFileSync(at('components/BotAVComponents.ets'), 'utf8');
  const start = source.indexOf('export struct BotStatusCapsuleButton');
  const button = source.slice(start, source.indexOf('@Component', start));
  assert.ok(start > 0 && !button.includes(".width('100%')"), 'a part as wide as its parent takes the whole header');
});

test('the strip for running tasks has a place of its own above the bar, the question card and the composer', () => {
  const page = readFileSync(at('pages/SessionDetailPage.ets'), 'utf8');
  const strip = page.indexOf('BotLiveWorkStrip({');
  const transcriptEnd = page.indexOf("}.width('100%').layoutWeight(1);\n        if (this.isComputerUseLive())");
  assert.ok(transcriptEnd > 0 && strip > transcriptEnd, 'below the messages');
  assert.ok(strip < page.indexOf('RequestDock({'), 'above the card');
  const chat = readFileSync(at('pages/BotChatPage.ets'), 'utf8');
  assert.equal(chat.split('BotLiveWorkStrip({').length - 1, 1, 'only the empty chat draws its own');
});

test('a long title is shortened before its arrow, which stays beside the button', () => {
  const page = readFileSync(at('pages/BotChatPage.ets'), 'utf8');
  const bar = page.slice(page.indexOf('private NavBar('), page.indexOf('private StatusBanners('));
  const title = bar.slice(bar.indexOf('Text(this.currentChatDisplayTitle())'), bar.indexOf('this.hostName()'));
  assert.ok(title.includes(".width('100%')"), 'a row without a width does not shorten the title');
});

test('the strip for running tasks makes room for the keyboard', () => {
  const page = readFileSync(at('pages/SessionDetailPage.ets'), 'utf8');
  assert.ok(page.includes('if (this.botWork !== undefined && !this.keyboardUp) {'));
});

test('without any bar the strip keeps clear of the edge of the screen', () => {
  const page = readFileSync(at('pages/SessionDetailPage.ets'), 'utf8');
  const last = page.lastIndexOf('} else if (this.botWork !== undefined) {');
  assert.ok(last > page.indexOf('BotLiveWorkStrip({'));
  assert.ok(page.slice(last, last + 260).includes('.height(this.bottomInset)'));
});
