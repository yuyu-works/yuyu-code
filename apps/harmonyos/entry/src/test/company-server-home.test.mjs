// What the home says about the company server in use while no team is open there, and what the page of a team says
// about it while something is in the way.

import test from 'node:test';
import assert from 'node:assert/strict';
import { controls, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { soon, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { Pages } from './team-pages.mjs';

const NONE = '这里还没有你的团队';
const teams = (answer) => ({ servers: [], openTeam: '', answer });
const press = (page, label) => controls(page).find((control) => control.label === label).press();
const labels = (page) => controls(page).map(({ label }) => label);

test('there are no teams once the server has said so, and not before', async () => {
  const pages = new Pages();
  const page = pages.open('CompanyServerHome', { teamState: teams('waiting') });
  assert.deepEqual([textOn(page).includes('正在连接…'), textOn(page).includes(NONE)], [true, false]);
  assert.deepEqual(labels(page), ['回到我的电脑']);
  page.teamState = teams('failed');
  assert.deepEqual([textOn(page).includes('连不上山雀内网'), textOn(page).includes(NONE)], [true, false]);
  assert.deepEqual(labels(page), ['再试一次', '回到我的电脑']);
  page.teamState = teams('told');
  assert.ok(textOn(page).includes(NONE));
  // With teams switched off nobody asks, so there is nothing to wait for.
  page.teamState = null;
  assert.ok(textOn(page).includes(NONE));
});

test('trying again asks for the server, the sign-in and the teams, once', async () => {
  let done;
  const app = { desk: { state: () => teams('failed'), refresh: () => new Promise((resolve) => { done = resolve; }) } };
  const pages = new Pages(app);
  const page = pages.open('CompanyServerHome');
  press(page, '再试一次');
  assert.deepEqual(labels(page), ['回到我的电脑']);
  await until(() => done !== undefined);
  assert.deepEqual(pages.did, ['check the server', 'refresh the account zh-CN']);
  done();
  await soon();
  assert.deepEqual(labels(page), ['再试一次', '回到我的电脑']);
  press(page, '回到我的电脑');
  assert.equal(pages.did.at(-1), 'back to my computers');
});

test('on the page of a team only what is in the way is said', () => {
  const pages = new Pages();
  const card = (changes = {}) => pages.open('CompanyServerHome', { asCard: true, teamState: teams('told'), ...changes });
  assert.equal(textOn(card()), '');
  assert.equal(textOn(card({ teamState: teams('waiting') })), '');
  // What was saved can still be read without the server.
  const offline = { hostNetwork: '' };
  assert.equal(textOn(card({ ...offline, hasSaved: true })), '');
  assert.deepEqual(labels(card(offline)), ['再试一次']);
  const ended = { status: 'signedOut', busy: false, reading: null, error: 'expired' };
  for (const hasSaved of [true, false]) {
    const page = card({ account: ended, hasSaved });
    assert.ok(textOn(page).includes('重新登录'), textOn(page));
    press(page, '登录');
    assert.equal(pages.did.pop(), 'sign in');
  }
  const opened = [];
  const page = card({
    instanceState: { ...pages.company, certAlert: { recordId: 'shanque' } }, hasSaved: true,
    onOpenVerifyCert: (origin) => opened.push(origin),
  });
  controls(page)[0].press();
  assert.deepEqual(opened, ['https://yuyu.shanque.example']);
  const endsSoon = card({ account: { ...pages.account, sessionEndsAt: Date.now() + 40 * 60_000 }, hasSaved: true });
  press(endsSoon, '现在登录');
  assert.equal(pages.did.pop(), 'sign in');
});
