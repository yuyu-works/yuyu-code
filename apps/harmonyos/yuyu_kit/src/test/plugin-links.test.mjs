import * as math from '../../../entry/src/main/ets/state/InlineMathCache.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as protocol from '../../../entry/src/main/ets/state/PluginPanelProtocol.ts';

import * as words from '../../../entry/src/main/ets/yuyu/YuyuPluginLinkText.ts';
import * as kit from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { all, controls, load, open, textNodes, textOn } from './ets-page.mjs';

const url = 'https://Docs.example.org:443/task/42/?q=secret#notes';
const pattern = 'https://docs.example.org/task/{id}';
const source = (pluginId, patterns = [pattern]) => ({
  pluginId, title: pluginId, links: [{ id: 'task', patterns }],
});

test('plugin links respect declaration order, HTTPS authorities and whole path segments', () => {
  const match = (href, rule = pattern) => protocol.matchPluginLink([source('first', [rule])], href);
  assert.equal(protocol.matchPluginLink([], url), undefined);
  assert.deepEqual(protocol.matchPluginLink([source('first'), source('second')], url),
    { pluginId: 'first', title: 'first', link: 'task', url });
  for (const href of [
    'http://docs.example.org/task/42', 'https://docs.example.org.evil.org/task/42',
    'https://docs.example.org@other.example.org/task/42', 'https://me:pw@docs.example.org/task/42',
    'https://me@docs.example.org/task/42', 'https://docs.example.org:444/task/42',
    'https://docs.example.org/task/42/details', 'https://docs.example.org/task//',
    'https://docs.example.org/task/../42', 'https://docs.example.org/task/?42',
  ]) assert.equal(match(href), undefined, href);
  assert.ok(match(url, 'https://*.example.org/task/*/'));
  assert.ok(match(url, 'https://docs.example.org/task/*/**'));
  assert.ok(match('https://a.b.example.org/task/1/2', 'https://*.example.org/task/**'));
  for (const host of ['example.org', 'aexample.org', '.example.org']) {
    assert.equal(match('https://' + host + '/task/1', 'https://*.example.org/task/**'), undefined);
  }
  const invalid = ['http://docs.example.org/**', 'https://*.org/**', 'https://docs.example.org:443/**',
    ...['**/*', '{x}/{x}', '{Bad}/*', 'task/**/**', 'task/*?q', 'task/{1}', 'task//**', '../**',
      'task/*#', 'task/{x-y}', 'task/4*', 'task/' + 'a'.repeat(200)].map(p => 'https://docs.example.org/' + p)];
  assert.deepEqual(protocol.parsePluginLinks([{ id: 'task', patterns: invalid }, null, {},
    { id: 'Bad', patterns: [pattern] }, { id: 'item', patterns: [12, ...invalid, pattern] }]),
    [{ id: 'item', patterns: [pattern] }]);
  assert.equal(protocol.matchPluginLink([{ ...source('first'), links: [
    { id: 'skip', patterns: [invalid[0]] }, { id: 'next', patterns: [pattern] }, ...source('first').links,
  ] }], url).link, 'next');
});

test('link cards keep plain text, omit empty fields and reject malformed results', () => {
  const parse = protocol.parsePluginLinkResult;
  const card = { title: '<b>Task</b>', subtitle: 'Notes', body: '[link](https://example.org)',
    badges: [{ text: 'Done', tone: 'success' }, { text: ' ' }],
    fields: [{ label: 'Owner', value: 'Jo' }, { label: 'Empty', value: ' ' }] };
  assert.deepEqual(parse({ ok: true, card }), { card: {
    ...card, badges: [card.badges[0]], fields: [{ label: 'Owner', value: 'Jo', mono: false }],
  } });
  for (const value of [null, {}, { ok: true }, { ok: 1, card }, { ok: true, card: { title: ' ' } },
    { ok: true, card: { title: 1 } }, { ok: false, card }]) {
    assert.deepEqual(parse(value), { error: 'invalid' });
  }
  for (const code of ['disabled', 'not_found', 'permission_denied', 'timeout']) {
    assert.deepEqual(parse({ ok: false, error: { code } }), { error: code });
  }
});

const drain = () => new Promise(resolve => setImmediate(resolve));

function linkedApp() {
  const { store } = openApp(new Map(), protocol);
  const calls = [];
  const answers = [];
  store.activeSessionId = 'h1/s';
  store.hosts.push({ id: 'h2', name: 'Two', connection: 'direct', signal: 'connected' });
  for (const host of ['h1', 'h2']) {
    const wire = new LiveSessions(host, host);
    store.clients.set(host, { wire, call(req) {
      calls.push([host, req.method, req.params]);
      return new Promise((resolve, reject) => answers.push(result => result instanceof Error ? reject(result) :
        resolve(wire.receive({ type: 'response', id: req.id, result }))));
    } });
  }
  return { store, calls, answers };
}

test('link-only refs follow the host, plugin changes and disconnects despite late replies', async () => {
  const { store, calls, answers } = linkedApp();
  const takeReply = (host, method = 'plugins.refs') => {
    const index = calls.findIndex(([id, name], i) => id === host && name === method && answers[i]);
    assert.notEqual(index, -1, 'missing request for ' + host + ' ' + method);
    const reply = answers[index];
    answers[index] = undefined;
    return reply;
  };
  const first = store.refreshPluginRefs('h1');
  const second = store.refreshPluginRefs('h2');
  takeReply('h1')({ plugins: [source('one'), { pluginId: 'legacy', mentions: [{ name: 'search' }] }] });
  takeReply('h2')([source('two')]);
  const refs = await first;
  assert.deepEqual(refs[0].links, source('one').links);
  assert.deepEqual(refs[0].mentions, []);
  assert.deepEqual(refs[1].links, []);
  assert.equal(refs[1].mentions[0].name, 'search');
  assert.equal((await second)[0].pluginId, 'two');
  assert.equal(store.pluginLinkFor('h1/s', 'h1', url)?.pluginId, 'one');

  const old = store.refreshPluginRefs('h1');
  const late = takeReply('h1');
  store.receiveUpdate('h1', { installedPlugins: [], pluginsChanged: true });
  assert.equal(store.pluginLinkFor('h1/s', 'h1', url), undefined);
  assert.equal(store.pluginRefsByHost.h1, undefined);
  takeReply('h1', 'commands.list')({ commands: [] });
  await drain();
  assert.equal(store.pluginRefsByHost.h1, undefined);
  takeReply('h1')([]);
  await drain();
  assert.deepEqual(store.pluginRefsByHost.h1, []);
  late([source('late')]);
  await old;
  assert.deepEqual(store.pluginRefsByHost.h1, []);

  const stale = store.refreshPluginRefs('h2');
  store.hosts[1].signal = 'offline';
  store.notifyHostConnectionChanged('h2');
  assert.equal(store.pluginRefsByHost.h2, undefined);
  takeReply('h2')([source('late')]);
  assert.deepEqual(await stale, []);
  assert.equal(store.pluginRefsByHost.h2, undefined);
});

function pluginPage(store) {
  const confirmations = [];
  const copies = [];
  const parts = {
    ...kit, ...protocol, ...words, HostCallError, ...math, scaledFont: size => size, $r: () => '',
    askLinkConfirmation: href => { confirmations.push(href); return false; },
    pasteboard: { createData: (_, text) => text, getSystemPasteboard: () => ({
      setData: async text => { copies.push(text); },
    }) },
    showAppToast() {}, inlineMathStore: { ensureStorageInitialized() {} },
    instanceStore: { isUrlAllowed: () => true }, themeProseFontFamily: () => '', themeCodeFontFamily: () => '',
  };
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', parts);
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store, sessionId: 'h1/s', strings: { language: 'en' }, pluginLinkGeneration: 0,
    getUIContext: () => ({ getFocusController: () => ({ clearFocus() {} }) }),
  });
  const { MarkdownText } = load('components/MarkdownText.ets', parts);
  const message = open(MarkdownText, { blocks: kit.parseMarkdown('[Task](' + url + ')'),
    palette: {}, language: 'en', threadRefs: { onPluginLink: href => page.openPluginLink(href) } });
  return { confirmations, copies, page, message, parts };
}

test('plugin links beyond the computer limit stay ordinary links', () => {
  const { store, calls } = linkedApp();
  store.pluginRefsByHost = { h1: [source('one')] };
  const { message, confirmations } = pluginPage(store);
  const limit = url.padEnd(2048, 'x');
  assert.equal(protocol.matchPluginLink([source('one')], limit)?.url, limit);
  message.handleLinkTap({ url: limit + 'x' });
  assert.equal(calls.length, 0);
  assert.deepEqual(confirmations, [limit + 'x']);
});

test('only a tap reads a card on its own computer and only Open asks to leave the app', async () => {
  const { store, calls, answers } = linkedApp();
  store.pluginRefsByHost = { h1: [source('one')], h2: [source('two')] };
  const { confirmations, copies, page, message, parts } = pluginPage(store);
  const tap = controls(message).find(c => c.label === 'Task');
  assert.equal(calls.length, 0);
  tap.press();
  assert.deepEqual(calls, [['h1', 'plugins.linkCard', { pluginId: 'one', link: 'task', url, locale: 'en' }]]);
  const { PluginLinkSheet } = load('components/PluginLinkSheet.ets', parts);
  const sheet = () => open(PluginLinkSheet, {
    target: page.pluginLink, result: page.pluginLinkResult, language: 'en', palette: {},
    onRetry: () => page.loadPluginLink(),
  });
  assert.match(textOn(sheet()), /Loading/);
  answers[0]({ ok: false, error: { code: 'permission_denied' } });
  await drain();
  assert.match(textOn(sheet()), /permission/);
  assert.deepEqual(confirmations, []);
  controls(sheet()).find(c => c.label === 'Copy link').press();
  assert.deepEqual(copies, [url]);
  assert.deepEqual(confirmations, []);
  controls(sheet()).find(c => c.label === 'Open in browser').press();
  assert.deepEqual(confirmations, [url]);
  controls(sheet()).find(c => c.label === 'Retry').press();
  answers[1]({ ok: true, card: { title: '<b>Plain</b>', body: 'Body', subtitle: 'Note',
    badges: [{ text: 'Done' }], fields: [{ label: 'Owner', value: 'Jo' }] } });
  await drain();
  assert.match(textOn(sheet()), /<b>Plain<\/b>.*Done.*Note.*Body.*Owner.*Jo/);
  const labels = textNodes(sheet());
  for (const label of ['one', '<b>Plain</b>', 'Note']) {
    assert.equal(labels.find(node => node.text === label)?.set.maxLines?.[0], 2, label);
  }
  controls(sheet()).find(c => c.label === 'Open in browser').press();
  assert.deepEqual(confirmations, [url, url]);
  message.handleLinkTap({ url: 'https://other.example.org' });
  message.threadRefs = undefined;
  message.handleLinkTap({ url });
  assert.deepEqual(confirmations.slice(2), ['https://other.example.org', url]);
  assert.equal(calls.length, 2);
});

test('closed, replaced and disconnected cards discard late replies and never navigate', async () => {
  const { store, calls, answers } = linkedApp();
  store.pluginRefsByHost = { h1: [source('one')], h2: [source('two')] };
  const { confirmations, page } = pluginPage(store);
  const card = title => ({ ok: true, card: { title } });
  assert.equal(page.openPluginLink(url), true);
  page.openPluginLink(url.replace('42', '43'));
  answers[1](card('New'));
  answers[0](card('Old'));
  await drain();
  assert.equal(page.pluginLinkResult.card.title, 'New');
  page.openPluginLink(url);
  page.sheetOpen = false;
  answers[2](card('Closed'));
  await drain();
  assert.equal(page.pluginLinkResult.card, undefined);
  page.openPluginLink(url);
  store.activeSessionId = page.sessionId = 'h2/s';
  answers[3](card('Wrong host'));
  await drain();
  assert.equal(page.pluginLinkResult.card, undefined);
  page.openPluginLink(url);
  assert.equal(calls[4][0], 'h2');
  assert.equal(calls[4][2].pluginId, 'two');
  store.hosts[1].signal = 'offline';
  store.notifyHostConnectionChanged('h2');
  answers[4](card('Disconnected'));
  await drain();
  assert.equal(page.pluginLinkResult.error, 'unavailable');
  assert.equal(page.openPluginLink(url), false);
  assert.equal(calls.length, 5);
  assert.deepEqual(confirmations, []);
});

test('the original declaration is rechecked on retry and old hosts keep the ordinary link', async () => {
  const { store, calls, answers } = linkedApp();
  const { page, confirmations, message } = pluginPage(store);
  store.pluginRefsByHost = { h1: [source('one')] };
  page.openPluginLink(url);
  answers[0](new Error('Request timed out'));
  await drain();
  assert.equal(page.pluginLinkResult.error, 'timeout');
  store.pluginRefsByHost = { h1: [source('two')] };
  await page.loadPluginLink();
  assert.equal(calls.length, 1);
  assert.equal(page.pluginLinkResult.error, 'unavailable');
  page.openPluginLink(url);
  answers[1](new HostCallError('unknown_method', 'old'));
  await drain();
  assert.deepEqual(confirmations, []);
  message.handleLinkTap({ url });
  assert.deepEqual(confirmations, [url]);
  assert.equal(calls.length, 2);
});

test('restricted cards explain the refusal and missing methods disable previews until reconnect', async () => {
  const { store, answers } = linkedApp();
  store.pluginRefsByHost = { h1: [source('one')] };
  const { page, message, confirmations } = pluginPage(store);
  page.openPluginLink(url);
  answers[0](new HostCallError('restricted', 'restricted'));
  await drain();
  assert.match(words.pluginLinkError('zh-CN', page.pluginLinkResult.error), /权限/);
  page.openPluginLink(url);
  answers[1](new HostCallError('method_not_found', 'old'));
  await drain();
  assert.deepEqual(confirmations, []);
  message.handleLinkTap({ url });
  assert.deepEqual(confirmations, [url]);
  store.notifyHostConnectionChanged('h1');
  answers[2]([source('new')]);
  await drain();
  assert.equal(store.pluginLinkFor('h1/s', 'h1', url)?.pluginId, 'new');
});

test('link cards clip oversized text fields and cap badges and fields', () => {
  const raw = {
    ok: true,
    card: {
      title: 'T'.repeat(300),
      subtitle: 'S'.repeat(400),
      body: 'B'.repeat(600),
      badges: [
        { text: ' ' },
        ...Array.from({ length: 6 }, (_, i) => ({ text: `b${i}-` + 'x'.repeat(80), tone: 'success' })),
      ],
      fields: [
        { label: 'Empty', value: ' ' },
        ...Array.from({ length: 6 }, (_, i) => ({
          label: `L${i}-` + 'k'.repeat(120),
          value: `V${i}-` + 'v'.repeat(300),
          mono: i % 2 === 0,
        })),
      ],
    },
  };
  const parsed = protocol.parsePluginLinkResult(raw);
  assert.ok(parsed.card);
  assert.equal(parsed.card.title.length, 200);
  assert.equal(parsed.card.subtitle.length, 300);
  assert.equal(parsed.card.body.length, 400);
  assert.equal(parsed.card.badges.length, 4);
  for (const badge of parsed.card.badges) {
    assert.ok(badge.text.length <= 40, `badge too long: ${badge.text.length}`);
    assert.equal(badge.tone, 'success');
  }
  assert.equal(parsed.card.fields.length, 4);
  for (const field of parsed.card.fields) {
    assert.ok(field.label.length <= 80, `label too long: ${field.label.length}`);
    assert.ok(field.value.length <= 200, `value too long: ${field.value.length}`);
  }
});

test('long link confirmation clips displayed URL while keeping full URL for copy and open', () => {
  const storage = new Map();
  const copied = [];
  const opened = [];
  const parts = {
    COMPACT_SPLIT_MIN_VP: 600,
    BOTTOM_INSET_KEY: 'bottomInset',
    WINDOW_WIDTH_KEY: 'windowWidth',
    MONO_FONT_FAMILY: 'mono',
    visibleInlineText: kit.visibleInlineText,
    scaledFont: size => size,
    AppStorage: {
      setOrCreate: (k, v) => storage.set(k, v),
      get: k => storage.get(k),
    },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (_, text) => text,
      getSystemPasteboard: () => ({ setData: async text => { copied.push(text); } }),
    },
    openGuardedExternalLink: (_ctx, targetUrl) => { opened.push(targetUrl); },
    showAppToast() {},
    yuyuInstanceCopy: () => ({ publicLinkBlockedToast: 'Blocked', actionCopyLink: 'Copy link', actionCopied: 'Copied' }),
    systemTabletStrings: () => ({
      linkConfirmTitle: 'Open external link?',
      linkCopied: 'Copied',
      linkCopyUrl: 'Copy URL',
      linkLookalikeWarning: 'Opens {site}, not {lookalike}',
      linkCancelAction: 'Cancel',
      linkOpenAction: 'Open',
    }),
  };
  const { LinkConfirmationOverlay } = load('components/LinkConfirmationSheet.ets', parts);

  const longUrl = 'https://docs.example.org/task/42?q=' + 'x'.repeat(2500);
  const view = open(LinkConfirmationOverlay, { pendingUrl: longUrl, blockedPublic: false, palette: {}, language: 'en', getUIContext: () => ({ getHostContext: () => ({}) }) });
  const urlText = textNodes(view).find(node => node.set.copyOption !== undefined);
  assert.ok(urlText, 'expected URL Text node');
  assert.equal(urlText.set.maxLines, undefined);
  assert.equal(urlText.set.textOverflow, undefined);
  assert.equal(urlText.set.wordBreak?.[0], 'WordBreak.BREAK_ALL');
  const titleText = textNodes(view).find(node => node.text === 'docs.example.org');
  assert.equal(titleText?.set.maxLines?.[0], 1);
  assert.equal(titleText?.set.ellipsisMode?.[0], 'EllipsisMode.CENTER');
  const rendered = textOn(view);
  assert.ok(rendered.includes('docs.example.org'), rendered);
  assert.ok(rendered.includes('…'), rendered);
  assert.ok(rendered.length < 500, `rendered sheet too long: ${rendered.length}`);

  // Copy and Open still receive the complete original URL.
  const copyBtn = all(view, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
  assert.ok(copyBtn?.onClick?.[0]);
  copyBtn.onClick[0]();
  assert.deepEqual(copied, [longUrl]);
  controls(view).find(c => c.label === 'Open').press();
  assert.deepEqual(opened, [longUrl]);

  // Oversized userinfo prefix still keeps the real host visible and clips the lookalike warning.
  const spoofUrl = 'https://' + 'a'.repeat(2500) + '@evil.example/path?' + 'b'.repeat(2500);
  const spoofView = open(LinkConfirmationOverlay, { pendingUrl: spoofUrl, blockedPublic: false, palette: {}, language: 'en', getUIContext: () => ({ getHostContext: () => ({}) }) });
  const spoofRendered = textOn(spoofView);
  assert.ok(spoofRendered.includes('evil.example'), spoofRendered);
  assert.ok(spoofRendered.length < 600, `spoof sheet too long: ${spoofRendered.length}`);
  const warnNode = textNodes(spoofView).find(node => node.text.startsWith('Opens \u2066evil.example\u2069'));
  assert.ok(warnNode);
  assert.equal(warnNode.set.maxLines, undefined);
  assert.equal(warnNode.set.textOverflow, undefined);
  assert.ok(warnNode.text.length <= 120, warnNode.text);
  controls(spoofView).find(c => c.label === 'Open').press();
  assert.equal(opened[1], spoofUrl);
});

test('link confirmation keeps the real domain tail visible across title, URL, and warning for subdomains, userinfo, ports, and IPv6', () => {
  const storage = new Map();
  const copied = [];
  const opened = [];
  const parts = {
    COMPACT_SPLIT_MIN_VP: 600,
    BOTTOM_INSET_KEY: 'bottomInset',
    WINDOW_WIDTH_KEY: 'windowWidth',
    MONO_FONT_FAMILY: 'mono',
    visibleInlineText: kit.visibleInlineText,
    scaledFont: size => size,
    AppStorage: {
      setOrCreate: (k, v) => storage.set(k, v),
      get: k => storage.get(k),
    },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (_, text) => text,
      getSystemPasteboard: () => ({ setData: async text => { copied.push(text); } }),
    },
    openGuardedExternalLink: (_ctx, targetUrl) => { opened.push(targetUrl); },
    showAppToast() {},
    yuyuInstanceCopy: () => ({ publicLinkBlockedToast: 'Blocked', actionCopyLink: 'Copy link', actionCopied: 'Copied' }),
    systemTabletStrings: () => ({
      linkConfirmTitle: 'Open external link?',
      linkCopied: 'Copied',
      linkCopyUrl: 'Copy URL',
      linkLookalikeWarning: 'Opens {site}, not {lookalike}',
      linkCancelAction: 'Cancel',
      linkOpenAction: 'Open',
    }),
  };
  const sheet = load('components/LinkConfirmationSheet.ets', parts);
  const { LinkConfirmationOverlay, parseLinkConfirmation, displayLinkHost, displayLinkWarningSite } = sheet;
  const openSheet = (targetUrl) => open(LinkConfirmationOverlay, {
    pendingUrl: targetUrl,
    blockedPublic: false,
    palette: {},
    language: 'en',
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });

  // 1. Long deceptive subdomain + real domain tail (both <= 253 chars and > 253 chars).
  for (const padLen of [160, 260]) {
    const host = 'www.google.com.' + 'a'.repeat(padLen) + '.evil.com';
    const fullUrl = 'https://login.google.com@' + host + '/path?' + 'q'.repeat(2500);
    const parsed = parseLinkConfirmation(fullUrl);
    const view = openSheet(fullUrl);
    const nodes = textNodes(view);
    const titleNode = nodes[0];
    const urlNode = nodes.find(node => node.set.copyOption !== undefined);
    const warnNode = nodes.find(node => node.text.startsWith('Opens '));

    // Title uses center ellipsis and ends with the real domain tail.
    assert.equal(titleNode.set.maxLines?.[0], 1);
    assert.equal(titleNode.set.ellipsisMode?.[0], 'EllipsisMode.CENTER');
    assert.ok(titleNode.text.endsWith('.evil.com'), titleNode.text);

    // URL block has no maxLines cap; hosts <= 253 stay full, hosts > 253 keep 40 head + … + 200 tail.
    assert.equal(urlNode?.set.maxLines, undefined);
    assert.equal(urlNode?.set.textOverflow, undefined);
    const shownHost = displayLinkHost(parsed);
    if (host.length <= 253) {
      assert.equal(shownHost, host);
    } else {
      assert.equal(shownHost.length, 241);
      assert.equal(shownHost.slice(0, 40), host.slice(0, 40));
      assert.equal(shownHost[40], '…');
      assert.equal(shownHost.slice(41), host.slice(-200));
    }
    assert.ok(shownHost.endsWith('.evil.com'), shownHost);
    assert.ok(textOn(view).includes(shownHost));

    // Warning middle-clips {site} (20 head + … + 40 tail) and wraps without a line cap so the real domain tail and trailing clause stay visible.
    assert.ok(warnNode, 'expected lookalike warning');
    assert.equal(warnNode.set.maxLines, undefined);
    assert.equal(warnNode.set.textOverflow, undefined);
    const warnSite = displayLinkWarningSite(parsed);
    assert.equal(warnSite.length, 61);
    assert.ok(warnSite.includes('…') && warnSite.endsWith('.evil.com'), warnSite);
    assert.ok(warnNode.text.includes(warnSite), warnNode.text);
    assert.ok(warnNode.text.includes('not \u2066login.google.com\u2069'), warnNode.text);

    const copyBtn = all(view, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
    copyBtn.onClick[0]();
    assert.equal(copied.at(-1), fullUrl);
    controls(view).find(c => c.label === 'Open').press();
    assert.equal(opened.at(-1), fullUrl);
  }

  // 2. Link with userinfo.
  const userUrl = 'https://account.bank.example:secret@phish.target.example/login?next=' + 'x'.repeat(2200);
  const userView = openSheet(userUrl);
  const userNodes = textNodes(userView);
  assert.ok(userNodes[0].text.endsWith('phish.target.example'));
  assert.ok(textOn(userView).includes('phish.target.example'));
  const userWarn = userNodes.find(node => node.text.startsWith('Opens '));
  assert.ok(userWarn?.text.includes('phish.target.example') && userWarn?.text.includes('account.bank.example'));
  controls(userView).find(c => c.label === 'Open').press();
  assert.equal(opened.at(-1), userUrl);

  // 3. Link with explicit port.
  const portUrl = 'https://www.google.com.' + 'b'.repeat(120) + '.evil.com:8443/checkout?token=' + 'y'.repeat(2200);
  const portView = openSheet(portUrl);
  assert.ok(textNodes(portView)[0].text.endsWith('.evil.com'));
  assert.ok(textOn(portView).includes('.evil.com'));
  assert.ok(textOn(portView).includes(':8443'));
  controls(portView).find(c => c.label === 'Open').press();
  assert.equal(opened.at(-1), portUrl);

  // 4. Link with IPv6 literal and port.
  const ipv6Url = 'https://[2001:db8:85a3::8a2e:370:7334]:8443/status?q=' + 'z'.repeat(2200);
  const ipv6View = openSheet(ipv6Url);
  assert.equal(textNodes(ipv6View)[0].text, '[2001:db8:85a3::8a2e:370:7334]');
  assert.ok(textOn(ipv6View).includes('[2001:db8:85a3::8a2e:370:7334]'));
  assert.ok(textOn(ipv6View).includes(':8443'));
  const ipv6Copy = all(ipv6View, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
  ipv6Copy.onClick[0]();
  assert.equal(copied.at(-1), ipv6Url);
  controls(ipv6View).find(c => c.label === 'Open').press();
  assert.equal(opened.at(-1), ipv6Url);
});


test('link confirmation neutralizes bidi controls, isolates RTL domains, and keeps emoji pairs intact', () => {
  const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
  const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const storage = new Map();
  const copied = [];
  const opened = [];
  const parts = {
    COMPACT_SPLIT_MIN_VP: 600,
    BOTTOM_INSET_KEY: 'bottomInset',
    WINDOW_WIDTH_KEY: 'windowWidth',
    MONO_FONT_FAMILY: 'mono',
    visibleInlineText: kit.visibleInlineText,
    scaledFont: size => size,
    AppStorage: {
      setOrCreate: (k, v) => storage.set(k, v),
      get: k => storage.get(k),
    },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (_, text) => text,
      getSystemPasteboard: () => ({ setData: async text => { copied.push(text); } }),
    },
    openGuardedExternalLink: (_ctx, targetUrl) => { opened.push(targetUrl); },
    showAppToast() {},
    yuyuInstanceCopy: () => ({ publicLinkBlockedToast: 'Blocked', actionCopyLink: 'Copy link', actionCopied: 'Copied' }),
    systemTabletStrings: () => ({
      linkConfirmTitle: 'Open external link?',
      linkCopied: 'Copied',
      linkCopyUrl: 'Copy URL',
      linkLookalikeWarning: 'Opens {site}, not {lookalike}',
      linkCancelAction: 'Cancel',
      linkOpenAction: 'Open',
    }),
  };
  const sheet = load('components/LinkConfirmationSheet.ets', parts);
  const {
    LinkConfirmationOverlay,
    parseLinkConfirmation,
    displayLinkPrefix,
    displayLinkHost,
    displayLinkSite,
    displayLinkWarningSite,
    displayLinkLookalike,
    displayLinkSuffix,
  } = sheet;
  const openSheet = targetUrl => open(LinkConfirmationOverlay, {
    pendingUrl: targetUrl,
    blockedPublic: false,
    palette: {},
    language: 'en',
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });

  const stripExpectedIsolates = (warnText, parsed) => warnText
    .replace('\u2066' + displayLinkWarningSite(parsed) + '\u2069', displayLinkWarningSite(parsed))
    .replace('\u2066' + displayLinkLookalike(parsed) + '\u2069', displayLinkLookalike(parsed));

  // 1. Paired RLO/PDF in long userinfo must never leave an unclosed RLO leaking into evil.com.
  const rloUserUrl = 'https://\u202E' + 'a'.repeat(80) + '\u202C@evil.com/moc.elgoog';
  {
    const parsed = parseLinkConfirmation(rloUserUrl);
    const view = openSheet(rloUserUrl);
    const nodes = textNodes(view);
    const titleNode = nodes[0];
    const urlNode = nodes.find(node => node.set.copyOption !== undefined);
    const warnNode = nodes.find(node => node.text.startsWith('Opens '));
    const prefixShown = displayLinkPrefix(parsed);
    const hostShown = displayLinkHost(parsed);
    const suffixShown = displayLinkSuffix(parsed);
    const warnSiteShown = displayLinkWarningSite(parsed);
    const lookalikeShown = displayLinkLookalike(parsed);

    assert.equal(titleNode.set.direction?.[0], 'Direction.Ltr');
    assert.equal(urlNode?.set.direction?.[0], 'Direction.Ltr');
    assert.equal(titleNode.text, 'evil.com');
    assert.equal(hostShown, 'evil.com');
    assert.equal(suffixShown, '/moc.elgoog');
    assert.ok(prefixShown.includes('[U+202E]'), prefixShown);
    assert.ok(prefixShown.endsWith('…@'), prefixShown);
    for (const shown of [titleNode.text, prefixShown, hostShown, suffixShown, warnSiteShown, lookalikeShown]) {
      assert.doesNotMatch(shown, BIDI_CONTROLS, shown);
    }
    assert.ok(warnNode, 'expected lookalike warning');
    assert.ok(warnNode.text.includes('\u2066evil.com\u2069'), warnNode.text);
    assert.ok(warnNode.text.includes('\u2066' + lookalikeShown + '\u2069'), warnNode.text);
    assert.doesNotMatch(stripExpectedIsolates(warnNode.text, parsed), BIDI_CONTROLS, warnNode.text);
    const renderedNoIsolates = stripExpectedIsolates(textOn(view), parsed);
    assert.doesNotMatch(renderedNoIsolates, BIDI_CONTROLS, renderedNoIsolates);

    const copyBtn = all(view, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
    copyBtn.onClick[0]();
    assert.equal(copied.at(-1), rloUserUrl);
    controls(view).find(c => c.label === 'Open').press();
    assert.equal(opened.at(-1), rloUserUrl);
  }

  // 2. Oversized subdomain carrying percent-encoded RLO (%E2%80%AE) decoded into site.
  const encodedRloHostUrl = 'https://login.google.com@www.google.com.%E2%80%AE.' + 'a'.repeat(240) + '.evil.com/path';
  {
    const parsed = parseLinkConfirmation(encodedRloHostUrl);
    const view = openSheet(encodedRloHostUrl);
    const nodes = textNodes(view);
    const titleNode = nodes[0];
    const urlNode = nodes.find(node => node.set.copyOption !== undefined);
    const warnNode = nodes.find(node => node.text.startsWith('Opens '));
    const siteShown = displayLinkSite(parsed);
    const hostShown = displayLinkHost(parsed);
    const warnSiteShown = displayLinkWarningSite(parsed);

    assert.equal(titleNode.set.direction?.[0], 'Direction.Ltr');
    assert.equal(urlNode?.set.direction?.[0], 'Direction.Ltr');
    assert.ok(siteShown.includes('[U+202E]') && siteShown.endsWith('.evil.com'), siteShown);
    assert.ok(hostShown.endsWith('.evil.com'), hostShown);
    assert.ok(warnSiteShown.includes('[U+202E]') && warnSiteShown.endsWith('.evil.com'), warnSiteShown);
    assert.equal(titleNode.text, siteShown);
    assert.doesNotMatch(titleNode.text, BIDI_CONTROLS);
    assert.doesNotMatch(hostShown, BIDI_CONTROLS);
    assert.doesNotMatch(warnSiteShown, BIDI_CONTROLS);
    assert.ok(warnNode?.text.includes('\u2066' + warnSiteShown + '\u2069'), warnNode?.text);
    assert.doesNotMatch(stripExpectedIsolates(warnNode.text, parsed), BIDI_CONTROLS, warnNode.text);
    assert.doesNotMatch(stripExpectedIsolates(textOn(view), parsed), BIDI_CONTROLS);

    const copyBtn = all(view, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
    copyBtn.onClick[0]();
    assert.equal(copied.at(-1), encodedRloHostUrl);
    controls(view).find(c => c.label === 'Open').press();
    assert.equal(opened.at(-1), encodedRloHostUrl);
  }

  // 3. Long RTL (Arabic-leading) domain keeps LTR direction on title/URL and isolates warning inserts.
  const rtlDomainUrl = 'https://login.bank.example@\u0645\u062B\u0627\u0644.' + 'a'.repeat(240) + '.evil.com/path';
  {
    const parsed = parseLinkConfirmation(rtlDomainUrl);
    const view = openSheet(rtlDomainUrl);
    const nodes = textNodes(view);
    const titleNode = nodes[0];
    const urlNode = nodes.find(node => node.set.copyOption !== undefined);
    const warnNode = nodes.find(node => node.text.startsWith('Opens '));
    const hostShown = displayLinkHost(parsed);
    const warnSiteShown = displayLinkWarningSite(parsed);
    const lookalikeShown = displayLinkLookalike(parsed);

    assert.equal(titleNode.set.direction?.[0], 'Direction.Ltr');
    assert.equal(urlNode?.set.direction?.[0], 'Direction.Ltr');
    assert.ok(titleNode.text.endsWith('.evil.com'), titleNode.text);
    assert.ok(hostShown.endsWith('.evil.com'), hostShown);
    assert.ok(warnSiteShown.endsWith('.evil.com'), warnSiteShown);
    assert.doesNotMatch(titleNode.text, BIDI_CONTROLS);
    assert.doesNotMatch(hostShown, BIDI_CONTROLS);
    assert.ok(warnNode?.text.includes('\u2066' + warnSiteShown + '\u2069'), warnNode?.text);
    assert.ok(warnNode?.text.includes('\u2066' + lookalikeShown + '\u2069'), warnNode?.text);
    assert.doesNotMatch(stripExpectedIsolates(warnNode.text, parsed), BIDI_CONTROLS, warnNode.text);

    const copyBtn = all(view, 'Stack').find(set => set.accessibilityText?.[0] === 'Copy URL');
    copyBtn.onClick[0]();
    assert.equal(copied.at(-1), rtlDomainUrl);
    controls(view).find(c => c.label === 'Open').press();
    assert.equal(opened.at(-1), rtlDomainUrl);
  }

  // 4. Emoji surrogate pairs right across cut points never leave lone surrogates.
  const emojiUrl =
    'https://' + 'u'.repeat(53) + '\u{1F600}' + 'u'.repeat(20) + '@' +
    'h'.repeat(19) + '\u{1F600}' + 'h'.repeat(18) + '\u{1F600}' + 'h'.repeat(40) +
    '\u{1F600}' + 'h'.repeat(159) + '\u{1F600}' + 'h'.repeat(30) + '.evil.com/' +
    'p'.repeat(21) + '\u{1F600}' + 'p'.repeat(40);
  {
    const parsed = parseLinkConfirmation(emojiUrl);
    const view = openSheet(emojiUrl);
    const pieces = [
      displayLinkPrefix(parsed),
      displayLinkHost(parsed),
      displayLinkSite(parsed),
      displayLinkWarningSite(parsed),
      displayLinkLookalike(parsed),
      displayLinkSuffix(parsed),
      ...textNodes(view).map(node => node.text),
    ];
    for (const piece of pieces) {
      assert.doesNotMatch(piece, LONE_SURROGATE, JSON.stringify(piece));
    }
    assert.ok(displayLinkHost(parsed).endsWith('.evil.com'));
    assert.ok(displayLinkWarningSite(parsed).endsWith('.evil.com'));
  }
});
