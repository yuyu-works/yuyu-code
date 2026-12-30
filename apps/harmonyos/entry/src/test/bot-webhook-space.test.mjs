import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { botActionFailedLead } from '../main/ets/state/BotActionFeedback.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';

const palette = {
  app: '#ffffff', desk: '#fafafa', card: '#ffffff', raised: '#ffffff', subtle: '#f5f5f5',
  codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777', faint: '#999999',
  line: '#cccccc', lineSubtle: '#dddddd', lineStrong: '#aaaaaa',
  primaryBg: '#111111', primaryInk: '#ffffff', onFill: '#ffffff', inkFill: '#111111',
  control: '#2563eb', controlTint: '#eff6ff',
  warning: '#b45309', warningTint: '#fef3c7',
  danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee',
};

const botV2StringsModule = load('theme/BotV2Strings.ets', kit);
const requestStringsModule = load('theme/RequestStrings.ets', kit);

function loadWebhookComponents() {
  return load('pages/BotWebhookDetailPage.ets', {
    ...kit,
    ...botV2StringsModule,
    ...requestStringsModule,
    botActionFailedLead,
    friendlyErrorWords,
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottom_inset',
    scaledFont: (n) => n,
    copyPlainText: () => {},
    webhookCauseText: (_c, r) => r || 'rejected',
  });
}

test('#2433: BotNewWebhookSheet requires non-empty instruction, shows required marker, and sends no request when empty', async () => {
  const { BotNewWebhookSheet } = loadWebhookComponents();
  const created = [];
  const store = {
    textSizeIndex: 2,
    reduceMotion: true,
    isHostConnected: () => true,
    createBotWebhook: async (hostId, botId, input) => {
      created.push({ hostId, botId, input });
      return { webhook: { id: 'wh-1' }, secret: 'sec' };
    },
  };

  for (const lang of ['zh-CN', 'en']) {
    const sheet = open(BotNewWebhookSheet, { store, hostId: 'h1', botId: 'b1', palette, lang });
    sheet.name = 'Sentry alerts';
    sheet.instruction = '   ';

    const rendered = textOn(sheet);
    const createBtn = all(sheet, 'Button').at(-1);
    assert.equal(createBtn.enabled[0], false, `${lang}: Create button must be disabled when instruction is empty`);
    assert.match(rendered, lang === 'zh-CN' ? /任务指令.*必填/s : /Instruction.*Required/s);

    await sheet.submit();
    assert.equal(created.length, 0, `${lang}: empty instruction must not send createBotWebhook`);

    sheet.instruction = 'Triage incoming error';
    const enabledBtn = all(sheet, 'Button').at(-1);
    assert.equal(enabledBtn.enabled[0], true, `${lang}: Create button enables once instruction is filled`);
  }

  const sheet = open(BotNewWebhookSheet, { store, hostId: 'h1', botId: 'b1', palette, lang: 'en' });
  sheet.name = 'CI Alerts';
  sheet.instruction = '  Inspect failed job  ';
  await sheet.submit();
  assert.equal(created.length, 1);
  assert.equal(created[0].input.instruction, 'Inspect failed job');
});

test('#2433: BotWebhookDetailPage requires non-empty instruction, marks field required, and blocks save when cleared', async () => {
  const { BotWebhookDetailPage } = loadWebhookComponents();
  const updated = [];
  const hook = {
    id: 'wh-1',
    name: 'CI Hook',
    instruction: 'Summarize failing tests',
    maxLevel: 'read',
    authMode: 'signature',
    authHeader: '',
    callbackUrl: '',
    enabled: true,
    url: 'https://example.com/hook',
    secretAt: 1000,
    deliveries: [],
  };
  const store = {
    textSizeIndex: 2,
    reduceMotion: true,
    botTargetsByHost: { h1: [] },
    isHostConnected: () => true,
    isBotActionBusy: () => false,
    hostById: () => ({ id: 'h1', name: 'Mac' }),
    botById: () => ({ id: 'b1', hostId: 'h1', name: 'Helper', webhooks: [hook] }),
    webhookDeliveriesFor: () => [],
    refreshBotTargets: async () => {},
    showToast: () => {},
    runBotAction: async (_key, _lead, _lang, fn, onOk) => {
      await fn();
      onOk?.();
    },
    updateBotWebhook: async (hostId, botId, webhookId, input) => {
      updated.push({ hostId, botId, webhookId, input });
    },
  };

  for (const lang of ['zh-CN', 'en']) {
    const page = open(BotWebhookDetailPage, {
      store,
      hostId: 'h1',
      botId: 'b1',
      webhookId: 'wh-1',
      palette,
      strings: { language: lang },
    });
    assert.equal(page.instructionDraft, 'Summarize failing tests');

    // Clear instruction -> Save button disabled, required shown on field, saveConfig sends nothing.
    page.instructionDraft = '  ';
    const rendered = textOn(page);
    assert.match(rendered, lang === 'zh-CN' ? /任务指令.*必填/s : /Instruction.*Required/s);
    const saveLabel = lang === 'zh-CN' ? '保存' : 'Save';
    assert.equal(
      controls(page).some((c) => c.label === saveLabel),
      false,
      `${lang}: Save button must be disabled when instructionDraft is empty`,
    );

    await page.saveConfig();
    assert.equal(updated.length, 0, `${lang}: cleared instruction must not call updateBotWebhook`);

    // Restore instruction -> Save button re-enabled.
    page.instructionDraft = 'Check CI failure logs';
    assert.equal(
      controls(page).some((c) => c.label === saveLabel),
      true,
      `${lang}: Save button enables when instructionDraft is non-empty`,
    );
  }

  const page = open(BotWebhookDetailPage, {
    store,
    hostId: 'h1',
    botId: 'b1',
    webhookId: 'wh-1',
    palette,
    strings: { language: 'en' },
  });
  page.instructionDraft = '  Check CI failure logs  ';
  await page.saveConfig();
  assert.equal(updated.length, 1);
  assert.equal(updated[0].input.instruction, 'Check CI failure logs');
});

test('#2433: BotSpaceView uploads a 12 MiB file intact via full reads and rejects 0-byte and >20 MiB files without truncating', async () => {
  let activeRead = async () => 0;
  const { readBytes } = load('state/AttachmentPicker.ets', {
    fileIo: {
      read: async (fd, buf, opts) => activeRead(fd, buf, opts),
    },
  });

  let pickedUris = [];
  let fileSize = 0;
  let sourceBytes = new Uint8Array(0);
  let readCursor = 0;
  let closeCount = 0;
  const openFds = [];

  const fileIo = {
    OpenMode: { READ_ONLY: 0 },
    open: async (uri) => {
      const fd = openFds.length + 10;
      openFds.push({ fd, uri });
      readCursor = 0;
      return { fd };
    },
    openSync: (uri) => {
      const fd = openFds.length + 10;
      openFds.push({ fd, uri });
      readCursor = 0;
      return { fd };
    },
    stat: async () => ({ size: fileSize }),
    statSync: () => ({ size: fileSize }),
    read: async (fd, buf, opts) => activeRead(fd, buf, opts),
    readSync: (_fd, buf) => {
      const take = Math.min(buf.byteLength, sourceBytes.length - readCursor);
      new Uint8Array(buf, 0, take).set(sourceBytes.subarray(readCursor, readCursor + take));
      readCursor += take;
      return take;
    },
    close: async () => { closeCount++; },
    closeSync: () => { closeCount++; },
  };

  const { BotSpaceView } = load('components/BotSpaceView.ets', {
    ...kit,
    ...botV2StringsModule,
    hostFilesCopy,
    friendlyErrorWords,
    fileIo,
    pickAttachments: async () => pickedUris,
    attachmentName: (uri) => uri.split('/').pop(),
    readBytes,
    formatBotCount: (_n, _o, m) => m,
    isBotFileNewToday: () => false,
    copyPlainText: () => {},
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottom_inset',
    scaledFont: (n) => n,
  });

  const uploaded = [];
  const toasts = [];
  const makeView = (lang = 'zh-CN') => {
    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: () => ({ id: 'h1', name: 'Mac' }),
      botSpaceList: async () => kit.emptyBotSpaceList('~/bots/b1'),
      botSpaceAdd: async (hostId, botId, name, bytes) => {
        uploaded.push({
          hostId,
          botId,
          name,
          length: bytes.length,
          head: bytes[0],
          mid: bytes[9 * 1024 * 1024],
          tail: bytes[bytes.length - 1],
        });
        return { name, path: `inbox/${name}`, kind: 'file', size: bytes.length };
      },
      showToast: (title, _sub, _act, icon) => { toasts.push({ title, icon }); },
    };
    const view = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Helper' },
      palette,
      lang,
    });
    view.getUIContext = () => ({ getHostContext: () => ({}) });
    return view;
  };

  // 1. 0-byte empty file: rejected with clear toast, closes fd, sends 0 requests.
  {
    pickedUris = ['file:///tmp/empty.txt'];
    fileSize = 0;
    sourceBytes = new Uint8Array(0);
    closeCount = 0;
    const view = makeView('zh-CN');
    await view.uploadFile();
    assert.equal(uploaded.length, 0, '0-byte file must not be sent');
    assert.equal(closeCount, 1, 'fd must be closed on empty file');
    assert.equal(toasts.at(-1)?.icon, 'alert');
    assert.match(toasts.at(-1)?.title ?? '', /空文件/);
  }

  // 2. 12 MiB file (> old 8 MiB truncation cap, <= 20 MiB remote limit) with short 32 KiB reads:
  //    uploads all 12 MiB intact without truncation!
  {
    const twelveMiB = 12 * 1024 * 1024;
    pickedUris = ['file:///tmp/big-report.bin'];
    fileSize = twelveMiB;
    sourceBytes = new Uint8Array(twelveMiB);
    sourceBytes[0] = 0x11;
    sourceBytes[9 * 1024 * 1024] = 0x55;
    sourceBytes[twelveMiB - 1] = 0x99;
    closeCount = 0;
    activeRead = async (_fd, buf, opts) => {
      const requested = opts?.length ?? buf.byteLength;
      const take = Math.min(requested, 32 * 1024, sourceBytes.length - readCursor);
      if (take > 0) {
        new Uint8Array(buf, 0, take).set(sourceBytes.subarray(readCursor, readCursor + take));
        readCursor += take;
      }
      return take;
    };
    const view = makeView('en');
    await view.uploadFile();
    assert.equal(uploaded.length, 1, '12 MiB file must upload completely');
    assert.equal(uploaded[0].length, twelveMiB, '12 MiB file must not be truncated at 8 MiB');
    assert.equal(uploaded[0].head, 0x11);
    assert.equal(uploaded[0].mid, 0x55);
    assert.equal(uploaded[0].tail, 0x99);
    assert.equal(closeCount, 1, 'fd must be closed after upload');
    assert.equal(toasts.at(-1)?.icon, 'upload');
  }

  // 3. > 20 MiB file (20 MiB + 1 byte): rejected before reading, closes fd, no upload and no uploaded toast.
  {
    pickedUris = ['file:///tmp/too-big.zip'];
    fileSize = kit.MAX_UPLOAD_BYTES + 1;
    sourceBytes = new Uint8Array(0);
    closeCount = 0;
    let readCalled = false;
    activeRead = async () => { readCalled = true; return 0; };
    const view = makeView('zh-CN');
    await view.uploadFile();
    assert.equal(readCalled, false, 'oversized file must be rejected before reading');
    assert.equal(uploaded.length, 1, 'oversized file must not send botSpaceAdd');
    assert.equal(closeCount, 1, 'fd must be closed when oversized');
    assert.equal(toasts.at(-1)?.icon, 'alert');
    assert.match(toasts.at(-1)?.title ?? '', /20 MiB/);
  }
});

test('#2433: BotSpaceView guards uploadFile against Bot switch, unmount, double-tap, and stale async results', async () => {
  let activeRead = async () => 0;
  const { readBytes } = load('state/AttachmentPicker.ets', {
    fileIo: {
      read: async (fd, buf, opts) => activeRead(fd, buf, opts),
    },
  });

  let pickHandler = async () => [];
  let pickCount = 0;
  let fileSize = 0;
  let closeCount = 0;
  let nextFd = 100;

  const fileIo = {
    OpenMode: { READ_ONLY: 0 },
    open: async () => ({ fd: ++nextFd }),
    stat: async () => ({ size: fileSize }),
    read: async (fd, buf, opts) => activeRead(fd, buf, opts),
    close: async () => { closeCount++; },
  };

  const { BotSpaceView } = load('components/BotSpaceView.ets', {
    ...kit,
    ...botV2StringsModule,
    hostFilesCopy,
    friendlyErrorWords,
    fileIo,
    pickAttachments: async () => {
      pickCount++;
      return pickHandler();
    },
    attachmentName: (uri) => uri.split('/').pop(),
    readBytes,
    formatBotCount: (_n, _o, m) => m,
    isBotFileNewToday: () => false,
    copyPlainText: () => {},
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottom_inset',
    scaledFont: (n) => n,
  });

  const makeDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  // 1. Switch Bot mid-read: blocks double-tap during picker, unlocks Upload on Bot B immediately,
  //    never sends Bot A's file to Bot B, and lets Bot B upload cleanly.
  {
    const uploaded = [];
    const toasts = [];
    const listCalls = [];
    const pickDeferred = makeDeferred();
    const readStarted = makeDeferred();
    const readDeferred = makeDeferred();
    pickCount = 0;
    closeCount = 0;
    fileSize = 1024;
    pickHandler = () => pickDeferred.promise;

    const firstFd = nextFd + 1;
    const fdReadDone = new Set();
    activeRead = async (fd, buf) => {
      if (fdReadDone.has(fd)) return 0;
      fdReadDone.add(fd);
      if (fd === firstFd) {
        readStarted.resolve();
        await readDeferred.promise;
        new Uint8Array(buf, 0, fileSize).fill(0xAA);
        return fileSize;
      }
      new Uint8Array(buf, 0, fileSize).fill(0xBB);
      return fileSize;
    };

    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: (id) => ({ id, name: 'Mac' }),
      botSpaceList: async (hostId, botId) => {
        listCalls.push({ hostId, botId });
        return kit.emptyBotSpaceList(`~/bots/${botId}`);
      },
      botSpaceAdd: async (hostId, botId, name, bytes) => {
        uploaded.push({ hostId, botId, name, length: bytes.length, head: bytes[0] });
        return { name, path: `inbox/${name}`, kind: 'file', size: bytes.length };
      },
      botWorkspaceRead: async () => ({ path: 'a.md', content: '', size: 0, binary: false, truncated: false }),
      botWorkspaceClean: async () => 0,
      showToast: (title, _sub, _act, icon) => { toasts.push({ title, icon }); },
    };

    const view = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
      palette,
      lang: 'zh-CN',
    });
    view.getUIContext = () => ({ getHostContext: () => ({}) });
    textOn(view);

    const firstUpload = view.uploadFile();
    assert.equal(view.uploading, true, 'uploading must turn true immediately before picker returns');
    await view.uploadFile();
    assert.equal(pickCount, 1, 'second tap while picker is open must not open picker twice');

    pickDeferred.resolve(['file:///tmp/from-bot-a.bin']);
    await readStarted.promise;

    // Switch to Bot B mid-read (triggering ArkUI @Watch('onTargetChanged') via draw/textOn).
    view.bot = { id: 'b2', hostId: 'h1', name: 'Bot B' };
    textOn(view);
    assert.equal(view.uploading, false, 'Bot B upload button must not remain disabled after switching from Bot A');

    // Finish Bot A's in-flight read -> must close fd and NOT send to Bot B (nor Bot A).
    readDeferred.resolve();
    await firstUpload;
    assert.equal(uploaded.length, 0, 'abandoned Bot A read must not upload after switching to Bot B');
    assert.equal(closeCount, 1, 'abandoned Bot A read must still close its fd');
    assert.equal(toasts.length, 0, 'abandoned Bot A read must not show a toast on Bot B');

    // Bot B can upload its own file cleanly.
    pickHandler = async () => ['file:///tmp/for-bot-b.bin'];
    await view.uploadFile();
    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0].hostId, 'h1');
    assert.equal(uploaded[0].botId, 'b2');
    assert.equal(uploaded[0].name, 'for-bot-b.bin');
    assert.equal(uploaded[0].head, 0xBB);
    assert.equal(view.uploading, false);
  }

  // 2. Unmount (aboutToDisappear) mid-read: does not upload, does not toast (on success or error), does not reload.
  {
    const uploaded = [];
    const toasts = [];
    const listCalls = [];
    const readStarted = makeDeferred();
    const readDeferred = makeDeferred();
    pickCount = 0;
    closeCount = 0;
    fileSize = 512;
    pickHandler = async () => ['file:///tmp/closed-page.bin'];

    const fdReadDone = new Set();
    activeRead = async (fd, buf) => {
      if (fdReadDone.has(fd)) return 0;
      fdReadDone.add(fd);
      readStarted.resolve();
      await readDeferred.promise;
      new Uint8Array(buf, 0, fileSize).fill(0xCC);
      return fileSize;
    };

    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: (id) => ({ id, name: 'Mac' }),
      botSpaceList: async (hostId, botId) => {
        listCalls.push({ hostId, botId });
        return kit.emptyBotSpaceList(`~/bots/${botId}`);
      },
      botSpaceAdd: async (hostId, botId, name, bytes) => {
        uploaded.push({ hostId, botId, name, length: bytes.length });
        return { name, path: `inbox/${name}`, kind: 'file', size: bytes.length };
      },
      showToast: (title, _sub, _act, icon) => { toasts.push({ title, icon }); },
    };

    const view = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
      palette,
      lang: 'zh-CN',
    });
    view.getUIContext = () => ({ getHostContext: () => ({}) });
    textOn(view);
    const initialLists = listCalls.length;

    const pending = view.uploadFile();
    await readStarted.promise;

    view.aboutToDisappear();
    readDeferred.resolve();
    await pending;

    assert.equal(uploaded.length, 0, 'unmounted view must not upload');
    assert.equal(toasts.length, 0, 'unmounted view must not show any toast');
    assert.equal(closeCount, 1, 'unmounted view must still close fd');
    assert.equal(listCalls.length, initialLists, 'unmounted view must not reload space');

    // Error after unmount must also stay silent.
    const errStarted = makeDeferred();
    const errDeferred = makeDeferred();
    activeRead = async () => {
      errStarted.resolve();
      return errDeferred.promise;
    };
    const view2 = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
      palette,
      lang: 'zh-CN',
    });
    view2.getUIContext = () => ({ getHostContext: () => ({}) });
    textOn(view2);
    const failing = view2.uploadFile();
    await errStarted.promise;
    view2.aboutToDisappear();
    errDeferred.reject(new Error('disk offline'));
    await failing;
    assert.equal(toasts.length, 0, 'unmounted view must not toast on read error');
  }

  // 3. Switch Bot after botSpaceAdd already started: sends to original Bot A, does not reload Bot B,
  //    and stale reloadSpace / openPreview / cleanTemp results from Bot A must not overwrite Bot B.
  {
    const listA = makeDeferred();
    const listB = makeDeferred();
    const previewA = makeDeferred();
    const cleanA = makeDeferred();
    const addStarted = makeDeferred();
    const addA = makeDeferred();
    const uploaded = [];
    const listTargets = [];
    const toasts = [];
    const spaceA = {
      botId: 'b1',
      displayPath: '~/bots/b1',
      notes: [{ name: 'secret-a.md', path: 'notes/secret-a.md', kind: 'file', size: 10, updatedAt: 0 }],
      inbox: [],
      temp: [],
      totalBytes: 10,
    };
    const spaceB = {
      botId: 'b2',
      displayPath: '~/bots/b2',
      notes: [{ name: 'public-b.md', path: 'notes/public-b.md', kind: 'file', size: 20, updatedAt: 0 }],
      inbox: [],
      temp: [],
      totalBytes: 20,
    };

    fileSize = 64;
    pickHandler = async () => ['file:///tmp/in-flight-a.txt'];
    const fdReadDone = new Set();
    activeRead = async (fd, buf) => {
      if (fdReadDone.has(fd)) return 0;
      fdReadDone.add(fd);
      new Uint8Array(buf, 0, fileSize).fill(0x5A);
      return fileSize;
    };

    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: (id) => ({ id, name: 'Mac' }),
      botSpaceList: async (hostId, botId) => {
        listTargets.push({ hostId, botId });
        return botId === 'b1' ? listA.promise : listB.promise;
      },
      botSpaceAdd: async (hostId, botId, name, bytes) => {
        uploaded.push({ hostId, botId, name, length: bytes.length });
        addStarted.resolve();
        await addA.promise;
        return { name, path: `inbox/${name}`, kind: 'file', size: bytes.length };
      },
      botWorkspaceRead: async () => previewA.promise,
      botWorkspaceClean: async () => cleanA.promise,
      showToast: (title, _sub, _act, icon) => { toasts.push({ title, icon }); },
    };

    const view = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
      palette,
      lang: 'en',
    });
    view.getUIContext = () => ({ getHostContext: () => ({}) });
    textOn(view);

    const previewJob = view.openPreview({ name: 'secret-a.md', path: 'notes/secret-a.md', kind: 'file', size: 10, updatedAt: 0 });
    const cleanJob = view.cleanTemp();
    const uploadJob = view.uploadFile();
    await addStarted.promise;
    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0].botId, 'b1');
    assert.equal(view.cleaning, true);
    assert.equal(view.uploading, true);

    // Switch to Bot B while Bot A's list, preview, clean, and botSpaceAdd are in flight.
    view.bot = { id: 'b2', hostId: 'h1', name: 'Bot B' };
    textOn(view);
    assert.equal(view.uploading, false, 'Bot B must not stay stuck in uploading state');
    assert.equal(view.cleaning, false, 'Bot B must not stay stuck in cleaning state');
    assert.equal(view.previewEntry, null, 'Bot A preview must close when switching to Bot B');

    listB.resolve(spaceB);
    await new Promise((r) => setImmediate(r));
    assert.equal(view.space.botId, 'b2');

    // Now Bot A's late responses arrive.
    const listsBeforeLate = listTargets.length;
    listA.resolve(spaceA);
    previewA.resolve({ path: 'notes/secret-a.md', content: 'TOP SECRET', size: 10, binary: false, truncated: false });
    cleanA.resolve(2);
    addA.resolve();
    await Promise.all([previewJob, cleanJob, uploadJob]);
    await new Promise((r) => setImmediate(r));

    assert.equal(view.space.botId, 'b2', 'late Bot A space list must not overwrite Bot B');
    assert.equal(view.previewContent, null, 'late Bot A preview content must not leak into Bot B');
    assert.equal(listTargets.length, listsBeforeLate, 'late Bot A cleanTemp/upload must not reload Bot B');
  }
});

test('#2433: BotSpaceView cross-host switch loads once for both same and different bot.id and resets search/filter', async () => {
  const { BotSpaceView } = load('components/BotSpaceView.ets', {
    ...kit,
    ...botV2StringsModule,
    hostFilesCopy,
    friendlyErrorWords,
    fileIo: { OpenMode: { READ_ONLY: 0 } },
    pickAttachments: async () => [],
    attachmentName: (uri) => uri.split('/').pop(),
    readBytes: async () => new Uint8Array(0),
    formatBotCount: (_n, _o, m) => m,
    isBotFileNewToday: () => false,
    copyPlainText: () => {},
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottom_inset',
    scaledFont: (n) => n,
  });

  const runCrossHostSwitch = async ({ firstBot, nextBot, hostFirst }) => {
    const listCalls = [];
    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: (id) => ({ id, name: id }),
      botSpaceList: async (hostId, botId) => {
        listCalls.push({ hostId, botId });
        return kit.emptyBotSpaceList(`~/${hostId}/${botId}`);
      },
      showToast: () => {},
    };

    const view = open(BotSpaceView, {
      store,
      hostId: firstBot.hostId,
      bot: firstBot,
      palette,
      lang: 'en',
    });
    textOn(view);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(listCalls, [{ hostId: firstBot.hostId, botId: firstBot.id }]);

    view.searchQuery = 'roadmap';
    view.activeFilter = 'notes';

    // In-place refresh of the same Bot (same hostId, bot.hostId, bot.id) must not reset search/filter or reload.
    view.bot = { ...firstBot, name: `${firstBot.name} (refreshed)` };
    textOn(view);
    await new Promise((r) => setImmediate(r));
    assert.equal(view.searchQuery, 'roadmap', 'in-place refresh must keep searchQuery');
    assert.equal(view.activeFilter, 'notes', 'in-place refresh must keep activeFilter');
    assert.equal(listCalls.length, 1, 'in-place refresh must not trigger a reload');

    listCalls.length = 0;

    if (hostFirst) {
      view.hostId = nextBot.hostId;
      textOn(view);
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(listCalls, [], 'intermediate state (hostId updated first) must not load');

      view.bot = nextBot;
      textOn(view);
      await new Promise((r) => setImmediate(r));
    } else {
      view.bot = nextBot;
      textOn(view);
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(listCalls, [], 'intermediate state (bot updated first) must not load');

      view.hostId = nextBot.hostId;
      textOn(view);
      await new Promise((r) => setImmediate(r));
    }

    assert.deepEqual(
      listCalls,
      [{ hostId: nextBot.hostId, botId: nextBot.id }],
      `must load new host list exactly once (sameId=${firstBot.id === nextBot.id}, hostFirst=${hostFirst})`,
    );
    assert.equal(view.searchQuery, '', 'switching Bot must clear searchQuery');
    assert.equal(view.activeFilter, 'all', 'switching Bot must reset activeFilter to all');
  };

  // Same bot.id across hosts (e.g. migrated Bot or shared backup): both prop update orders.
  await runCrossHostSwitch({
    firstBot: { id: 'b1', hostId: 'h1', name: 'Moved Bot' },
    nextBot: { id: 'b1', hostId: 'h2', name: 'Moved Bot' },
    hostFirst: true,
  });
  await runCrossHostSwitch({
    firstBot: { id: 'b1', hostId: 'h1', name: 'Moved Bot' },
    nextBot: { id: 'b1', hostId: 'h2', name: 'Moved Bot' },
    hostFirst: false,
  });

  // Different bot.id across hosts: both prop update orders.
  await runCrossHostSwitch({
    firstBot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
    nextBot: { id: 'b2', hostId: 'h2', name: 'Bot B' },
    hostFirst: true,
  });
  await runCrossHostSwitch({
    firstBot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
    nextBot: { id: 'b2', hostId: 'h2', name: 'Bot B' },
    hostFirst: false,
  });

  // Same host switching to another Bot also resets searchQuery and activeFilter.
  {
    const listCalls = [];
    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      hostById: (id) => ({ id, name: id }),
      botSpaceList: async (hostId, botId) => {
        listCalls.push({ hostId, botId });
        return kit.emptyBotSpaceList(`~/${hostId}/${botId}`);
      },
      showToast: () => {},
    };
    const view = open(BotSpaceView, {
      store,
      hostId: 'h1',
      bot: { id: 'b1', hostId: 'h1', name: 'Bot A' },
      palette,
      lang: 'en',
    });
    textOn(view);
    await new Promise((r) => setImmediate(r));

    view.searchQuery = 'invoice';
    view.activeFilter = 'temp';

    view.bot = { id: 'b2', hostId: 'h1', name: 'Bot B' };
    textOn(view);
    await new Promise((r) => setImmediate(r));
    assert.equal(view.searchQuery, '');
    assert.equal(view.activeFilter, 'all');
    assert.deepEqual(listCalls, [
      { hostId: 'h1', botId: 'b1' },
      { hostId: 'h1', botId: 'b2' },
    ]);
  }
});
