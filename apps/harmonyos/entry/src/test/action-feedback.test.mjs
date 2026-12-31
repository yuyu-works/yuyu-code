import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { openApp } from './app-store.mjs';
import { normalizedDeviceName } from '../../../yuyu_kit/src/main/ets/index.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
import { isUnknownMethodError } from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as errorWords from '../main/ets/state/ErrorWords.ts';

const at = (p) => new URL(`../main/ets/${p}`, import.meta.url);
const read = (p) => readFileSync(at(p), 'utf8');
const actionFeedback = existsSync(at('state/ActionFeedback.ts'))
  ? await import(at('state/ActionFeedback.ts'))
  : {};

function extractMethod(src, name, occurrence = 0) {
  const re = new RegExp(`  (?:private |public )?(?:async )?${name}\\(`, 'g');
  let match = null;
  for (let k = 0; k <= occurrence; k++) {
    match = re.exec(src);
    if (match === null) return '';
  }
  let depth = 0;
  const open = src.indexOf('{', match.index);
  if (open < 0) return '';
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) {
      return src.slice(match.index, i + 1);
    }
  }
  return '';
}

function buildClassFromMethods(filePath, names, deps = {}, extraBody = '') {
  const src = read(filePath);
  const methods = names.map((entry) => {
    if (typeof entry === 'string') return extractMethod(src, entry, 0);
    return extractMethod(src, entry[0], entry[1]);
  });
  const mergedDeps = {
    normalizedDeviceName, yuyuAppText, isUnknownMethodError,
    ...botFeedback,
    ...errorWords,
    ...actionFeedback,
    ...deps,
  };
  const cls = stripTypeScriptTypes(`class Harness {\n${methods.join('\n\n')}\n${extraBody}\n}`);
  return new Function(...Object.keys(mergedDeps), `${cls}\nreturn Harness;`)(...Object.values(mergedDeps));
}

function assertNoRawToken(text, tokens) {
  for (const tok of tokens) {
    assert.ok(!text.includes(tok), `Leaked raw token "${tok}" in: ${text}`);
  }
}

// 1. HostAddedSetupSheet.finish (HostsView.ets)
test('HostAddedSetupSheet.finish keeps sheet open and reports refusal and lost connection in EN and ZH', async () => {
  const Harness = buildClassFromMethods('pages/HostsView.ets', ['finish', 'restoreNotifications']);

  for (const [lang, err, expectEn, expectZh] of [
    ['en', Object.assign(new Error(''), { code: 'permission_denied' }), /did not save.*did not allow/i, null],
    ['zh-CN', Object.assign(new Error(''), { code: 'permission_denied' }), null, /未能保存.*拒绝/],
    ['en', new Error('Host is offline'), /did not save.*not connected/i, null],
    ['zh-CN', new Error('Host is offline'), null, /未能保存.*未连接/],
    ['en', new Error('host_restarted'), /connection dropped|may have already taken effect/i, null],
    ['zh-CN', new Error('host_restarted'), null, /连接中断|可能已经生效/],
  ]) {
    const h = new Harness();
    let dismissed = 0;
    const toasts = [];
    Object.assign(h, {
      hostId: 'h1', nameDraft: 'Mac',
      notifyPermission: true,
      notifyTurnEnded: false,
      notifyErrors: true,
      saving: false,
      errorText: '',
      strings: { language: lang },
      onDismiss: () => { dismissed += 1; },
      store: {
        hostNotificationsByHost: {},
        hostById: () => ({ name: 'Mac' }),
        updateHostNotifications: async () => { throw err; },
        showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      },
    });

    await h.finish();
    assert.equal(dismissed, 0, `Sheet must stay open on failure (${lang})`);
    assert.equal(h.saving, false);
    assert.ok(h.errorText.length > 0 || toasts.length > 0, `Must surface failure message (${lang})`);
    const shown = h.errorText || toasts[0].msg;
    assertNoRawToken(shown, ['permission_denied', 'host_restarted']);
    if (expectEn) assert.match(shown, expectEn);
    if (expectZh) assert.match(shown, expectZh);
  }

  // Dismisses cleanly on success
  const okHarness = new Harness();
  let dismissed = 0;
  Object.assign(okHarness, {
    hostId: 'h1', nameDraft: 'Mac',
    notifyPermission: true,
    notifyTurnEnded: true,
    notifyErrors: true,
    saving: false,
    errorText: 'stale error',
    strings: { language: 'en' },
    onDismiss: () => { dismissed += 1; },
    store: {
      hostById: () => ({ name: 'Mac' }),
      updateHostNotifications: async () => ({}),
      showToast: () => {},
    },
  });
  await okHarness.finish();
  assert.equal(dismissed, 1);
  assert.equal(okHarness.errorText, '');
});

// 2. ArtifactsTabView.restoreBatch (ArtifactsTabView.ets)
test('ArtifactsTabView.restoreBatch reports one counted failure message and lets Undo retry only failed artifacts', async () => {
  const Harness = buildClassFromMethods('pages/ArtifactsTabView.ets', ['restoreBatch'], {
    sessionStrings: (lang) => ({ retryAction: lang === 'zh-CN' ? '重试' : 'Retry' }),
  });

  for (const [lang, err, expectedRegex] of [
    ['en', Object.assign(new Error(''), { code: 'permission_denied' }), /2 artifacts could not be restored.*did not allow/i],
    ['zh-CN', Object.assign(new Error(''), { code: 'permission_denied' }), /2 个产物未能恢复.*拒绝/],
    ['en', new Error('Host is offline'), /2 artifacts could not be restored.*not connected/i],
    ['zh-CN', new Error('Host is offline'), /2 个产物未能恢复.*未连接/],
  ]) {
    const h = new Harness();
    const toasts = [];
    const calls = [];
    let failRemaining = true;
    Object.assign(h, {
      strings: { language: lang },
      copy: () => ({ undo: lang === 'zh-CN' ? '撤销' : 'Undo', couldNotCompleteChange: 'failed' }),
      store: {
        changeArtifact: async (item, method) => {
          calls.push([item.id, method]);
          if (failRemaining && item.id !== 'a1') throw err;
        },
        showToast: (msg, actionLabel, onAction, icon) => {
          toasts.push({ msg, actionLabel, onAction, icon });
        },
      },
    });

    const items = [
      { id: 'a1', title: 'One' },
      { id: 'a2', title: 'Two' },
      { id: 'a3', title: 'Three' },
    ];
    await h.restoreBatch(items);

    assert.equal(toasts.length, 1, 'Must show one combined message, not one per artifact');
    assert.match(toasts[0].msg, expectedRegex);
    assertNoRawToken(toasts[0].msg, ['permission_denied', 'Host is offline']);
    assert.equal(typeof toasts[0].onAction, 'function', 'Undo/Retry must be retryable from toast');

    // Retrying invokes undelete only for the 2 artifacts that failed.
    failRemaining = false;
    calls.length = 0;
    toasts[0].onAction();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [['a2', 'undelete'], ['a3', 'undelete']]);
    assert.equal(toasts.length, 1, 'Successful retry must not add another error toast');
  }

  // Mid-flight disconnect uses uncertain wording and still keeps Undo retryable.
  const hDrop = new Harness();
  const dropToasts = [];
  Object.assign(hDrop, {
    strings: { language: 'zh-CN' },
    copy: () => ({ undo: '撤销', couldNotCompleteChange: '失败' }),
    store: {
      changeArtifact: async () => { throw new Error('host_restarted'); },
      showToast: (msg, actionLabel, onAction) => { dropToasts.push({ msg, actionLabel, onAction }); },
    },
  });
  await hDrop.restoreBatch([{ id: 'a1', title: 'One' }, { id: 'a2', title: 'Two' }]);
  assert.equal(dropToasts.length, 1);
  assert.match(dropToasts[0].msg, /连接中断|可能已经生效/);
  assert.equal(typeof dropToasts[0].onAction, 'function');
});

// 3 & 4a. HomeSessionsTab.handleProjectMove (projects.setPinnedOrder & moveProject)
test('HomeSessionsTab.handleProjectMove reports failures and bumps tick on pinned_order and host_move', async () => {
  const Harness = buildClassFromMethods('pages/HomeSessionsTab.ets', ['handleProjectMove', 'applyReorder'], {
    computeHomeProjectReorder: (_items, from, to) => {
      if (from === 0 && to === 1) return { kind: 'pinned_order', hostId: 'h1', order: ['p2', 'p1'] };
      return { kind: 'host_move', hostId: 'h1', projectPath: '/b', beforePath: '/a' };
    },
    isProjectRowPinned: () => false,
  });

  // pinned_order failure: refusal + lost connection (EN & ZH)
  for (const [lang, err, expectedRegex] of [
    ['en', Object.assign(new Error(''), { code: 'permission_denied' }), /order did not change.*did not allow/i],
    ['zh-CN', Object.assign(new Error(''), { code: 'permission_denied' }), /顺序未能更改.*拒绝/],
    ['en', new Error('Host is offline'), /order did not change.*not connected/i],
    ['zh-CN', new Error('host_restarted'), /连接中断|可能已经生效/],
  ]) {
    const h = new Harness();
    const toasts = [];
    Object.assign(h, {
      tick: 0,
      lang: () => lang,
      store: {
        isHostConnected: () => true,
        homeFlatProjectOrder: [],
        setPinnedProjectOrderResult: async () => ({ ok: false, error: err }),
        requestHost: async () => { throw err; },
        refreshHostProjects: async () => {},
        showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      },
    });
    h.handleProjectMove([], 0, 1, true);
    await Promise.resolve();
    assert.equal(toasts.length, 1, `pinned_order failure must toast (${lang})`);
    assert.match(toasts[0].msg, expectedRegex);
    assert.ok(h.tick > 0, 'tick must advance so list snaps back to true order');
  }

  // host_move failure: refusal + offline (EN & ZH)
  for (const [lang, err, expectedRegex] of [
    ['en', Object.assign(new Error(''), { code: 'permission_denied' }), /order did not change.*did not allow/i],
    ['zh-CN', Object.assign(new Error(''), { code: 'permission_denied' }), /顺序未能更改.*拒绝/],
    ['en', new Error('offline'), /order did not change.*not connected/i],
    ['zh-CN', new Error('host_restarted'), /连接中断|可能已经生效/],
  ]) {
    const h = new Harness();
    const toasts = [];
    Object.assign(h, {
      tick: 0,
      lang: () => lang,
      store: {
        isHostConnected: () => err.message !== 'offline',
        homeFlatProjectOrder: [],
        moveProjectResult: async () => ({ ok: false, error: err }),
        showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      },
    });
    h.handleProjectMove([], 1, 0, true);
    await Promise.resolve();
    assert.equal(toasts.length, 1, `host_move failure must toast (${lang})`);
    assert.match(toasts[0].msg, expectedRegex);
    assert.ok(h.tick > 0, 'tick must advance so list snaps back to true order');
  }
});

// 4b. AppStore moveProjectResult & toggleSessionMutedAction
test('AppStore preserves error reasons for moveProjectResult and reports failures in toggleSessionMutedAction', async () => {
  const storeSrc = read('state/AppStore.ets');
  assert.match(storeSrc, /async moveProjectResult\(/, 'AppStore must expose moveProjectResult');
  assert.match(storeSrc, /async setSessionMutedResult\(/, 'AppStore must expose setSessionMutedResult');
  assert.match(storeSrc, /toggleSessionMutedAction\(/, 'AppStore must expose toggleSessionMutedAction');

  const Harness = buildClassFromMethods('state/AppStore.ets', [
    'moveProjectResult',
    'issue', 'canMuteHost',
    'sameSessionConnection',
    'setSessionMutedResult',
    'toggleSessionMutedAction',
  ], {
    IOS_PARITY_UI: false,
    recordSet: (rec, key, val) => ({ ...rec, [key]: val }),
  });

  // moveProjectResult rolls back and preserves refusal error
  const moveH = new Harness();
  const permErr = Object.assign(new Error(''), { code: 'permission_denied' });
  Object.assign(moveH, {
    clients: new Map([['h1', {
      wire: { moveProject: () => ({ method: 'projects.move' }) },
      call: async () => { throw permErr; },
    }]]),
    hostOnline: () => true,
    hostProjectsByHost: { h1: [{ path: '/a' }, { path: '/b' }] },
    saveListsToCache: () => {},
  });
  const moveRes = await moveH.moveProjectResult('h1', '/b', '/a');
  assert.equal(moveRes.ok, false);
  assert.equal(moveRes.error, permErr);
  assert.deepEqual(moveH.hostProjectsByHost.h1.map((p) => p.path), ['/a', '/b']);

  // toggleSessionMutedAction reports refusal and lost connection in EN & ZH
  for (const [muted, lang, err, expectedRegex] of [
    [true, 'en', permErr, /still on.*did not allow/i],
    [false, 'en', permErr, /still muted.*did not allow/i],
    [true, 'zh-CN', permErr, /保持开启.*拒绝/],
    [false, 'zh-CN', permErr, /静音状态.*拒绝/],
    [true, 'en', new Error('Host is offline'), /still on.*not connected/i],
    [true, 'zh-CN', new Error('host_restarted'), /连接中断|可能已经生效/],
  ]) {
    const muteH = new Harness();
    const toasts = [];
    const client = {
      wire: { setMutedSessions: () => ({ method: 'notifications.set' }) },
      call: async () => { throw err; },
    };
    Object.assign(muteH, {
      sessionIssues: new Map(),
      hostOnline: () => err.message !== 'Host is offline',
      mutedSessionsByHost: { h1: muted ? [] : ['s1'] },
      target: () => err.message === 'Host is offline' ? undefined : { id: 's1', client, generation: 1 },
      showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
    });
    const ok = await muteH.toggleSessionMutedAction('h1/s1', muted, lang);
    assert.equal(ok, false);
    assert.equal(toasts.length, 1);
    assert.match(toasts[0].msg, expectedRegex);
    assertNoRawToken(toasts[0].msg, ['permission_denied', 'host_restarted']);
  }

  // HomeSessionsTab, ProjectPage, SessionDetailPage, and Index notification mute route through toggleSessionMutedAction.
  assert.match(read('pages/HomeSessionsTab.ets'), /toggleSessionMutedAction\(/);
  assert.match(read('pages/ProjectPage.ets'), /toggleSessionMutedAction\(/);
  assert.match(read('pages/SessionDetailPage.ets'), /toggleSessionMutedAction\(/);
  assert.match(read('pages/Index.ets'), /toggleSessionMutedAction\(/);
});

// 5. MediaViewerSheet.saveActiveMedia & ToastOverlay inside sheet
test('MediaViewerSheet.saveActiveMedia reports save failures in EN and ZH, stays quiet on cancel, and renders ToastOverlay', async () => {
  const viewerSrc = read('components/MediaViewerSheet.ets');
  assert.match(viewerSrc, /ToastOverlay\(/, 'MediaViewerSheet (presented in bindSheet) must include ToastOverlay');

  for (const [zh, mediaKind, saveOutcome, expectedRegex] of [
    [false, 'image', { status: 'failed', error: Object.assign(new Error(''), { code: 'permission_denied' }) }, /Could not save image\..*not allowed/i],
    [true, 'image', { status: 'failed', error: Object.assign(new Error(''), { code: 'permission_denied' }) }, /无法保存图片。.*权限/],
    [false, 'video', { status: 'failed', error: new Error('No space left on device') }, /Could not save video\..*No space left on device/i],
    [true, 'video', { status: 'failed', error: new Error('host_restarted') }, /连接中断|可能已经生效/],
    [false, 'image', { status: 'cancelled' }, null],
  ]) {
    const Harness = buildClassFromMethods('components/MediaViewerSheet.ets', ['saveActiveMedia'], {
      showAppToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      decodeFlexibleBase64: () => new Uint8Array([1, 2, 3]),
      saveMediaBytesToDeviceResult: async () => saveOutcome,
    });
    const h = new Harness();
    const toasts = [];
    Object.assign(h, {
      zh,
      savingMedia: false,
      currentItem: () => ({ sourceKey: 'k1', mediaKind, name: mediaKind === 'video' ? 'clip.mp4' : 'pic.png' }),
      slotStateOf: () => ({ status: 'ready', dataUrl: 'data:image/png;base64,AQID' }),
      getUIContext: () => ({ getHostContext: () => ({}) }),
      store: {
        showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      },
    });

    await h.saveActiveMedia();
    assert.equal(h.savingMedia, false);
    if (expectedRegex === null) {
      assert.equal(toasts.length, 0, 'Cancelling the system picker must not show an error toast');
    } else {
      assert.equal(toasts.length, 1);
      assert.match(toasts[0].msg, expectedRegex);
      assertNoRawToken(toasts[0].msg, ['permission_denied', 'host_restarted']);
    }
  }
});

// 6. SideChatSheet.handleUndoClear & ToastOverlay inside sheet
test('SideChatSheet.handleUndoClear keeps Undo visible on failure so user can retry, and renders ToastOverlay', async () => {
  const sheetSrc = read('components/SideChatSheet.ets');
  assert.match(sheetSrc, /ToastOverlay\(/, 'SideChatSheet (presented in bindSheet) must include ToastOverlay');

  for (const [lang, err, expectedRegex] of [
    ['en', Object.assign(new Error(''), { code: 'permission_denied' }), /not restored.*did not allow/i],
    ['zh-CN', Object.assign(new Error(''), { code: 'permission_denied' }), /未能恢复.*拒绝/],
    ['en', new Error('Host is offline'), /not restored.*not connected/i],
    ['zh-CN', new Error('host_restarted'), /连接中断|可能已经生效/],
  ]) {
    const toasts = [];
    const Harness = buildClassFromMethods('components/SideChatSheet.ets',
      ['runSideAction', 'handleClear', 'handleUndoClear'], {
        showAppToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      });
    const h = new Harness();
    let releaseCall = () => {};
    let attempt = 0;
    Object.assign(h, {
      sessionId: 'h1/s1',
      pending: new PendingActionTracker(() => {}),
      cleared: true,
      clearing: false,
      undoingClear: false,
      clearTimer: -1,
      strings: { language: lang },
      isAnswering: () => false,
      store: {
        sideClearResult: async () => {
          attempt += 1;
          await new Promise((resolve) => { releaseCall = resolve; });
          if (attempt === 1) return { ok: false, error: err };
          return { ok: true };
        },
        showToast: (msg, _label, _cb, icon) => { toasts.push({ msg, icon }); },
      },
    });

    // While in flight, cleared must stay true so Undo does not disappear before answer arrives.
    const first = h.handleUndoClear();
    assert.equal(h.cleared, true, 'Undo must stay visible while waiting for host answer');
    releaseCall();
    await first;

    // After failure, cleared stays true so Undo can be tried again, and failure is toasted.
    assert.equal(h.cleared, true, 'Undo must remain available after failure');
    assert.equal(toasts.length, 1);
    assert.match(toasts[0].msg, expectedRegex);
    assertNoRawToken(toasts[0].msg, ['permission_denied', 'host_restarted']);

    // Second attempt succeeds and clears the Undo button.
    const second = h.handleUndoClear();
    releaseCall();
    await second;
    assert.equal(h.cleared, false, 'Undo clears once restore succeeds');
  }
});

// 7. Pure ActionFeedback helpers & edge cases
test('ActionFeedback pure helpers format refusal, offline, timeout, disconnect, and device save errors in EN and ZH', async () => {
  const {
    appActionFailedLead,
    artifactDeleteBatchLeads,
    artifactRestoreBatchLeads,
    formatAppActionFailure,
    formatMediaSaveFailure,
    resolveSideChatClearOutcome,
    resolveSideChatUndoOutcome,
    runArtifactBatch,
    runSheetSubmit,
  } = actionFeedback;

  // All 6 primary action kinds have non-empty EN and ZH leads.
  for (const kind of [
    'host_notifications',
    'project_reorder',
    'session_mute',
    'session_unmute',
    'artifact_restore',
    'media_save_image',
    'media_save_video',
    'side_chat_undo_clear',
  ]) {
    const en = appActionFailedLead(kind, 'en');
    const zh = appActionFailedLead(kind, 'zh-CN');
    assert.ok(en.length > 0, `Missing EN lead for ${kind}`);
    assert.ok(zh.length > 0, `Missing ZH lead for ${kind}`);
  }

  // Timeout & mid-flight disconnect never falsely claim old state still holds.
  const timeoutEn = formatAppActionFailure('session_mute', new Error('Host response timed out'), 'en');
  assert.ok(!/still on/i.test(timeoutEn));
  assert.match(timeoutEn, /may have already taken effect/i);

  const dropZh = formatAppActionFailure('project_reorder', new Error('connection_lost'), 'zh-CN');
  assert.ok(!dropZh.includes('未能更改'));
  assert.match(dropZh, /可能已经生效/);

  // Local device save permission refusal does not blame "this computer".
  const mediaPermEn = formatMediaSaveFailure('image', { code: 201, message: '' }, 'en');
  assert.match(mediaPermEn, /Could not save image\./);
  assert.match(mediaPermEn, /Storage access was not allowed/i);
  assert.ok(!/computer/i.test(mediaPermEn));

  const mediaSpaceZh = formatMediaSaveFailure('video', { code: 'ENOSPC', message: '' }, 'zh-CN');
  assert.match(mediaSpaceZh, /无法保存视频。/);
  assert.match(mediaSpaceZh, /存储空间不足/);

  // BusinessError carrying both a numeric code and raw English message prefers the localized code table.
  const businessSpaceZh = formatMediaSaveFailure('image', { code: 13900025, message: 'No space left on device' }, 'zh-CN');
  assert.equal(businessSpaceZh, '无法保存图片。设备存储空间不足。');
  const businessSpaceEn = formatMediaSaveFailure('image', { code: 13900025, message: 'No space left on device' }, 'en');
  assert.equal(businessSpaceEn, 'Could not save image. Not enough storage space on this device.');
  const businessPermZh = formatMediaSaveFailure('video', { code: 201, message: 'Permission denied' }, 'zh-CN');
  assert.equal(businessPermZh, '无法保存视频。没有保存文件的权限，请检查权限后重试。');

  const mediaAudioEn = formatMediaSaveFailure('audio', new Error('No space left on device'), 'en');
  assert.match(mediaAudioEn, /Could not save audio\. No space left on device/);

  // Batch restore & delete leads support singular and plural counts.
  const batchRes = await runArtifactBatch(
    ['a1', 'a2', 'a3'],
    async (id) => {
      if (id === 'a2') throw Object.assign(new Error(''), { code: 'forbidden' });
    },
    artifactRestoreBatchLeads('en'),
    'en',
  );
  assert.deepEqual(batchRes.succeeded, ['a1', 'a3']);
  assert.deepEqual(batchRes.failed, ['a2']);
  assert.match(batchRes.failureMessage, /^1 artifact could not be restored\..*did not allow/i);

  const delRes = await runArtifactBatch(
    ['a1', 'a2'],
    async () => { throw new Error('offline'); },
    artifactDeleteBatchLeads('zh-CN'),
    'zh-CN',
  );
  assert.equal(delRes.failed.length, 2);
  assert.match(delRes.failureMessage, /^2 个产物未能移至废纸篓。.*未连接/);

  // Sheet submit & side chat transitions keep UI truthful on failure.
  const sheetFail = await runSheetSubmit(
    async () => { throw new Error('offline'); },
    'host_notifications',
    'en',
  );
  assert.equal(sheetFail.dismiss, false);
  assert.match(sheetFail.errorMessage, /not connected/i);

  const clearFail = resolveSideChatClearOutcome({ ok: false, error: new Error('offline') }, 'en');
  assert.equal(clearFail.cleared, false);
  assert.match(clearFail.errorMessage, /not cleared.*not connected/i);

  const undoFail = resolveSideChatUndoOutcome({ ok: false, error: new Error('offline') }, 'zh-CN');
  assert.equal(undoFail.cleared, true);
  assert.match(undoFail.errorMessage, /未能恢复.*未连接/);
});

// 8. Audited pages: runtime behavior + wiring checks
test('Audited pages report user-tapped action failures and keep dialogs truthful', async () => {
  // HomeSessionsTab.confirmArchiveProject keeps modal open on failure and closes on success.
  const ArchiveHarness = buildClassFromMethods('pages/HomeSessionsTab.ets', ['confirmArchiveProject']);
  const ah = new ArchiveHarness();
  const archiveToasts = [];
  Object.assign(ah, {
    archiveProjectTarget: { hostId: 'h1', projectPath: '/p', projectName: 'Proj' },
    archivingProject: false,
    lang: () => 'en',
    store: {
      requestHost: async () => { throw Object.assign(new Error(''), { code: 'permission_denied' }); },
      refreshHostProjects: async () => {},
      showToast: (msg) => { archiveToasts.push(msg); },
    },
  });
  await ah.confirmArchiveProject();
  assert.notEqual(ah.archiveProjectTarget, null, 'Archive dialog must stay open when archiving fails');
  assert.equal(archiveToasts.length, 1);
  assert.match(archiveToasts[0], /not archived.*did not allow/i);

  // OverviewPanoramaView.stopJob does not falsely toast "Stopped" when session cancel fails.
  const PanoramaHarness = buildClassFromMethods('components/OverviewPanoramaView.ets', ['stopJob', 'triggerRoutineNow'], {
    overviewStrings: () => ({ toastStopped: 'Stopped {name}', toastRoutineStarted: 'Started {name}' }),
  });
  const ph = new PanoramaHarness();
  const pToasts = [];
  Object.assign(ph, {
    stoppingJobId: '',
    runningRoutineId: '',
    lang: 'en',
    store: {
      sessionActionResult: async () => ({ ok: false, error: new Error('offline') }),
      runRoutineNow: async () => { throw Object.assign(new Error(''), { code: 'permission_denied' }); },
      showToast: (msg) => { pToasts.push(msg); },
    },
  });
  await ph.stopJob({ id: 'j1', kind: 'session', hostId: 'h1', sessionId: 'h1/s1', title: 'Build' });
  assert.equal(pToasts.length, 1);
  assert.ok(!pToasts[0].startsWith('Stopped '), 'Must not claim work stopped when cancel failed');
  assert.match(pToasts[0], /Could not stop.*not connected/i);

  await ph.triggerRoutineNow({ id: 'r1', hostId: 'h1', name: 'Nightly' });
  assert.equal(pToasts.length, 2);
  assert.match(pToasts[1], /Routine did not start.*did not allow/i);

  // SideChatSheet.sendQuestion restores draft and reports error on failure.
  const SideHarness = buildClassFromMethods('components/SideChatSheet.ets', ['runSideAction', 'sendQuestion'], {
    showAppToast: (msg) => { sideToasts.push(msg); },
  });
  const sh = new SideHarness();
  const sideToasts = [];
  Object.assign(sh, {
    sessionId: 'h1/s1',
    pending: new PendingActionTracker(() => {}),
    draft: 'Why did this fail?',
    cleared: false,
    pickedAgentId: '',
    strings: { language: 'en' },
    isAnswering: () => false,
    isOtherRoute: () => false,
    chat: () => undefined,
    entries: () => [],
    scroller: { scrollEdge: () => {} },
    store: {
      sideAskResult: async () => ({ ok: false, error: new Error('offline') }),
      showToast: (msg) => { sideToasts.push(msg); },
    },
  });
  await sh.sendQuestion();
  assert.equal(sh.draft, 'Why did this fail?', 'Draft must be restored when sending side question fails');
  assert.equal(sideToasts.length, 1);
  assert.match(sideToasts[0], /Could not send side chat question.*not connected/i);

  const checks = [
    ['components/OverviewPanoramaView.ets', /formatAppActionFailure\('overview_stop_job'/],
    ['components/OverviewPanoramaView.ets', /formatAppActionFailure\('overview_run_routine'/],
    ['components/OverviewResolvedView.ets', /formatAppActionFailure\('overview_reopen_inbox'/],
    ['components/HostDiagnosticsSection.ets', /formatAppActionFailure\(/],
    ['pages/HostAgentsPage.ets', /formatAppActionFailure\('host_check_agent_updates'/],
    ['pages/HostHarnessesPage.ets', /formatAppActionFailure\('host_reload_env'/],
    ['pages/HostMemoryPage.ets', /formatAppActionFailure\(/],
    ['pages/HostPluginsSettingsPage.ets', /formatAppActionFailure\('host_check_plugin_updates'/],
    ['pages/HostSharingSettingsPage.ets', /formatAppActionFailure\('host_copy_shared_link'/],
    ['pages/HostNotificationsSettingsPage.ets', /formatAppActionFailure\('host_notifications'/],
    ['pages/HomeSessionsTab.ets', /formatAppActionFailure\('project_archive'/],
    ['pages/ArtifactViewerPage.ets', /if \(this\.ownToasts\)[\s\S]*ToastOverlay\(/],
    ['pages/Index.ets', /ArtifactViewerPage\(\{[\s\S]*ownToasts:\s*false/],
    ['components/SessionPanelSheets.ets', /EmbeddedArtifactViewer\(\{[\s\S]*ownToasts:\s*!this\.embedded/],
  ];
  for (const [file, pattern] of checks) {
    assert.match(read(file), pattern, `${file} should report failures via ActionFeedback`);
  }
});

test('RemoteAccessPage reports relay probe failures on the chosen computer in both languages', async () => {
  const file = 'pages/RemoteAccessPage.ets';
  assert.match(extractMethod(read(file), 'handleProbeOfficial'), /formatAppActionFailure\('host_measure_relays'/);
  const Page = buildClassFromMethods(file, ['handleProbeOfficial']);
  for (const [language, expected] of [
    ['en', /Could not measure relays.*did not allow/i],
    ['zh-CN', /未能测速中继节点.*拒绝/],
  ]) {
    const page = new Page();
    const measured = [];
    Object.assign(page, {
      hostId: 'mac-2', probing: false, errorNotice: '',
      strings: { language, raActionFailed: 'generic' },
      store: {
        async measureHostRemoteRelays(hostId) {
          measured.push(hostId);
          if (measured.length === 1) throw Object.assign(new Error(''), { code: 'permission_denied' });
          return [];
        },
      },
    });
    await page.handleProbeOfficial();
    assert.equal(page.probing, false);
    assert.match(page.errorNotice, expected);
    assertNoRawToken(page.errorNotice, ['permission_denied']);
    await page.handleProbeOfficial();
    assert.equal(page.errorNotice, '');
    assert.equal(page.probing, false);
    assert.deepEqual(measured, ['mac-2', 'mac-2']);
  }
});

test('overview can cancel a background session only on the original unlocked computer', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  const sent = [];
  let current;
  client.call = async (request, _upload, check) => {
    sent.push([request.method, request.params.sessionId]);
    current = check;
    return {};
  };
  assert.equal((await store.sessionActionResult('h1/background', 'cancel')).ok, true);
  assert.equal(current(), true);
  store.desktopLocked = true;
  assert.equal(current(), false);
  assert.equal((await store.sessionActionResult('h1/background', 'cancel')).ok, false);
  store.desktopLocked = false;
  store.clients.delete('h1');
  assert.equal(current(), false);
  assert.equal((await store.sessionActionResult('h1/background', 'cancel')).ok, false);
  assert.deepEqual(sent, [['sessions.cancel', 'background']]);
});

test('Bot side questions with history still offer an agent and reveal each new question once', () => {
  const Sheet = buildClassFromMethods('components/SideChatSheet.ets',
    ['needsAgentPick', 'isOtherRoute', 'entries', 'chat', 'revealLatestQuestion']);
  const offsets = [];
  const sideChat = { route: 'none', entries: [{ id: 'previous' }] };
  const sheet = Object.assign(new Sheet(), {
    sessionId: 'h/s', store: { activeThread: { sessionId: 'h/s', sideChat } },
    botSideChat: true, pendingQuestion: true, scroller: { scrollTo: pos => offsets.push(pos.yOffset) },
  });
  assert.equal(sheet.needsAgentPick(), true);
  sheet.choseAgent = true;
  assert.equal(sheet.needsAgentPick(), false);
  sheet.revealLatestQuestion(800);
  sideChat.entries.push({ id: 'next', status: 'answering' });
  sheet.revealLatestQuestion(900);
  sideChat.entries[1].status = 'answered';
  sheet.revealLatestQuestion(920);
  assert.deepEqual(offsets, [800, 900]);
  sheet.botSideChat = false;
  sheet.pendingQuestion = false;
  sheet.choseAgent = false;
  assert.equal(sheet.needsAgentPick(), false);
});
