import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { shouldRepublishNotificationForLanguage } from '../main/ets/state/LanguagePreferenceSync.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import { PublishedNotices } from '../main/ets/state/PublishedNotices.ts';
import * as subscriptionAlerts from '../main/ets/state/SubscriptionNotices.ts';
import * as lockRules from '../main/ets/state/SecurityLockModel.ts';
import { externalPage } from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { waitingNotification } from '../main/ets/yuyu/YuyuWaitingText.ts';

const at = (path) => new URL(`../main/ets/${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');
const answers = existsSync(at('state/NotificationAnswers.ts')) ? await import(at('state/NotificationAnswers.ts')) : {};
const strip = (source) => stripTypeScriptTypes(source.replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const run = (source, names, result) =>
  new Function(...Object.keys(names), `${source}\nreturn ${result};`)(...Object.values(names));

/** The code of `path` from the line that holds `from` up to the one that holds `to`, as a class. */
function part(path, from, to, names) {
  const source = read(path);
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start, `${from} is where the test looks for it`);
  return run(strip(`class Part {\n${source.slice(start, end)}\n}`), names, 'Part');
}

const PERMISSION = {
  requestId: 'req-1', title: 'npm test', toolKind: 'execute', rawInput: 'npm test',
  options: [
    { optionId: 'yes', label: 'Allow', kind: 'allow_once' }, { optionId: 'no', label: 'Deny', kind: 'reject_once' },
  ],
};
const need = (session, kind, entry, more = {}) => ({
  id: `mac/${session}::${entry.requestId}`, kind: 'session', hostId: 'mac', hostName: 'Mac', hostPlatform: 'darwin',
  hostOnline: true, askedAt: 1, title: session, sessionId: `mac/${session}`, folder: '/work', projectName: '',
  agentIds: [],
  request: {
    id: entry.requestId, kind, entryId: `entry-${entry.requestId}`,
    entry: kind === 'permission' ? { permission: entry } : { question: entry },
  },
  ...more,
});
const permission = (requestId = 'req-1', session = 's1', more = {}) =>
  need(session, 'permission', { ...PERMISSION, requestId }, more);
const question = (requestId = 'ask-1', session = 's1', more = {}) =>
  need(session, 'questions', { requestId, prompt: 'Which branch?', choices: [{ label: 'dev' }], multiSelect: false }, more);

/** A phone with the app on it: its shade and its storage stay when the app is closed. */
function phone(overrides = {}, beforeOpen = () => {}) {
  const shade = new Map();
  const stored = new Map();
  const logged = [];
  const manager = {
    SlotType: {}, ContentType: {},
    isNotificationEnabledSync: () => true, addSlot: async () => {}, setBadgeNumber: async () => {},
    publish: async (request) => { shade.set(request.id, request); },
    cancel: async (id) => { shade.delete(id); },
    cancelAll: async () => shade.clear(),
    getActiveNotifications: async () => [...shade.values()],
  };
  const start = (waiting = []) => {
    const pending = new Map();
    const AppStorage = { setOrCreate: (key, value) => pending.set(key, value) };
    const hilog = { info: (...args) => logged.push(args), warn: (...args) => logged.push(args) };
    const controller = run(strip(read('state/NotificationController.ets')), {
      ...kit, ...answers, ...subscriptionAlerts, PublishedNotices, AppStorage, hilog, notificationManager: manager, canIUse: () => true,
      util: { generateRandomUUID: () => randomUUID() },
      preferences: { getPreferencesSync() {
        beforeOpen();
        return {
          getSync: (key, fallback) => stored.get(key) ?? fallback,
          hasSync: key => stored.has(key), deleteSync: key => stored.delete(key),
          putSync: (key, value) => stored.set(key, value), flush: async () => {},
          ...overrides,
        };
      } },
      wantAgent: { getWantAgent: async (info) => info.wants[0], OperationType: {}, WantAgentFlags: {} },
      notificationPermissionOption, shouldRepublishNotificationForLanguage, personalAgentCopy, waitingNotification,
      systemTabletStrings: () => new Proxy({}, { get: (_t, name) => String(name) }),
      themeSoundPlayer: { hasSound: () => false, playScenario() {} },
    }, 'notificationController');
    controller.initialize({});

    const keys = { PENDING_PAIRING_LINK_KEY: 'pairing', PENDING_DEEP_LINK_KEY: 'page', PENDING_NOTIFICATION_ACTION_KEY: 'press' };
    const Ability = part('entryability/EntryAbility.ets', '  private extractWantStringParams', '  private captureDemoLaunch', {
      NOTIFICATION_INLINE_REPLY_KEY: 'kettuReplyText',
    });
    const fakeLock = { snapshot: () => ({ locked: false }), nowMs: () => 1_000, lockCount: 0 };
    const Incoming = part('entryability/EntryAbility.ets', '  private captureIncomingWant', '\n}\n', {
      ...kit, ...keys, AppStorage, notificationController: controller, securityLock: fakeLock,
      SYSTEM_SHARE_ACTION: 'ohos.want.action.sendData',
    });
    const ability = Object.assign(new Incoming(), { deepLinkSeq: 0 });
    ability.extractWantStringParams = Ability.prototype.extractWantStringParams;

    const done = [];
    const drafts = new Map();
    const items = [...waiting];
    const store = {
      online: true,
      known: false,
      waitsKnown: () => store.known,
      showToast: (text) => done.push(['toast', text]),
      globalNeedItems: () => items,
      pendingAsksBySession: {},
      readingPendingAsks: id => store.pendingAsksBySession[id]?.loading === true,
      waitForPendingAsks: async () => undefined,
      isHostConnected: () => store.online,
      generation: 1,
      hostConnectionGeneration: () => store.generation,
      owner: 'person-a',
      pairings: new Map(),
      inboxNotes: new Map(),
      workflowOwner: () => store.owner,
      hostPairingKey: id => store.pairings.get(id) ?? 'pairing/' + id,
      overviewResolutionScope: id => store.owner + '/' + store.hostPairingKey(id),
      resolvePermissionOutcome: async (id, request, choice, note, check) => {
        check(request);
        done.push(['permission', id, request, choice]);
        return { status: 'answered' };
      },
      submitNoticeAnswer: async (id, requestId, given) => {
        assert.deepEqual(given, [{ question: 0, choices: given[0].choices }]);
        done.push(['question', id, requestId, given[0].choices]);
        return store.taken;
      },
      taken: true,
      submitTypedReply: async (id, requestId, text) => { done.push(['question', id, requestId, text]); return store.taken; },
      setSessionMuted: async (id, muted) => { if (store.online) done.push(['mute', id, muted]); return store.online; },
      toggleSessionMutedAction: async (id, muted, lang) => {
        if (!store.online) return false;
        if (!store.taken) {
          done.push(['toast', `mute failed (${lang})`]);
          return false;
        }
        done.push(['mute', id, muted]);
        return true;
      },
      draftText: (id) => drafts.get(id) ?? '', setDraft: (id, text) => drafts.set(id, text),
      dropArtifactLink() {}, setDesktopLocked() {},
    };
    const Page = part('pages/Index.ets', '  private qualifyDeepLinkSessionId', '  private stepAdjacentSession', {
      ...kit, ...answers, externalPage, notificationController: controller, notificationPermissionOption, securityLock: fakeLock,
      NOTICE_ANSWER_MS: 60000, resolveLanguage: () => 'en',
      systemTabletStrings: () => ({ notifRequestGone: 'gone', notifChoiceChanged: 'changed' }),
      shareOwner: () => '',
    });
    const page = Object.assign(new Page(), {
      store, security: { locked: false }, pendingDeepLink: '', pendingNotificationAction: '', inboxOwner: '',
      noticeSessionId: '', noticeRequestId: '', noticeAt: 0,
      strings: () => ({ language: 'en' }), nextRouteId: () => 1, pushRoute: (route) => done.push(['page', route.kind]),
      pushShell: target => done.push([target.kind, target.hostId, target.targetId]),
      openSessionWithExternalPlan: (id, entry) => done.push(['open', id, entry]),
    });
    const handle = page.handleNoticePress.bind(page);
    let processing;
    page.handleNoticePress = press => (processing = handle(press));
    const settle = async () => {
      await new Promise(rest => setTimeout(rest, 0));
      await processing;
    };
    const deliver = async () => {
      page.pendingDeepLink = pending.get('page') ?? '';
      page.pendingNotificationAction = pending.get('press') ?? '';
      pending.clear();
      page.consumeDeepLink();
      page.consumeNotificationAction();
      await settle();
    };
    /** The system starts the app with what a button carries, and with the reply typed into it: its name and its text. */
    const press = async (want, typed) => {
      ability.captureIncomingWant(typed === undefined ? want
        : { ...want, parameters: { ...want.parameters, key: 'kettuReplyText', data: typed } });
      await deliver();
    };
    const post = (list) => controller.syncWaitingItems(list, 0, false, 'en', null, undefined,
      item => answers.NoticeSubjects.content(item, store.workflowOwner(), store.hostPairingKey));
    return { controller, ability, page, store, items, done, drafts, press, post, deliver, pending, settle };
  };
  const button = (title) => {
    for (const shown of shade.values()) {
      const found = shown.actionButtons?.find((it) => it.title === title);
      if (found) return found.wantAgent;
    }
    return undefined;
  };
  return { shade, stored, logged, start, button };
}

/** A button without the key of its notification, as earlier versions of the app posted them. */
function keyless(want) {
  const plain = ['kettuHostId', 'kettuSessionId', 'kettuEntryId', 'kettuRequestId', 'kettuNotifAction', 'kettuNotifId', 'kettuOptionIndex'];
  const kept = Object.entries(want.parameters).filter(([key]) => plain.includes(key));
  return { ...want, parameters: Object.fromEntries(kept) };
}

test('changed content with an unchanged request id only opens the exact inbox item', async () => {
  for (const title of ['notifActionAllowOnce', 'notifActionDeny']) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    const first = on.button(title);
    app.items[0].request.entry.permission = { ...PERMISSION, rawInput: 'npm run release' };
    await app.press(first);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
    assert.ok(!JSON.stringify([...on.stored]).includes('npm test'));
  }
});

test('a queued notification decision is checked again at the point of sending', async () => {
  for (const changed of ['request', 'computer', 'locked']) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    const send = app.store.resolvePermissionOutcome;
    app.store.resolvePermissionOutcome = (...args) => {
      if (changed === 'request') app.items[0].request.entry.permission = { ...PERMISSION, title: 'Changed' };
      if (changed === 'computer') app.store.overviewResolutionScope = () => 'repaired';
      if (changed === 'locked') app.page.security.locked = true;
      return send(...args);
    };
    await app.press(on.button('notifActionAllowOnce'));
    assert.equal(app.done.some(call => call[0] === 'permission'), false);
  }
});

test('the buttons of a notification answer the request it shows', async () => {
  for (const [title, option] of [['notifActionAllowOnce', 'yes'], ['notifActionDeny', 'no']]) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    await app.press(on.button(title));
    assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', option]]);
    assert.equal(waitingIn(on), 0, 'and it leaves the shade');
  }
  const on = phone();
  const app = on.start([question()]);
  await app.post(app.items);
  await app.press(on.button('notifActionReply'), 'the dev branch');
  assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', 'the dev branch']]);
});
const waitingIn = (on) => [...on.shade.keys()].filter((id) => id !== 900001).length;

test('a reply goes to no other question of the session, and its words are kept', async () => {
  const on = phone();
  const app = on.start([question('ask-1')]);
  await app.post(app.items);
  const reply = on.button('notifActionReply');
  app.items.splice(0, 1, question('ask-2'));
  app.drafts.set('mac/s1', 'Half a message');
  await app.press(reply, 'the dev branch');
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::ask-1']]);
  assert.equal(app.drafts.get('mac/s1'), 'Half a message');
  const key = await answers.NoticeSubjects.replyKey(question('ask-1'), app.store.workflowOwner(), app.store.hostPairingKey);
  assert.equal(app.store.inboxNotes.get(key)?.text, 'the dev branch');
});

test('a button whose request is gone says so once that is known', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  app.items.length = 0;
  await app.press(on.button('notifActionAllowOnce'));
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']], 'nothing has been read yet');
  app.store.known = true;
  app.page.tellGoneRequest();
  app.page.tellGoneRequest();
  assert.deepEqual(app.done.slice(1), [['toast', 'gone']]);
});

test('a reply the computer did not take opens the inbox item with its words', async () => {
  const on = phone();
  const app = on.start([question()]);
  app.store.taken = false;
  await app.post(app.items);
  app.drafts.set('mac/s1', 'Half a message');
  await app.press(on.button('notifActionReply'), 'the dev branch');
  assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', 'the dev branch'], ['need', 'mac', 'mac/s1::ask-1']]);
  assert.equal(app.drafts.get('mac/s1'), 'Half a message');
  const key = await answers.NoticeSubjects.replyKey(question('ask-1'), app.store.workflowOwner(), app.store.hostPairingKey);
  assert.equal(app.store.inboxNotes.get(key)?.text, 'the dev branch');
});

test('a reply is read under the name its field was given', async () => {
  for (const [given, sent] of [
    [{ key: 'kettuReplyText', data: ' On dev ' }, [['question', 'mac/s1', 'ask-1', 'On dev']]],
    [{ kettuReplyText: 'On dev' }, [['question', 'mac/s1', 'ask-1', 'On dev']]],
    [{ key: 'other', data: 'On dev' }, [['need', 'mac', 'mac/s1::ask-1']]],
    [{ data: 'On dev' }, [['need', 'mac', 'mac/s1::ask-1']]],
  ]) {
    const on = phone();
    const app = on.start([question()]);
    await app.post(app.items);
    const want = on.button('notifActionReply');
    await app.press({ ...want, parameters: { ...want.parameters, ...given } });
    assert.deepEqual(app.done, sent, JSON.stringify(given));
    assert.equal(app.drafts.size, 0);
  }
});

test('Allow and Deny answer no other request, in the session or elsewhere', async () => {
  const others = [
    permission('req-2'), permission('req-1', 's2'), question('req-1'),
    need('s1', 'permission', { ...PERMISSION, requestId: 'req-2' }, { request: {
      id: 'req-1', kind: 'permission', entryId: 'e', entry: { permission: { ...PERMISSION, requestId: 'req-2' } } } }),
  ];
  for (const title of ['notifActionAllowOnce', 'notifActionDeny']) {
    for (const other of others) {
      const on = phone();
      const app = on.start([permission()]);
      await app.post(app.items);
      const pressed = on.button(title);
      app.items.splice(0, 1, other);
      await app.press(pressed);
      assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
    }
  }
});

test('a button acts once', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  const allow = on.button('notifActionAllowOnce');
  const deny = on.button('notifActionDeny');
  await app.press(allow);
  app.done.length = 0;
  await app.press(allow);
  await app.press(deny);
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1'], ['need', 'mac', 'mac/s1::req-1']]);
});

test('a button whose notification is not known opens the inbox item', async () => {
  const cases = [
    [permission(), 'notifActionAllowOnce'], [permission(), 'notifActionDeny'], [question(), 'notifActionReply'],
  ];
  for (const [item, title] of cases) {
    const on = phone();
    const app = on.start([item]);
    await app.post(app.items);
    const before = waitingIn(on);
    await app.press(keyless(on.button(title)), title === 'notifActionReply' ? 'yes' : undefined);
    assert.deepEqual(app.done, [['need', 'mac', item.id]], title);
    assert.equal(waitingIn(on), before, 'its notification stays');
    assert.equal(app.drafts.size, 0);
    // One that is known still works afterwards.
    app.done.length = 0;
    await app.press(on.button(title), title === 'notifActionReply' ? 'yes' : undefined);
    assert.ok(['permission', 'question'].includes(app.done[0][0]));
  }
});

test('a button answers what its own notification shows and offers', async () => {
  const on = phone();
  const risky = permission('req-9', 's9');
  risky.request.entry.permission = { ...PERMISSION, requestId: 'req-9', rawInput: 'rm -rf /', risk: 'destructive' };
  const app = on.start([risky, permission()]);
  await app.post([risky]);
  assert.equal(on.button('notifActionAllowOnce'), undefined, 'this one offers no Allow');
  const deny = on.button('notifActionDeny');
  await app.press({ ...deny, parameters: { ...deny.parameters, kettuNotifAction: 'allow' } });
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s9::req-9']]);

  const careful = phone();
  const asking = careful.start([permission()]);
  await asking.controller.setRequireAuthBeforeAllow(true);
  await asking.post(asking.items);
  const only = careful.button('notifActionDeny');
  await asking.press({ ...only, parameters: { ...only.parameters, kettuNotifAction: 'allow' } });
  assert.deepEqual(asking.done, [['need', 'mac', 'mac/s1::req-1']], 'it offered no Allow either');

  const other = phone();
  const second = other.start([permission(), permission('req-2', 's2')]);
  await second.post([second.items[0]]);
  const mine = other.button('notifActionDeny');
  await second.press({ ...mine, parameters: { ...mine.parameters, kettuSessionId: 'mac/s2', kettuRequestId: 'req-2', kettuNotifId: '1' } });
  assert.deepEqual(second.done, [['permission', 'mac/s1', 'req-1', 'no']], 'the request that was shown');
});

test('Mute of a finished turn mutes that session, once, and opens it while its computer is away', async () => {
  const turn = { hostId: 'mac', hostName: 'Mac', sessionId: 'mac/s1', sessionTitle: 'Fix', summaryText: 'Done', isError: false };
  const on = phone();
  const app = on.start();
  await app.controller.publishTurnEvent(turn, 'en');
  const mute = on.button('notifActionMute');
  await app.press(keyless(mute));
  assert.deepEqual(app.done.map((it) => it.slice(0, 2)), [['open', 'mac/s1']]);
  app.done.length = 0;
  await app.press(mute);
  assert.deepEqual(app.done, [['mute', 'mac/s1', true]]);
  await app.controller.publishTurnEvent(turn, 'en');
  app.done.length = 0;
  app.store.online = false;
  await app.press(on.button('notifActionMute'));
  assert.deepEqual(app.done.map((it) => it.slice(0, 2)), [['open', 'mac/s1']]);

  await app.controller.publishTurnEvent(turn, 'en');
  app.done.length = 0;
  app.store.online = true;
  app.store.taken = false;
  await app.press(on.button('notifActionMute'));
  assert.deepEqual(app.done.map((it) => it.slice(0, 2)), [['toast', 'mute failed (en)'], ['open', 'mac/s1']]);
});

test('the notification of an ended workflow opens the workflow and has no session to mute', async () => {
  const on = phone();
  const app = on.start();
  const ended = {
    hostId: 'mac', hostName: 'Mac', sessionId: '', taskId: 't1', sessionTitle: 'Ship it is done',
    summaryText: 'Review · 3 steps', isError: false,
  };
  await app.controller.publishTurnEvent(ended, 'en');
  await app.controller.publishTurnEvent({ ...ended, taskId: 't2' }, 'en');
  assert.equal(on.shade.size, 2, 'each workflow has its own');
  const [shown] = on.shade.values();
  assert.deepEqual(
    [shown.content.normal.title, shown.content.normal.text, shown.content.normal.additionalText],
    ['Ship it is done', 'Review · 3 steps', 'Workflow ended · Mac'],
  );
  assert.deepEqual(shown.actionButtons.map((it) => it.title), ['notifActionOpen']);
  assert.match(shown.wantAgent.uri, /task\?.*hostId=mac.*taskId=t1/);
  await app.controller.publishTurnEvent({ ...ended, summaryText: 'Review · 4 steps' }, 'en');
  assert.equal(on.shade.size, 2);
  assert.equal(on.shade.get(shown.id).content.normal.text, 'Review · 4 steps');
  const cold = on.start();
  cold.page.openTask = (host, id) => cold.done.push([host, id]);
  await cold.press(on.shade.get(shown.id).wantAgent);
  assert.deepEqual(cold.done, [['mac', 't1']]);
});

test('with details hidden, a finished turn says that it finished', async () => {
  const on = phone();
  const app = on.start();
  app.controller.prefs.showDetails = false;
  const turn = { hostId: 'mac', hostName: 'Mac', sessionId: 'mac/s1', sessionTitle: 'Fix', summaryText: 'Done', isError: false };
  const text = async (input) => {
    on.shade.clear();
    await app.controller.publishTurnEvent(input, 'en');
    const [shown] = on.shade.values();
    assert.equal(shown.content.normal.title, 'Mac');
    return shown.content.normal.text;
  };
  assert.equal(await text(turn), 'notifTurnFinished');
  assert.equal(await text({ ...turn, isError: true }), 'notifError');
  assert.equal(await text({ ...turn, isRoutine: true }), 'notifRoutineFinished');
  assert.equal(await text({ ...turn, sessionId: '', taskId: 't1' }), 'Workflow ended');
});

test('after a restart the buttons still work, or open the session while nothing has been read yet', async () => {
  const on = phone();
  await on.start([permission()]).post([permission()]);
  const allow = on.button('notifActionAllowOnce');
  const early = on.start([]);
  await early.press(allow);
  assert.deepEqual(early.done, [['need', 'mac', 'mac/s1::req-1']]);

  await early.post([question()]);
  const later = on.start([question()]);
  await later.press(on.button('notifActionReply'), 'dev');
  assert.deepEqual(later.done, [['question', 'mac/s1', 'ask-1', 'dev']]);

  await later.post([question('ask-3')]);
  const cold = on.start([question('ask-3', 's1', { hostOnline: false })]);
  await cold.press(on.button('notifActionReply'), 'dev');
  assert.deepEqual(cold.done, [['need', 'mac', 'mac/s1::ask-3']], 'its computer is not connected');
  assert.equal(cold.drafts.size, 0);
  const key = await answers.NoticeSubjects.replyKey(question('ask-3'), cold.store.workflowOwner(), cold.store.hostPairingKey);
  assert.equal(cold.store.inboxNotes.get(key)?.text, 'dev');

  for (const [key, value] of on.stored) if (typeof value === 'string') on.stored.set(key, '{broken');
  const broken = on.start([permission()]);
  await broken.post([permission()]);
  await broken.press(on.button('notifActionDeny'));
  assert.equal(broken.done[0][0], 'permission', 'a store that cannot be read is begun anew');
});

test('a notification posted again keeps its buttons working, also the ones drawn before', async () => {
  const on = phone();
  await on.start([permission()]).post([permission()]);
  const drawn = on.button('notifActionDeny');
  const app = on.start([permission()]);
  await app.post(app.items);
  await app.press(drawn);
  assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'no']]);
});

test('while the app is locked a button waits, and acts once it is unlocked', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  app.page.security.locked = true;
  await app.press(on.button('notifActionDeny'));
  assert.deepEqual(app.done, []);
  app.page.security.locked = false;
  app.page.consumeNotificationAction();
  await app.settle();
  assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'no']]);
});

test('each notification has a key of its own, which stays with it', async () => {
  const on = phone();
  const app = on.start([permission(), permission('req-2', 's2')]);
  await app.post(app.items);
  const values = [...on.shade.values()].flatMap((it) => (it.actionButtons ?? []).map((b) => b.wantAgent))
    .map((want) => Object.keys(want.parameters).filter((key) => !(key in keyless(want).parameters)).map((key) => want.parameters[key]))
    .filter((keys) => keys.length > 0);
  assert.ok(values.length >= 4 && values.every((keys) => keys.length === 1 && keys[0].length >= 32));
  assert.equal(new Set(values.flat()).size, 2, 'one for each notification');
  for (const shown of on.shade.values()) {
    for (const want of [shown.wantAgent, ...(shown.actionButtons ?? []).map((b) => b.wantAgent)]) {
      for (const key of values.flat()) assert.ok(!(want?.uri ?? '').includes(key));
    }
  }
  app.ability.captureIncomingWant(on.button('notifActionDeny'));
  const seen = JSON.stringify([...app.pending.entries(), on.logged]);
  for (const key of values.flat()) assert.ok(!seen.includes(key));
});

test('Allow opens a request that has become a destructive one since', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  app.items[0] = permission();
  app.items[0].request.entry.permission = { ...PERMISSION, risk: 'destructive' };
  await app.press(on.button('notifActionAllowOnce'));
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
});

test('once all notifications are taken away, a button of one opens the inbox item', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  const deny = on.button('notifActionDeny');
  await app.controller.cancelAll();
  await app.press(deny);
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
});

test('what notifications show is kept by key, for the latest of them', () => {
  let saved = '';
  let made = 0;
  const open = () => new answers.NoticeSubjects((text) => { saved = text; }, () => `key-${made++}`);
  const of = (id, requestId = 'r', sessionId = 'mac/s') => ({ id, sessionId, requestId, entryId: '', actions: ['deny'] });
  const kept = open();
  const first = kept.keep(of(1));
  assert.equal(kept.keep(of(1)), first, 'posted again');
  const next = kept.keep(of(1, 'another'));
  assert.notEqual(next, first, 'the same place in the shade, another request');
  assert.notEqual(kept.keep(of(1, 'another', 'mac/t')), next, 'another session');
  assert.equal(kept.take(first, 'deny'), null);

  assert.equal(kept.take(kept.keep(of(2)), 'allow'), null, 'not offered');
  assert.equal(kept.take(kept.keep(of(2)), undefined), null);
  assert.deepEqual(kept.take(kept.keep(of(2)), 'deny'), of(2));

  const keys = Array.from({ length: 201 }, (_, n) => kept.keep(of(100 + n)));
  assert.equal(JSON.parse(saved).length, 200);
  assert.equal(kept.take(keys[0], 'deny'), null);
  assert.deepEqual(kept.take(keys[200], 'deny'), of(300));

  const again = open();
  again.restore(JSON.stringify([null, {}, { key: 'a' }, { key: 'b', subject: { id: 1 } }, { key: 'c', subject: of(3) }]));
  assert.equal(again.take('b', 'deny'), null, 'one that is not whole is left out');
  assert.deepEqual(again.take('c', 'deny'), of(3));
  again.keep(of(4));
  again.restore('{broken');
  again.keep(of(5));
  assert.equal(JSON.parse(saved).length, 1);
  assert.doesNotThrow(() => again.restore('{"no": "list"}'));
});

test('a request without an id is no request of a notification', () => {
  const nameless = permission('');
  assert.equal(answers.noticedRequest([nameless], 'mac/s1', ''), undefined);
  assert.equal(answers.noticedRequest([permission()], 'mac/s1', 'req-1')?.sessionId, 'mac/s1');
});

const asking = (labels, more = {}, requestId = 'ask-1', item = {}) => need('s1', 'questions', {
  requestId, prompt: 'Which branch?', choices: labels.map((label) => ({ label })), multiSelect: false, ...more,
}, item);

test('a choice on the notification of a question gives that answer', async () => {
  for (const [title, index] of [['dev', 0], ['main', 1]]) {
    const on = phone();
    const app = on.start([asking([' dev ', 'main', 'next'])]);
    await app.post(app.items);
    await app.press(on.button(title));
    assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', [index]]]);
    assert.equal(waitingIn(on), 0, 'and it leaves the shade');
    app.items.length = 0;
    app.done.length = 0;
    await app.press(on.button(title) ?? { parameters: {} });
    assert.ok(app.done.every((it) => it[0] !== 'question'), 'once');
  }
});

test('a choice answers nothing and says once why, when its question is gone or has other choices', async () => {
  const now = [
    ['gone', []], ['gone', [asking(['dev', 'main'], {}, 'ask-2')]],
    ['changed', [asking(['main', 'dev'])]], ['changed', [asking(['main'])]],
    ['changed', [asking(['dev', 'main'], { multiSelect: true })]],
    ['changed', [asking(['dev', 'main'], { prompts: [{}, {}] })]], ['changed', [permission('ask-1')]],
  ];
  for (const [why, items] of now) {
    const on = phone();
    const app = on.start([asking(['dev', 'main'])]);
    app.store.known = true;
    await app.post(app.items);
    const dev = on.button('dev');
    app.items.splice(0, 1, ...items);
    await app.press(dev);
    assert.deepEqual(app.done, [['toast', why], ['need', 'mac', 'mac/s1::ask-1']], JSON.stringify(items));
  }
});

test('a choice the computer did not take opens the inbox item', async () => {
  const on = phone();
  const app = on.start([asking(['dev', 'main'])]);
  app.store.taken = false;
  await app.post(app.items);
  await app.press(on.button('main'));
  assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', [1]], ['need', 'mac', 'mac/s1::ask-1']]);
});

test('a choice drawn before the choices changed does not give the one that took its place', async () => {
  const on = phone();
  await on.start().post([asking(['dev', 'main'])]);
  const drawn = on.button('dev');
  const app = on.start([asking(['main', 'dev'])]);
  await app.post(app.items);
  await app.press(drawn);
  assert.ok(app.done.every((it) => it[0] !== 'question'));
  app.done.length = 0;
  await app.press(on.button('dev'));
  assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', [1]]]);
});

test('a choice opens the inbox item while its computer is away, without saying the question is gone', async () => {
  const on = phone();
  const app = on.start([asking(['dev', 'main'], {}, 'ask-1', { hostOnline: false })]);
  await app.post(app.items);
  app.store.online = false;
  await app.press(on.button('dev'));
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::ask-1']]);
});

const MINUTE = 60_000;
const ANSWER = [['permission', 'mac/s1', 'req-1', 'no']];

/**
 * The app with its lock on, moved by the calls the system makes: whatever is stored for the page reaches
 * it at once, and the prompt that asks who is there ends as the test says.
 */
async function lockable(timeoutMs, { waiting = permission(), enabled = true } = {}) {
  const on = phone();
  const app = on.start([waiting]);
  await app.post(app.items);
  const clock = { now: 1_000 };
  const prefs = { lockEnabled: enabled, lockTimeoutMs: timeoutMs };
  const prompt = { result: lockRules.USER_AUTH_SUCCESS, shown: 0 };
  const { ability, page } = app;
  const storage = new Map();
  const pressKey = answers.PENDING_NOTIFICATION_ACTION_KEY;
  Object.defineProperty(page, 'pendingNotificationAction', {
    get: () => storage.get(pressKey) ?? '',
    set: (value) => { storage.set(pressKey, value); },
    configurable: true,
    enumerable: true,
  });
  const watched = {
    kettu_security_lock_state: (value) => { page.security = value; page.onSecurityChange(); },
    pairing: (value) => { page.pendingPairingLink = value; page.consumePairingLink(); },
    page: (value) => { page.pendingDeepLink = value; page.consumeDeepLink(); },
    [pressKey]: () => { page.consumeNotificationAction(); },
  };
  const AppStorage = {
    get: (key) => storage.get(key),
    setOrCreate: (key, value) => { storage.set(key, value); watched[key]?.(value); },
  };
  const names = {
    ...kit, ...lockRules, ...answers, AppStorage, hilog: { info() {}, warn() {} },
    preferences: { getPreferencesSync: () => ({ getSync: (key, fallback) => prefs[key] ?? fallback }) },
    systemDateTime: { getUptime: () => clock.now, TimeType: {} },
    cryptoFramework: { createRandom: () => ({ generateRandomSync: () => ({ data: new Uint8Array(16) }) }) },
    userAuth: {
      AuthTrustLevel: { ATL1: 10_000, ATL2: 20_000 }, UserAuthType: { PIN: 1, FACE: 2, FINGERPRINT: 4 },
      getAvailableStatus: () => {},
      getUserAuthInstance: () => {
        let told;
        return {
          on: (_type, callback) => { told = callback; }, off: () => {},
          start: () => { prompt.shown += 1; told.onResult({ result: prompt.result }); },
        };
      },
    },
  };
  const lock = run(strip(read('state/SecurityLockStore.ets').replace(/^export \{.*\};$/gm, '')), names, 'securityLock');
  const Page = part('pages/Index.ets', '  onSecurityChange', '  private lastDemoSeq', { ...kit, securityLock: lock });
  const Pairing = part('pages/Index.ets', '  consumePairingLink', '  private qualifyDeepLinkSessionId', {
    instanceStore: { activePolicy: () => ({ allowPairing: true }) },
  });
  Object.assign(page, {
    navStack: [], pendingPairingLink: '', pendingSystemShare: '', syncActiveMainTab() {}, isGated() { return false; },
    consumeTeamInvite() {}, openPendingChild() {},
    onSecurityChange: Page.prototype.onSecurityChange, consumePairingLink: Pairing.prototype.consumePairingLink,
  });
  app.store.openPairingSheet = () => {};
  app.store.submitPairingLink = async (link) => { app.done.push(['pair', link]); };

  const Life = part('entryability/EntryAbility.ets', '  onNewWant(', '  onDestroy(', {
    ...names, securityLock: lock, accountSession: { state: { reading: null }, completeSignIn: async () => false, setForeground() {} },
    voiceVault: { afterForegroundCheck: () => () => {} },
    notificationController: app.controller, refreshAccount: async () => {}, relayRegions: { setForeground() {} },
    instanceStore: { refreshPolicy() {} }, setTeamsInFront() {},
    inlineMathStore: { retryRetainedFailures() {} }, HOST_FOREGROUND_KEY: 'front', APP_INACTIVE_PRIVACY_KEY: 'veil',
  });
  const LockedPage = part('pages/Index.ets', '  private qualifyDeepLinkSessionId', '  private stepAdjacentSession', {
    ...kit, ...answers, notificationController: app.controller, notificationPermissionOption, securityLock: lock,
  });
  page.consumeNotificationAction = LockedPage.prototype.consumeNotificationAction;
  const Incoming = part('entryability/EntryAbility.ets', '  private captureIncomingWant', '\n}\n', {
    ...kit, ...answers, AppStorage, notificationController: app.controller, securityLock: lock,
    SYSTEM_SHARE_ACTION: 'ohos.want.action.sendData',
    PENDING_PAIRING_LINK_KEY: 'pairing', PENDING_DEEP_LINK_KEY: 'page', PENDING_NOTIFICATION_ACTION_KEY: pressKey,
  });
  for (const name of ['onNewWant', 'completeSignInFrom', 'onForeground', 'onBackground']) ability[name] = Life.prototype[name];
  ability.captureIncomingWant = Incoming.prototype.captureIncomingWant;
  Object.assign(ability, { captureDemoLaunch() {}, syncNetwork() {}, syncSystemReduceMotion() {} });

  const settle = app.settle;
  return {
    ...app, on, lock, clock, prompt, settle, auth: names.userAuth,
    launch: async (want) => { lock.initialize({}); ability.captureIncomingWant(want ?? {}); ability.onForeground(); await settle(); },
    /** Leaves for `away`, and is brought back by `want`; `seen` is what was done before the app is in front. */
    back: async (away, want) => {
      ability.onBackground();
      clock.now += away;
      ability.onNewWant(want, {});
      await settle();
      const seen = [...app.done];
      ability.onForeground();
      await settle();
      return seen;
    },
    unlock: async (result = lockRules.USER_AUTH_SUCCESS) => { prompt.result = result; const outcome = await lock.unlock('Kettu'); await settle(); return outcome; },
  };
}

/** The app in use, after its owner has unlocked it. */
async function inUse(timeoutMs, more) {
  const app = await lockable(timeoutMs, more);
  await app.launch();
  await app.unlock();
  assert.equal(app.page.security.locked, false);
  return app;
}

const typed = (want, text) => ({ ...want, parameters: { ...want.parameters, key: 'kettuReplyText', data: text } });
const PAIRING = 'https://kettu.sh/pair#v=3&k=abc';
const INCOMING = [
  ['Allow', permission, (app) => app.on.button('notifActionAllowOnce'), [['permission', 'mac/s1', 'req-1', 'yes']]],
  ['Deny', permission, (app) => app.on.button('notifActionDeny'), ANSWER],
  ['a reply', question, (app) => typed(app.on.button('notifActionReply'), 'On dev'), [['question', 'mac/s1', 'ask-1', 'On dev']]],
  ['a link to a session', permission, () => ({ uri: kit.buildNotificationDeepLinkUri({ kind: 'session', hostId: 'mac', sessionId: 's1' }) }), [['open', 'mac/s1', '']]],
  ['a pairing link', permission, () => ({ uri: PAIRING }), [['pair', PAIRING]]],
];

for (const [name, waiting, wantOf, done] of INCOMING) {
  test(`${name}: the app asks for its lock first, and goes on once it is unlocked`, async () => {
    for (const [timeoutMs, away] of [[0, 0], [0, 5_000], [MINUTE, MINUTE], [MINUTE, 5 * MINUTE]]) {
      const app = await inUse(timeoutMs, { waiting: waiting() });
      assert.deepEqual(await app.back(away, wantOf(app)), [], `away for ${away}, locks after ${timeoutMs}`);
      assert.equal(app.page.security.locked, true);
      assert.deepEqual(app.done, []);
      assert.equal(await app.unlock(), 'success');
      assert.deepEqual(app.done, done);
    }
  });

  test(`${name}: nothing is done while the app stays locked`, async () => {
    for (const result of [lockRules.USER_AUTH_CANCELED, lockRules.USER_AUTH_FAIL, lockRules.USER_AUTH_LOCKED]) {
      const app = await inUse(0, { waiting: waiting() });
      await app.back(5_000, wantOf(app));
      assert.notEqual(await app.unlock(result), 'success');
      assert.equal(app.page.security.locked, true);
      assert.deepEqual(app.done, []);
      assert.equal(app.items.length, 1, 'the request still waits');
      await app.unlock();
      assert.deepEqual(app.done, name === 'Allow' ? [['need', 'mac', 'mac/s1::req-1']] : done);
    }
  });

  test(`${name}: back before the time is up, it is done at once`, async () => {
    const app = await inUse(MINUTE, { waiting: waiting() });
    const shown = app.prompt.shown;
    assert.deepEqual(await app.back(MINUTE - 1, wantOf(app)), done);
    assert.equal(app.page.security.locked, false);
    assert.equal(app.prompt.shown, shown);

    const off = await lockable(0, { waiting: waiting(), enabled: false });
    await off.launch();
    assert.deepEqual(await off.back(5 * MINUTE, wantOf(off)), done, 'without a lock');
  });

  test(`${name}: an app that starts, or is locked already, waits for its unlock`, async () => {
    const cold = await lockable(MINUTE, { waiting: waiting() });
    await cold.launch(wantOf(cold));
    assert.deepEqual(cold.done, []);
    await cold.unlock();
    assert.deepEqual(cold.done, done);

    const locked = await lockable(MINUTE, { waiting: waiting() });
    await locked.launch();
    assert.deepEqual(await locked.back(1, wantOf(locked)), []);
    assert.deepEqual(locked.done, []);
    await locked.unlock();
    assert.deepEqual(locked.done, done);
  });
}

test('the app in front is not locked by what comes in', async () => {
  const app = await inUse(0);
  app.clock.now += 5 * MINUTE;
  app.ability.onNewWant(app.on.button('notifActionDeny'), {});
  await app.settle();
  assert.equal(app.page.security.locked, false);
  assert.deepEqual(app.done, ANSWER);
});

test('the time away counts on until the app is in front', async () => {
  const app = await inUse(MINUTE);
  app.ability.onBackground();
  app.clock.now += MINUTE - 1;
  app.ability.onNewWant({}, {});
  assert.equal(app.page.security.locked, false);
  app.clock.now += 1;
  app.ability.onForeground();
  assert.equal(app.page.security.locked, true);
});


test('a notification quick-option button submits the matching choice and refuses mismatched, out-of-range, multi-select, or changed options', async () => {
  const twoChoices = (requestId = 'ask-1', choices = [{ id: 'c0', label: 'dev' }, { id: 'c1', label: 'main' }], extra = {}) =>
    need('s1', 'questions', { requestId, prompt: 'Which branch?', choices, multiSelect: false, ...extra });

  // 1. Valid quick-option tap submits choice index 1
  {
    const on = phone();
    const app = on.start([twoChoices()]);
    await app.post(app.items);
    const mainBtn = on.button('main');
    assert.ok(mainBtn, 'short choice button is offered');
    await app.press(mainBtn);
    assert.deepEqual(app.done, [['question', 'mac/s1', 'ask-1', [1]]]);
    assert.equal(waitingIn(on), 0);
  }

  // 2. Request ID mismatch -> opens session only
  {
    const on = phone();
    const app = on.start([twoChoices('ask-1')]);
    await app.post(app.items);
    const devBtn = on.button('dev');
    app.items.splice(0, 1, twoChoices('ask-2'));
    await app.press(devBtn);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::ask-1']]);
  }

  // 3. Index out of bounds -> explains the change and opens the inbox item
  {
    const on = phone();
    const app = on.start([twoChoices('ask-1')]);
    await app.post(app.items);
    const mainBtn = on.button('main');
    app.items.splice(0, 1, twoChoices('ask-1', [{ id: 'c0', label: 'dev' }]));
    await app.press(mainBtn);
    assert.deepEqual(app.done, [['toast', 'changed'], ['need', 'mac', 'mac/s1::ask-1']]);
  }

  // 4. Question became multi-select -> explains the change and opens the inbox item
  {
    const on = phone();
    const app = on.start([twoChoices('ask-1')]);
    await app.post(app.items);
    const devBtn = on.button('dev');
    app.items.splice(0, 1, twoChoices('ask-1', [{ id: 'c0', label: 'dev' }, { id: 'c1', label: 'main' }], { multiSelect: true }));
    await app.press(devBtn);
    assert.deepEqual(app.done, [['toast', 'changed'], ['need', 'mac', 'mac/s1::ask-1']]);
  }

  // 5. Option label at that index changed -> explains the change and opens the inbox item
  {
    const on = phone();
    const app = on.start([twoChoices('ask-1')]);
    await app.post(app.items);
    const devBtn = on.button('dev');
    app.items.splice(0, 1, twoChoices('ask-1', [{ id: 'c0', label: 'prod' }, { id: 'c1', label: 'main' }]));
    await app.press(devBtn);
    assert.deepEqual(app.done, [['toast', 'changed'], ['need', 'mac', 'mac/s1::ask-1']]);
  }
});


test('pre-upgrade legacy notification buttons without a NoticeSubjects token only open the inbox item', async () => {
  const on = phone();
  const app = on.start([permission('req-1')]);
  await app.post(app.items);
  // Pre-upgrade parameter-only Want carrying kettuButtonId + kettuNotifAction=allow (no kettuNotice, no uri).
  await app.press({
    parameters: {
      kettuButtonId: 'legacy-btn-1',
      kettuNotifAction: 'allow',
      kettuHostId: 'mac',
      kettuSessionId: 'mac/s1',
      kettuRequestId: 'req-1',
    },
  });
  assert.deepEqual(app.done, [['need', 'mac', 'req-1']]);
});

test('a withdrawn notification forgets its NoticeSubjects token so a late tap only opens the inbox item', async () => {
  const on = phone();
  const app = on.start([permission('req-1')]);
  await app.post(app.items);
  const allowBtn = on.button('notifActionAllowOnce');
  assert.ok(allowBtn);
  // Withdrawn from shade (waiting list empties), then same requestId reappears later.
  await app.post([]);
  await app.press(allowBtn);
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
});


test('external deep links carrying an old action and request only open that inbox request', async () => {
  const uris = [
    'com.anzhiyu.yuyucode.harmonyos://notification-action?hostId=mac&sessionId=mac%2Fs1&action=allow&requestId=req-1',
    'com.anzhiyu.yuyucode.harmonyos://notification-action?hostId=mac&sessionId=mac%2Fs1&action=deny&requestId=req-1',
    'com.anzhiyu.yuyucode.harmonyos://session?hostId=mac&sessionId=mac%2Fs1&action=allow&requestId=req-1',
    'com.anzhiyu.yuyucode.harmonyos://session?hostId=mac&sessionId=mac%2Fs1&action=deny&requestId=req-1',
  ];
  for (const uri of uris) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    await app.press({ uri });
    assert.deepEqual(app.done, [['need', 'mac', 'req-1']], uri);
  }
});

test('Allow opens the inbox item without resolving when showDetails or requireAuthBeforeAllow tightens after posting', async () => {
  for (const tighten of [
    (controller) => controller.setShowDetails(false),
    (controller) => controller.setRequireAuthBeforeAllow(true),
  ]) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    const allow = on.button('notifActionAllowOnce');
    assert.ok(allow, 'Allow once is offered before settings tighten');
    await tighten(app.controller);
    await app.press(allow);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
  }
});

test('Allow opens the inbox item when the waiting request only keeps a persistent allow_always option', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  const allow = on.button('notifActionAllowOnce');
  assert.ok(allow);
  app.items[0].request.entry.permission = {
    ...PERMISSION,
    options: [
      { optionId: 'always', label: 'Always allow', kind: 'allow_always' },
      { optionId: 'no', label: 'Deny', kind: 'reject_once' },
    ],
  };
  await app.press(allow);
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
});

test('a Bot work request allows a short command from its notification, but never a plan', async () => {
  const botWorkNeed = (patch = {}) => {
    const perm = { ...PERMISSION, ...patch };
    const step = { id: 'entry-req-1', kind: 'permission', permission: perm };
    const entry = { id: 'entry-req-1', kind: 'bot_work_request', botWorkRequest: { permission: perm, step } };
    const request = kit.openRequestFromEntry(entry);
    assert.ok(request);
    return { ...permission(), request };
  };

  // 1. Plain short command inside bot_work_request -> Allow resolves the permission
  {
    const on = phone();
    const app = on.start([botWorkNeed()]);
    await app.post(app.items);
    const allow = on.button('notifActionAllowOnce');
    assert.ok(allow);
    await app.press(allow);
    assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'yes']]);
  }

  // 2. Plan inside bot_work_request -> never offered Allow once, and an earlier Allow only opens the inbox item
  {
    const on = phone();
    const app = on.start([botWorkNeed({ plan: { markdown: '# Plan' } })]);
    await app.post(app.items);
    assert.equal(on.button('notifActionAllowOnce'), undefined, 'plan offers no Allow once button');
  }
  {
    const on = phone();
    const app = on.start([botWorkNeed()]);
    await app.post(app.items);
    const allow = on.button('notifActionAllowOnce');
    assert.ok(allow);
    app.items.splice(0, 1, botWorkNeed({ plan: { markdown: '# Plan' } }));
    await app.press(allow);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
  }
});

test('Allow and Deny never resolve a same-named session on another computer', async () => {
  for (const title of ['notifActionAllowOnce', 'notifActionDeny']) {
    const on = phone();
    const app = on.start([permission('req-1', 's1')]);
    await app.post(app.items);
    const pressed = on.button(title);
    assert.ok(pressed);
    app.items.splice(0, 1, permission('req-1', 's1', {
      id: 'other/s1::req-1',
      hostId: 'other',
      hostName: 'Other',
      sessionId: 'other/s1',
    }));
    await app.press(pressed);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']], title);
  }
});

test('Deny resolves a destructive permission from the notification while Allow is not offered', async () => {
  const on = phone();
  const risky = permission('req-1', 's1');
  risky.request.entry.permission = { ...PERMISSION, rawInput: 'rm -rf /', risk: 'destructive' };
  const app = on.start([risky]);
  await app.post(app.items);
  assert.equal(on.button('notifActionAllowOnce'), undefined);
  const deny = on.button('notifActionDeny');
  assert.ok(deny);
  await app.press(deny);
  assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'no']]);
});

test('locked notification Allow expires after 30s, or on cancel or background, downgrading to open only while Deny stays unaffected', async () => {
  // Pure envelope helpers must exist and enforce the 30s TTL and downgrade-to-open semantics.
  assert.equal(answers.LOCKED_ALLOW_TTL_MS, 30_000);
  const rawAllow = JSON.stringify({
    seq: 1,
    press: { action: 'allow', sessionId: 'mac/s1', requestId: 'req-1', entryId: 'entry-req-1', replyText: '' },
    queuedAt: 10_000,
    queuedLocked: true,
  });
  assert.equal(answers.resolvePendingPressEnvelope(rawAllow, 39_999)?.action, 'allow');
  assert.equal(answers.resolvePendingPressEnvelope(rawAllow, 40_000)?.action, 'open');
  assert.equal(answers.resolvePendingPressEnvelope(rawAllow, 9_999)?.action, 'open');
  const downgraded = JSON.parse(answers.downgradePendingAllowEnvelope(rawAllow));
  assert.equal(downgraded.press.action, 'open');
  assert.equal(downgraded.press.sessionId, 'mac/s1');
  assert.equal(downgraded.press.entryId, 'entry-req-1');

  const rawDeny = JSON.stringify({
    seq: 2,
    press: { action: 'deny', sessionId: 'mac/s1', requestId: 'req-1', entryId: 'entry-req-1', replyText: '' },
    queuedAt: 10_000,
    queuedLocked: true,
  });
  assert.equal(answers.downgradePendingAllowEnvelope(rawDeny), rawDeny);
  assert.equal(answers.resolvePendingPressEnvelope(rawDeny, 999_999)?.action, 'deny');

  // 1. Cancel unlock after locked Allow -> subsequent unlock only opens session (no resolvePermission).
  {
    const app = await inUse(0);
    await app.back(5_000, app.on.button('notifActionAllowOnce'));
    assert.equal(await app.unlock(lockRules.USER_AUTH_CANCELED), 'canceled');
    assert.deepEqual(app.done, []);
    assert.equal(await app.unlock(), 'success');
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
  }

  // 2. Return to background before unlocking after locked Allow -> later unlock only opens session.
  {
    const app = await inUse(0);
    await app.back(5_000, app.on.button('notifActionAllowOnce'));
    app.ability.onBackground();
    app.clock.now += 1_000;
    app.ability.onForeground();
    await app.settle();
    assert.equal(await app.unlock(), 'success');
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
  }

  // 3. Expire after 30s while locked -> first unlock succeeds but only opens session; 29.999s still allows.
  {
    const expired = await inUse(0);
    await expired.back(5_000, expired.on.button('notifActionAllowOnce'));
    expired.clock.now += 30_000;
    assert.equal(await expired.unlock(), 'success');
    assert.deepEqual(expired.done, [['need', 'mac', 'mac/s1::req-1']]);

    const fresh = await inUse(0);
    await fresh.back(5_000, fresh.on.button('notifActionAllowOnce'));
    fresh.clock.now += 29_999;
    assert.equal(await fresh.unlock(), 'success');
    assert.deepEqual(fresh.done, [['permission', 'mac/s1', 'req-1', 'yes']]);
  }

  // 4. Deny is never blocked by cancel, background, or 30s delay.
  {
    const app = await inUse(0);
    await app.back(5_000, app.on.button('notifActionDeny'));
    assert.equal(await app.unlock(lockRules.USER_AUTH_CANCELED), 'canceled');
    app.ability.onBackground();
    app.clock.now += 60_000;
    app.ability.onForeground();
    await app.settle();
    assert.equal(await app.unlock(), 'success');
    assert.deepEqual(app.done, ANSWER);
  }
});

test('The lock screen covers every page (26)', async () => {
  const app = await inUse(0);
  await app.back(100, app.on.button('notifActionAllowOnce'));
  assert.equal(await app.unlock(lockRules.USER_AUTH_BUSY), 'busy');
  assert.equal(app.page.security.locked, true);
  assert.equal(await app.unlock(), 'success');
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
});

const unavailable = (code) => () => { throw Object.assign(new Error('status'), { code }); };
const openRequest = [['need', 'mac', 'mac/s1::req-1']];

test('Retry the app lock when authentication status is pending', async () => {
  for (const entry of ['launch', 'foreground', 'manual', 'refresh', 'unlock']) {
    const app = entry === 'launch' ? await lockable(0) : await inUse(0);
    const press = app.on.button('notifActionAllowOnce');
    const before = app.prompt.shown;
    if (entry === 'refresh' || entry === 'unlock') await app.back(100, press);
    app.auth.getAvailableStatus = unavailable(lockRules.USER_AUTH_GENERAL_ERROR);
    if (entry === 'launch') await app.launch(press);
    if (entry === 'foreground') await app.back(100, press);
    if (entry === 'manual') app.lock.lockNow();
    if (entry === 'refresh') app.lock.refreshCapability();
    assert.notEqual(await app.unlock(), 'success', entry);
    assert.equal(app.page.security.locked, true, entry);
    assert.equal(app.prompt.shown, before);
    assert.equal(app.page.security.lastErrorCode, 0);
    assert.deepEqual(app.done, []);
    app.auth.getAvailableStatus = () => {};
    assert.equal(await app.unlock(), 'success');
    assert.equal(app.prompt.shown, before + 1);
    assert.equal(app.page.security.locked, false);
  }
});

test('Open the requested session when the device has no credentials', async () => {
  for (const entry of ['launch', 'beforeWant', 'foreground', 'unlock', 'refresh', 'manual']) {
    const app = entry === 'launch' ? await lockable(0) : await inUse(0);
    const press = app.on.button('notifActionAllowOnce');
    const before = app.prompt.shown;
    if (entry === 'foreground') {
      app.ability.onBackground();
      app.ability.onNewWant(press, {});
    } else if (!['launch', 'beforeWant'].includes(entry)) {
      await app.back(100, press);
    }
    app.auth.getAvailableStatus = (type) => unavailable(type === 1
      ? lockRules.USER_AUTH_NOT_ENROLLED : lockRules.USER_AUTH_TYPE_NOT_SUPPORT)();
    if (entry === 'launch') await app.launch(press);
    if (entry === 'beforeWant') await app.back(100, press);
    if (entry === 'foreground') app.ability.onForeground();
    if (entry === 'unlock') await app.unlock();
    if (entry === 'refresh') app.lock.refreshCapability();
    if (entry === 'manual') app.lock.lockNow();
    await app.settle();
    assert.equal(app.page.security.locked, false, entry);
    assert.equal(app.prompt.shown, before);
    assert.deepEqual(app.done, openRequest, entry);
  }
});

test('Use the normal notification action with the app lock off', async () => {
  const app = await lockable(0, { enabled: false });
  app.auth.getAvailableStatus = unavailable(lockRules.USER_AUTH_GENERAL_ERROR);
  await app.launch(app.on.button('notifActionAllowOnce'));
  app.lock.lockNow();
  assert.equal(app.page.security.locked, false);
  assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'yes']]);
});

test('an unreadable Allow preference still verifies Allow once and survives unrelated notification changes', async () => {
  const { openApp } = await import('./app-store.mjs');
  const key = 'notifRequireAuthAllow';
  let fail = true;
  const reads = [];
  const on = phone({
    getSync(k, fallback) {
      reads.push(k);
      if (k === key && fail) throw new Error('read');
      return on.stored.get(k) ?? fallback;
    },
  });
  on.stored.set(key, true);
  const app = on.start([permission()]);
  let verifies = 0;
  const { store, calls } = openApp(new Map(), {
    swarmFullSnapshotOf: () => undefined, swarmBadgeSummaryOf: () => undefined, swarmMemberInfoOf: () => undefined,
    notificationController: app.controller,
    securityLock: { verifySensitiveAction: async () => { verifies++; return 'canceled'; } },
  });
  const entry = { id: 'e', kind: 'permission', permission: {
    requestId: 'p', options: [{ optionId: 'one', kind: 'allow_once' }],
  } };
  store.installThread('h1/s', { sessionId: 'h1/s', status: 'ready', entries: [entry] });
  const result = await store.resolvePermissionOutcome('h1/s', 'p', 'one');
  assert.deepEqual([verifies, calls.length, result.status], [1, 0, 'failed']);
  await app.post(app.items);
  assert.equal(on.button('notifActionAllowOnce'), undefined);
  app.controller.setLiveUpdatesEnabled(false);
  assert.equal(on.stored.get(key), true);
  assert.equal(app.controller.snapshot().approvalReadFailed, true);
  assert.equal(await app.controller.setRequireAuthBeforeAllow(false), false);
  fail = false;
  reads.length = 0;
  app.controller.retryApprovalPreference();
  assert.deepEqual(reads, [key]);
  assert.equal(app.controller.snapshot().approvalReadFailed, false);
  assert.equal(app.controller.snapshot().prefs.requireAuthBeforeAllow, true);
  assert.equal(app.controller.snapshot().prefs.liveUpdates, false);
});

test('approval preference changes only after a successful flush and rolls back cached writes', async () => {
  const key = 'notifRequireAuthAllow';
  for (const previous of [undefined, true, false]) {
    const pending = Promise.withResolvers();
    const puts = [];
    let first = true;
    const on = phone({
      putSync(k, value) { puts.push(k); on.stored.set(k, value); },
      flush: async () => { if (first) { first = false; await pending.promise; } },
    });
    if (previous !== undefined) on.stored.set(key, previous);
    const { controller } = on.start();
    assert.equal(controller.snapshot().prefs.requireAuthBeforeAllow, previous ?? false);
    const saving = controller.setRequireAuthBeforeAllow(!previous);
    assert.equal(controller.snapshot().prefs.requireAuthBeforeAllow, previous ?? false);
    assert.deepEqual(puts, [key]);
    assert.equal(await controller.setRequireAuthBeforeAllow(!previous), false);
    controller.setLiveUpdatesEnabled(false);
    assert.deepEqual(puts, [key], 'no other flush can commit the unconfirmed change');
    pending.reject(new Error('disk full'));
    assert.equal(await saving, false);
    assert.equal(on.start().controller.snapshot().prefs.liveUpdates, false);
    assert.equal(on.stored.get(key), previous);
    assert.equal(on.start().controller.snapshot().prefs.requireAuthBeforeAllow, previous ?? false);
    assert.equal(await controller.setRequireAuthBeforeAllow(!previous), true);
    assert.equal(controller.snapshot().prefs.liveUpdates, false);
    assert.equal(on.start().controller.snapshot().prefs.requireAuthBeforeAllow, !previous);
  }
});

for (const state of ['muted', 'visible', 'preparing', 'publishing']) {
  test('account changes reconcile waiting alerts and the badge while ' + state, async () => {
    const enabled = state !== 'muted';
    const { openApp } = await import('./app-store.mjs');
    const { buildGlobalNeedItems } = await import('../main/ets/state/RequestStore.ts');
    const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'a' } } } };
    const { store } = openApp(new Map(), { accountSession, buildGlobalNeedItems, SUBSCRIPTION_DATES: false,
      relayRegions: { accountChanged() {} } });
    store.botShareQueue = () => ({ accountChanged() {} });
    store.closePairingSheet = store.refreshDevices = () => {};
    const host = { id: 'h1', hostKey: 'h1', name: 'Mac', platform: 'darwin', route: 'direct', addresses: [], account: 'a' };
    store.connections.get('h1').accountChanged = () => {
      if (accountSession.state.reading.account.id === 'a') store.showHost(host, 'connected');
      else store.showHost(host, 'unreachable', 'other_account');
    };
    store.accountChanged();
    const id = 'h1/work';
    store.sessions = [{ id, hostId: 'h1', hostName: 'Mac', agentId: 'pi', title: 'Work', updatedAt: 12,
      phase: 'needs_you', pendingRequestCount: 1, projectPath: '/app', projectName: 'App' }];
    store.hostNotificationsByHost.h1 = { signedIn: true, choices: { permission: enabled, turnEnded: false, errors: false } };
    const device = phone();
    const { controller } = device.start();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const published = [];
    for (const method of ['createWantAgent', 'publishRequest']) {
      const original = controller[method].bind(controller);
      controller[method] = async (...args) => {
        if (method === 'publishRequest') published.push(args[0].id);
        if (state === (method === 'createWantAgent' ? 'preparing' : 'publishing')) {
          entered.resolve();
          await release.promise;
        }
        return original(...args);
      };
    }
    let posted;
    store.onNotificationStateChanged = (items, count) => {
      posted = controller.syncWaitingItems(items, count, false, 'en', null, undefined,
        item => answers.NoticeSubjects.content(item, 'account-a', id => id));
    };
    store.syncNotificationsNow();
    const first = posted;
    if (state === 'preparing' || state === 'publishing') {
      await entered.promise;
    } else {
      await first;
      assert.equal(device.shade.size > 0, enabled);
    }
    assert.equal(controller.snapshot().activeWaitingCount, enabled ? 1 : 0);
    accountSession.state.reading.account.id = 'b';
    store.accountChanged();
    release.resolve();
    await Promise.all([first, posted]);
    if (state === 'preparing') assert.equal(published.length, 0);
    assert.equal(store.hosts[0].connectionReason, 'other_account');
    assert.equal(controller.snapshot().activeWaitingCount, 0);
    assert.equal(device.shade.size, 0);
    store.syncNotificationsNow();
    await posted;
    assert.equal(controller.snapshot().activeWaitingCount, 0);
    assert.equal(device.shade.size, 0);
    assert.equal(store.globalNeedItems().length, 1);
  });
}

test('reopening notification storage restores saved sounds before another choice is saved', () => {
  let unavailable = false;
  const device = phone({}, () => { if (unavailable) throw new Error('not ready'); });
  const initial = device.start().controller;
  initial.setSoundChoice('approval', 'none');
  initial.setSoundChoice('turnEnded', 'none');
  unavailable = true;
  const current = device.start().controller;
  assert.equal(current.snapshot().approvalReadFailed, true);
  assert.equal(current.snapshot().prefs.requireAuthBeforeAllow, true);
  current.retryApprovalPreference();
  assert.equal(current.snapshot().approvalReadFailed, true);
  unavailable = false;
  current.retryApprovalPreference();
  assert.equal(current.snapshot().approvalReadFailed, false);
  current.setSoundChoice('error', 'none');
  const saved = device.start().controller;
  assert.deepEqual(['approval', 'turnEnded', 'error'].map(key => saved.soundChoice(key)), ['none', 'none', 'none']);
});

test('reopening notification storage restores switches and existing notification buttons', async () => {
  let unavailable = false;
  const device = phone({}, () => { if (unavailable) throw new Error('not ready'); });
  const original = device.start([permission()]);
  original.controller.setTurnEndedEnabled(false);
  await original.post(original.items);
  const deny = device.button('notifActionDeny');
  unavailable = true;
  const app = device.start([permission()]);
  unavailable = false;
  app.controller.retryApprovalPreference();
  app.controller.setLiveUpdatesEnabled(false);
  const prefs = device.start().controller.snapshot().prefs;
  assert.equal(prefs.turnEnded, false);
  assert.equal(prefs.liveUpdates, false);
  await app.press(deny);
  assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'no']]);
});

test('a posted permission stays bound to its posting account, worker, Bot home and request incarnation', async () => {
  for (const changed of ['account', 'pairing', 'home', 'origin', 'time', 'duplicate']) {
    const on = phone();
    const app = on.start([permission('req-1', 's1', { botId: 'bot', botHomeHostId: 'home' })]);
    await app.post(app.items);
    const allow = on.button('notifActionAllowOnce');
    if (changed === 'account') app.store.owner = 'person-b';
    if (changed === 'pairing') app.store.pairings.set('mac', 'paired-again');
    if (changed === 'home') app.store.pairings.set('home', 'another-home');
    if (changed === 'origin') app.items[0].botHomeHostId = 'different';
    if (changed === 'time') app.items[0].askedAt++;
    if (changed === 'duplicate') app.items.push({ ...app.items[0], id: 'mac/s1::other' });
    await app.press(allow);
    assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']], changed);
    assert.doesNotMatch(JSON.stringify([...on.stored]), /person-a|pairing\/mac|npm test/);
  }
});

test('re-publishing an identical request for a different owner retires the previous buttons', async () => {
  const on = phone();
  const app = on.start([permission()]);
  await app.post(app.items);
  const old = on.button('notifActionDeny');
  app.store.owner = 'person-b';
  await app.post(app.items);
  const current = on.button('notifActionDeny');
  assert.notEqual(current.parameters.kettuNotice, old.parameters.kettuNotice);
  await app.press(old);
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s1::req-1']]);
  await app.press(current);
  assert.deepEqual(app.done[1], ['permission', 'mac/s1', 'req-1', 'no']);
});

test('a reply entered before the waiting list arrives is only readable on the original question', async () => {
  const on = phone();
  const item = question();
  await on.start().post([item]);
  const app = on.start();
  await app.press(on.button('notifActionReply'), 'Only in the original request');
  assert.equal(app.drafts.size, 0);
  assert.deepEqual(app.done, [['need', 'mac', item.id]]);
  const notes = app.store.inboxNotes;
  const find = async row => notes.get(await answers.NoticeSubjects.replyKey(row,
    app.store.workflowOwner(), app.store.hostPairingKey))?.text;
  assert.equal(await find(item), 'Only in the original request');
  assert.equal(await find(question('another')), undefined);
  assert.equal(await find({ ...item, askedAt: 2 }), undefined);
  app.store.owner = 'different';
  assert.equal(await find(item), undefined);
  app.store.owner = 'person-a';
  app.store.pairings.set('mac', 'other');
  assert.equal(await find(item), undefined);
});

test('only an accepted Bot reply clears its matching notification draft before advancing', async () => {
  const Card = part('components/BotThreadCardsV2.ets', '  private finishReply(', '  private async sendPermission(', answers);
  for (const change of ['accepted', 'edited', 'skipped', 'gone', 'failed', 'closed', 'replaced']) {
    const calls = [];
    let text = 'From notification';
    const card = Object.assign(new Card(), {
      hostForeground: true, sessionId: 'home/chat', entry: { step: { question: { requestId: 'ask' } } },
      lang: 'en',
      questionDraft: {
        read: () => [{ question: 0, choices: [], text }],
        discard: () => calls.push('discard'),
      },
      store: {
        submitQuestion: async (sessionId, requestId, submitted) => {
          assert.equal(sessionId, 'home/chat');
          assert.equal(requestId, 'ask');
          assert.equal(submitted[0]?.text, change === 'skipped' ? undefined : text);
          calls.push('sent');
          if (change === 'edited') text = 'A later draft';
          if (change === 'closed') card.closed = true;
          if (change === 'replaced') card.entry.step.question.requestId = 'different';
          if (change === 'gone') return { gone: true };
          if (change === 'failed') return { failure: 'offline' };
          return {};
        },
      },
      onAnswered: () => calls.push('advance'),
    });
    const pending = card.submitWorkQuestion('ask', change === 'skipped' ? [] : card.questionDraft.read());
    if (change === 'failed') await assert.rejects(pending);
    else await pending;
    const expected = ['sent'];
    if (change === 'accepted') expected.push('discard');
    if (['accepted', 'edited', 'skipped'].includes(change)) expected.push('advance');
    assert.deepEqual(calls, expected, change);
  }
});

test('a retired notification format without posting identity cannot answer the current request', async () => {
  const on = phone();
  const original = on.start([permission()]);
  await original.post(original.items);
  const button = on.button('notifActionAllowOnce');
  const kept = JSON.parse(on.stored.get('notifSubjects'));
  delete kept[0].subject.digest;
  on.stored.set('notifSubjects', JSON.stringify(kept));
  const later = on.start([permission()]);
  await later.press(button);
  assert.deepEqual(later.done, [['need', 'mac', 'mac/s1::req-1']]);
});

test('a late failed reply keeps its draft without covering the newer notification the user opened', async () => {
  const on = phone();
  const app = on.start([question(), permission('req-2', 's2')]);
  await app.post(app.items);
  const second = [...on.shade.values()].find(row => row.wantAgent?.parameters.kettuSessionId === 'mac/s2');
  assert.ok(second);
  const entered = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  app.store.submitTypedReply = (...args) => {
    entered.resolve(args.slice(0, 3));
    return receipt.promise;
  };
  const { page } = app;
  page.currentTab = 1;
  page.overviewRoute = { kind: 'overview', visit: 1 };
  const open = page.pushShell;
  page.pushShell = target => {
    page.overviewRoute = { ...target, visit: page.overviewRoute.visit + 1 };
    open(target);
  };
  const pending = app.press(on.button('notifActionReply'), 'On dev');
  assert.deepEqual(await entered.promise, ['mac/s1', 'ask-1', 'On dev']);
  app.ability.captureIncomingWant(second.wantAgent);
  page.pendingDeepLink = app.pending.get('page');
  page.consumeDeepLink();
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s2::req-2']]);
  receipt.resolve(false);
  await pending;
  assert.deepEqual(app.done, [['need', 'mac', 'mac/s2::req-2']]);
  const key = await answers.NoticeSubjects.replyKey(app.items[0], app.store.workflowOwner(), app.store.hostPairingKey);
  assert.equal(app.store.inboxNotes.get(key)?.text, 'On dev');
});

// yuyu: A failed read can leave the same request on screen. The notification still identifies its exact contents.
test('a matching notification can answer a retained request after a failed read', async () => {
  for (const state of ['failed', 'stale']) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    app.store.pendingAsksBySession['mac/s1'] = {
      requests: [app.items[0].request], loading: false,
      failure: state === 'failed' ? 'timeout' : undefined, readKey: state === 'stale' ? '' : 'known',
    };
    await app.press(on.button('notifActionAllowOnce'));
    assert.deepEqual(app.done, [['permission', 'mac/s1', 'req-1', 'yes']], state);
  }
});

async function pressDuringRead(change) {
  const on = phone();
  const replying = change === 'reply';
  const app = on.start([replying ? question() : permission()]);
  await app.post(app.items);
  const id = 'mac/s1';
  const entered = Promise.withResolvers();
  const read = Promise.withResolvers();
  const waits = [];
  const arriving = change === 'arrived';
  if (arriving) app.items.length = 0;
  // A background read can be in flight while the retained card's loading flag is false.
  let reading = true;
  app.store.pendingAsksBySession[id] = { requests: app.items.map(it => it.request), loading: arriving, readKey: 'old' };
  app.store.readingPendingAsks = session => session === id && reading;
  app.store.waitForPendingAsks = session => {
    waits.push(session);
    entered.resolve(session);
    return read.promise;
  };
  const action = replying ? 'notifActionReply' : change === 'deny' ? 'notifActionDeny' : 'notifActionAllowOnce';
  const pressing = app.press(on.button(action), replying ? 'use dev' : undefined);
  assert.equal(await Promise.race([entered.promise, pressing.then(() => 'finished early')]), id, change);
  assert.deepEqual(app.done, [], change);
  if (arriving) app.items.push(permission());
  if (change === 'changed' || change === 'changed after leaving') {
    app.items[0].request.entry.permission = { ...PERMISSION, rawInput: 'npm run release' };
  }
  if (change === 'gone') app.items.length = 0;
  if (change === 'locked') app.page.security.locked = true;
  if (change === 'account') app.store.owner = 'person-b';
  if (change === 'pairing') app.store.pairings.set('mac', 'replacement');
  if (change === 'connection') app.store.generation++;
  if (change === 'left' || change === 'changed after leaving') app.page.navStack = [{ id: 42 }];
  if (change !== 'timeout') {
    reading = false;
    app.store.pendingAsksBySession[id] = {
      requests: app.items.map(it => it.request), loading: false, readKey: change === 'failed' ? '' : 'new',
    };
  }
  read.resolve(change === 'timeout' ? 'Request timed out' : undefined);
  await pressing;
  assert.deepEqual(waits, [id], change);
  return app.done;
}

test('a notification waits for its own read and answers the exact request once', async () => {
  for (const change of ['same', 'arrived', 'failed', 'left']) {
    assert.deepEqual(await pressDuringRead(change), [['permission', 'mac/s1', 'req-1', 'yes']], change);
  }
  assert.deepEqual(await pressDuringRead('deny'), [['permission', 'mac/s1', 'req-1', 'no']]);
  assert.deepEqual(await pressDuringRead('reply'), [['question', 'mac/s1', 'ask-1', 'use dev']]);
});

test('a changed or missing request opens its original inbox item unless the user left', async () => {
  for (const change of ['changed', 'gone']) {
    assert.deepEqual(await pressDuringRead(change), [['need', 'mac', 'mac/s1::req-1']], change);
  }
  assert.deepEqual(await pressDuringRead('changed after leaving'), []);
});

test('a read cannot carry a notification decision across a lock, account, pairing or connection change', async () => {
  for (const change of ['locked', 'account', 'pairing', 'connection']) {
    const done = await pressDuringRead(change);
    assert.ok(!done.some(([action]) => action === 'permission'), change);
  }
});

test('a notification wait timeout explains the failure and leaves the original item open to retry', async () => {
  const done = await pressDuringRead('timeout');
  assert.deepEqual(done.filter(([action]) => action === 'toast'), [['toast', 'Request timed out']]);
  assert.deepEqual(done.filter(([action]) => action !== 'toast'), [['need', 'mac', 'mac/s1::req-1']]);
});

test('a notification rechecks a new read before writing and ignores other sessions', async () => {
  for (const when of ['before write', 'other session']) {
    const on = phone();
    const app = on.start([permission()]);
    await app.post(app.items);
    const reloading = { requests: [app.items[0].request], loading: true, readKey: 'new round' };
    if (when === 'before write') {
      const send = app.store.resolvePermissionOutcome;
      app.store.resolvePermissionOutcome = (...args) => {
        app.store.pendingAsksBySession['mac/s1'] = reloading;
        return send(...args);
      };
    } else {
      app.store.pendingAsksBySession[when === 'other session' ? 'mac/s2' : 'mac/s1'] = reloading;
    }
    await app.press(on.button('notifActionAllowOnce'));
    assert.deepEqual(app.done, when === 'other session'
      ? [['permission', 'mac/s1', 'req-1', 'yes']]
      : [['need', 'mac', 'mac/s1::req-1']], when);
  }
});
