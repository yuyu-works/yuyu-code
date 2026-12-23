// What the user gets to see when a company server ends a sign-in, holds it up or cannot be reached:
// every answer it can give to a renewal, from the server to the page, in both languages.

import test from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, MINUTE, reply, SECOND, TOKEN, withPhone } from '../../../yuyu_kit/src/test/company-server.mjs';
import { resolveCompanyAccountPageState, resolveCompanyServerStatus } from '../main/ets/yuyu/YuyuInstanceText.ts';

/** The title, the buttons and what the list of servers says, in Chinese and in English. */
const PAGES = {
  signedIn: [
    ['Shanque', '', '', '公司服务器 · 还没有团队'],
    ['Shanque', '', '', 'Company server · No teams yet'],
  ],
  expired: [
    ['Shanque 的登录过期了', '登录', '', '要重新登录'],
    ['Your Shanque sign-in expired', 'Sign in', '', 'Sign in again'],
  ],
  noAccess: [
    ['你的公司账号不能再用 Shanque 了', '回到我的电脑', '重新登录', '不能再用了'],
    ['Your company account can’t use Shanque anymore', 'Back to my computer', 'Sign in again', 'No access'],
  ],
  signedOutForSafety: [
    ['为了安全，这台设备退出了 Shanque', '登录', '', '要重新登录'],
    ['This device was signed out of Shanque to stay safe', 'Sign in', '', 'Sign in again'],
  ],
  signedOutElsewhere: [
    ['这台设备已经退出 Shanque', '登录', '', '要重新登录'],
    ['This device was signed out of Shanque', 'Sign in', '', 'Sign in again'],
  ],
  signedOutByAdmin: [
    ['管理员让你退出了 Shanque', '登录', '', '要重新登录'],
    ['An admin signed you out of Shanque', 'Sign in', '', 'Sign in again'],
  ],
  accountOff: [
    ['你在 Shanque 的账号停用了', '', '', '账号停用了'],
    ['Your Shanque account is turned off', '', '', 'Account turned off'],
  ],
  tooOld: [
    ['先更新鱼鱼 Code', '再检查一次', '', '要先更新鱼鱼 Code'],
    ['Update Yuyu Code first', 'Check again', '', 'Update Yuyu Code first'],
  ],
  unconfirmed: [
    ['暂时没法确认你的登录', '再试一次', '重新登录', '没法确认登录'],
    ['Can’t confirm your sign-in right now', 'Try again', 'Sign in again', 'Can’t confirm sign-in'],
  ],
  serverError: [
    ['Shanque 出了点问题', '再试一次', '重新登录', '连不上'],
    ['Something went wrong on Shanque', 'Try again', 'Sign in again', 'Can’t connect'],
  ],
  offline: [
    ['连不上 Shanque', '再试一次', '', '连不上'],
    ['Can’t connect to Shanque', 'Try again', '', 'Can’t connect'],
  ],
  wrongServer: [
    ['没登录成功', '再试一次', '', '登录没完成'],
    ['Couldn’t sign in', 'Try again', '', 'Sign-in didn’t finish'],
  ],
};

function pageOf({ clock, phone }, language, personalAllowed = true) {
  const { status, error, reading, accessTrouble, sessionEndsAt } = phone.state;
  return resolveCompanyAccountPageState({
    serverName: 'Shanque', loginHost: 'sso.corp.example', minimumVersion: '1.5.0', currentVersion: '1.4.0',
    hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false, personalAllowed, nowMs: clock.now,
    accountStatus: status, accountError: error, hasProfile: reading !== null, accessTrouble, sessionEndsAtMs: sessionEndsAt,
  }, language);
}

function assertShows(at, name) {
  const { status, error, accessTrouble } = at.phone.state;
  const shown = ['zh-CN', 'en'].map((language) => {
    const page = pageOf(at, language);
    const line = resolveCompanyServerStatus({
      hasCertAlert: false, clientUpgradeRequired: false, policyBlocked: false, deviceOffline: false, isActive: true,
      serverReachability: 'reachable', accountStatus: status, accountError: error, accessTrouble,
    }, language);
    return [page.title, page.primaryActionLabel, page.signInAgainLabel ?? '', line.text];
  });
  assert.deepEqual(shown, PAGES[name]);
}

/** Answers this many renewals in the server's place. */
const refuse = (times, status, error, reason) => ({ clock, server }) => {
  server.answer = ({ path }) => (path === TOKEN && times-- > 0
    ? reply(status, { error, reason, serverTime: Math.floor(clock.now / SECOND) }, { 'retry-after': '2' }) : null);
};

for (const [what, fail, whileAccessLasts, afterwards] of [
  ['200 for no time at all', ({ server }) => {
    const nothing = { access_token: 'yca_last', expires_in: 0, refresh_token: 'ycr_last', session_expires_in: 0 };
    server.answer = ({ path }) => (path === TOKEN ? reply(200, nothing) : null);
  }, 'expired', 'expired'],
  ['400 invalid_grant expired', refuse(99, 400, 'invalid_grant', 'expired'), 'expired', 'expired'],
  ['400 invalid_grant refresh_token_reused', refuse(99, 400, 'invalid_grant', 'refresh_token_reused'),
    'signedOutForSafety', 'signedOutForSafety'],
  ['400 invalid_grant authorization_code_reused', refuse(99, 400, 'invalid_grant', 'authorization_code_reused'),
    'signedOutForSafety', 'signedOutForSafety'],
  ['400 invalid_grant signed_out_from_account_page', refuse(99, 400, 'invalid_grant', 'signed_out_from_account_page'),
    'signedOutElsewhere', 'signedOutElsewhere'],
  ['400 invalid_grant signed_out_by_admin', refuse(99, 400, 'invalid_grant', 'signed_out_by_admin'),
    'signedOutByAdmin', 'signedOutByAdmin'],
  ['403 group_not_allowed', refuse(99, 403, 'group_not_allowed'), 'noAccess', 'noAccess'],
  ['403 account_disabled', refuse(99, 403, 'account_disabled', 'account_disabled'), 'accountOff', 'accountOff'],
  ['400 invalid_session_proof clock_skew', refuse(1, 400, 'invalid_session_proof', 'clock_skew'), 'signedIn', 'signedIn'],
  ['400 invalid_session_proof replayed', refuse(1, 400, 'invalid_session_proof', 'replayed'), 'signedIn', 'signedIn'],
  ['400 invalid_session_proof signature', refuse(99, 400, 'invalid_session_proof', 'signature'), 'expired', 'expired'],
  ['400 unsupported_grant_type', refuse(99, 400, 'unsupported_grant_type'), 'signedIn', 'expired'],
  ['409 refresh_in_progress', refuse(2, 409, 'refresh_in_progress'), 'signedIn', 'signedIn'],
  ['426 client_upgrade_required', refuse(99, 426, 'client_upgrade_required'), 'tooOld', 'tooOld'],
  ['429 rate_limited', refuse(2, 429, 'rate_limited'), 'signedIn', 'signedIn'],
  ['503 idp_unavailable', refuse(99, 503, 'idp_unavailable'), 'signedIn', 'unconfirmed'],
  ['500 server_error', refuse(99, 500, 'server_error'), 'signedIn', 'serverError'],
  ['503 server_error', refuse(99, 503, 'server_error'), 'signedIn', 'serverError'],
  ['no network', ({ phone }) => { phone.isOffline = true; }, 'signedIn', 'offline'],
  // Nothing below says that the sign-in is over: not in words the app knows, or not the way the server does.
  ['403 forbidden', refuse(99, 403, 'forbidden'), 'signedIn', 'serverError'],
  ['400 invalid_request', refuse(99, 400, 'invalid_request'), 'signedIn', 'serverError'],
  ['400 invalid_session_proof something_new', refuse(99, 400, 'invalid_session_proof', 'something_new'),
    'signedIn', 'serverError'],
  ['400 account_disabled', refuse(99, 400, 'account_disabled'), 'signedIn', 'serverError'],
  ['401 invalid_token', refuse(99, 401, 'invalid_token'), 'signedIn', 'serverError'],
  ['401 unauthorized', refuse(99, 401, 'unauthorized'), 'signedIn', 'serverError'],
  ['403 invalid_grant', refuse(99, 403, 'invalid_grant', 'expired'), 'signedIn', 'serverError'],
  ['404 something_new', refuse(99, 404, 'something_new'), 'signedIn', 'serverError'],
]) {
  test(`${what} shows ${whileAccessLasts} while access lasts and ${afterwards} afterwards`, () =>
    withPhone(async (at) => {
      const { clock, phone } = at;
      await phone.signIn();
      assertShows(at, 'signedIn');
      fail(at);
      await clock.pass(15 * MINUTE - SECOND);
      assertShows(at, whileAccessLasts);
      await clock.pass(2 * SECOND);
      await phone.toFront();
      assertShows(at, afterwards);
    }));
}

test('says so when another server answered a sign-in', () => withPhone(async (at) => {
  await at.phone.session.completeSignIn(await at.phone.openSignIn({ named: ['https://yuyu.other.example'] }));
  assertShows(at, 'wrongServer');
}));

test('offers no way back to computers the company does not allow here', () => withPhone(async (at) => {
  await at.phone.signIn();
  refuse(99, 403, 'group_not_allowed')(at);
  await at.clock.pass(15 * MINUTE);
  const page = pageOf(at, 'en', false);
  assert.deepEqual([page.primaryActionKind, page.primaryActionLabel, page.signInAgainLabel], ['signIn', 'Sign in again', '']);
}));

test('tells the time a sign-in ends in its last hour, and not before', () => withPhone(async (at) => {
  const { clock, server, phone } = at;
  server.sessionMs = 2 * HOUR;
  await phone.signIn();
  const end = new Date(clock.now + 2 * HOUR);
  const time = [end.getHours(), end.getMinutes()].map((part) => `${part}`.padStart(2, '0')).join(':');
  await clock.pass(HOUR);
  assert.equal(pageOf(at, 'en').endsSoonText, '');
  await clock.pass(SECOND);
  assert.equal(pageOf(at, 'zh-CN').endsSoonText, `${time} 要重新登录 Shanque`);
  assert.equal(pageOf(at, 'en').endsSoonText, `You’ll need to sign in to Shanque again at ${time}`);
}));
