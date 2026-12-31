import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { devicePreviewText } from '../../../entry/src/main/ets/yuyu/YuyuDeviceText.ts';

import {
  Vt100Emulator,
  TerminalLockMachine,
  encodeTerminalSpecialKey,
  applyTerminalModifiers,
  MobileDeviceInputQueue,
  MobileDeviceFrameGate,
  MobileDeviceAckCoalescer,
  parseAvcDecoderConfig,
  convertAvccToAnnexB,
  prepareMobileDeviceTextChunks,
  mcpToolChangesCount,
  mcpToolChangesHeld,
  shownMcpCheck,
  buildInstalledSummary,
  isDiscoveryRowListedAsFound,
  isValidMcpServerName,
  mcpToolDiffDescriptionLines,
  mcpToolDiffParameterLines,
  splitMcpCommandLine,
  formatMcpCommandLine,
  terminalTargetDisplayName,
  mcpTerminalSwitchDisabled,
  activeMcpTerminalNames,
  formatTerminalNameList,
  isMcpServerAlsoInTerminal,
  isUnsupportedTerminalSettingError,
  isUnknownMethodError,
  isNotFoundRpcError,
  areMcpDriftsDecided,
  firstMcpDriftChoices,
  mcpSpecCommandLine,
} from '../main/ets/index.ts';

import {
  parseTerminalInfoFull,
  buildTerminalsCreateParams,
  parseTerminalWireEvent,
} from '../../../entry/src/main/ets/state/TerminalProtocol.ts';

import {
  parseMobileDeviceInfo,
  parseMobileDeviceEnvironment,
  buildDeviceInputParams,
  parseMobileDeviceWireEvent,
} from '../../../entry/src/main/ets/state/MobileDeviceProtocol.ts';

import {
  parseMcpLibraryServersFromSettings,
  encodeMcpLibraryServerForPut,
  buildMcpEditPutParams,
  buildMcpCallsParams,
  buildMcpConnectParams,
  buildMcpOpenConnectParams,
  parseMcpCallsResponse,
  parseMcpCheck,
  parseMcpHeldKeysMap,
  parseMcpConnectStart,
  parseMcpOpenConnectResult,
  parseMcpToolChangesList,
  parseMcpToolDiffs,
  parseMcpTerminalRows,
  parseMcpTerminalDrifts,
  parseMcpTerminalPlan,
  buildMarketplaceSetKeysParams,
  parseMarketWireEvent,
} from '../../../entry/src/main/ets/state/McpProtocol.ts';

import { parseSessionMcpServers } from '../../../entry/src/main/ets/state/SessionInfoModel.ts';
import { buildNewMcpServerEntry } from '../../../entry/src/main/ets/state/MarketplaceProtocol.ts';

test('Vt100Emulator handles ANSI SGR, cursor movement, alt screen, DECCKM, scrollback & KeyBar encoding', () => {
  const emu = new Vt100Emulator(20, 8);
  emu.feed('Hello\r\n\x1b[31;1mRed\x1b[0m');
  assert.equal(emu.plainLines()[0], 'Hello');
  assert.equal(emu.plainLines()[1], 'Red');
  assert.equal(emu.getScreenRow(1)[0].bold, true);
  assert.notEqual(emu.getScreenRow(1)[0].fg, emu.getScreenRow(0)[0].fg);

  // Scrollback retention (rows clamped to min 8 -> 10 lines push 2 into scrollback)
  emu.feed('\r\nL3\r\nL4\r\nL5\r\nL6\r\nL7\r\nL8\r\nL9\r\nL10');
  assert.ok(emu.scrollbackLength >= 2);

  // Alt screen switches and restores cleanly
  emu.feed('\x1b[?1049hALT');
  assert.equal(emu.plainLines()[0], 'ALT');
  emu.feed('\x1b[?1049l');
  assert.notEqual(emu.plainLines()[0], 'ALT');

  // DECCKM cursor mode
  assert.equal(encodeTerminalSpecialKey('up', false), '\x1b[A');
  emu.feed('\x1b[?1h');
  assert.equal(emu.applicationCursorKeys, true);
  assert.equal(encodeTerminalSpecialKey('up', emu.applicationCursorKeys), '\x1bOA');

  // Ctrl & Alt modifiers
  assert.equal(applyTerminalModifiers('c', true, false), '\x03');
  assert.equal(applyTerminalModifiers('x', false, true), '\x1bx');

  // TerminalLockMachine 5-minute away lock transitions
  const lock = new TerminalLockMachine();
  assert.equal(lock.locked, false);
  lock.onBackground(1000);
  assert.equal(lock.onForeground(60_000), false);
  lock.onBackground(1000);
  assert.equal(lock.onForeground(1000 + 5 * 60 * 1000), true);
  lock.unlock();
  assert.equal(lock.locked, false);
});

test('terminal link hits use printed cells, keep balanced punctuation and reject other schemes', () => {
  const emu = new Vt100Emulator(100, 8);
  const first = 'http://[::1]:5173/';
  const second = 'https://example.org/a(b)?q=字#here';
  emu.feed('  <\x1b[32m' + first + '\x1b[0m> (' + second + ').\r\n');
  const line = emu.plainLines()[0];
  for (let col = 0; col < emu.cols; col++) {
    const expected = [first, second].find(url => col >= line.indexOf(url) && col < line.indexOf(url) + url.length);
    assert.equal(emu.webLinkAt(0, col, 0), expected ?? null, 'column ' + col);
  }
  emu.feed('参见：HTTPS://example.org/path。\r\n');
  assert.equal(emu.webLinkAt(1, 5, 0), 'HTTPS://example.org/path');
  for (const bad of ['file:///etc/test', 'ftp://example.org', 'javascript:https://example.org',
    'xhttps://example.org', 'https:///empty', 'https://a@b', 'http://host:99999', 'https://x/\\bad']) {
    emu.feed('\r\x1b[2K' + bad);
    for (let i = 0; i < bad.length; i++) assert.equal(emu.webLinkAt(2, i, 0), null, bad);
  }
});

test('link taps follow actual wraps across scrollback but never hard breaks or a different screen', () => {
  const emu = new Vt100Emulator(20, 8);
  const url = 'https://example.org/this/path/is/long?foo=one&bar=two';
  emu.feed(' '.repeat(17) + url.slice(0, 3));
  emu.feed(url.slice(3) + '\r\n' + 'line\r\n'.repeat(5));
  assert.equal(emu.scrollbackLength, 2);
  assert.equal(emu.webLinkAt(0, 1, 0), url);
  assert.equal(emu.webLinkAt(0, 17, 2), url);
  assert.equal(emu.webLinkAt(3, 3, 2), url);
  assert.equal(emu.webLinkAt(0, 16, 2), null);
  assert.equal(emu.webLinkAt(0, 20, 2), null);
  assert.equal(emu.webLinkAt(-1, 1, 0), null);
  emu.feed('\x1b[?1049hhttps://example.org/\r\nother');
  assert.equal(emu.webLinkAt(0, 1, 2), 'https://example.org/');
  assert.equal(emu.webLinkAt(1, 1, 2), null);
  emu.feed('\x1b[?1049l');
  assert.equal(emu.webLinkAt(0, 1, 0), url);
  emu.resize(40, 10);
  assert.equal(emu.webLinkAt(1, 7, 0), url);
  emu.feed('\x1b[2;1H\x1b[2Kother');
  assert.equal(emu.webLinkAt(1, 2, 0), null);
  emu.reset();
  assert.equal(emu.webLinkAt(0, 17, 0), null);
});

test('terminal line operations move at most one screen at a time', () => {
  const emu = new Vt100Emulator(20, 8);
  emu.feed('one\r\ntwo\x1b[99S');
  assert.equal(emu.scrollbackLength, emu.rows);
  assert.equal(emu.plainLines()[0], '');

  emu.feed('\x1b[Hfirst\r\nsecond\x1b[1S');
  assert.equal(emu.scrollbackLength, emu.rows + 1);
  assert.equal(emu.plainLines()[0], 'second');
  emu.feed('\x1b[99T');
  assert.equal(emu.scrollbackLength, emu.rows + 1);
  assert.ok(emu.plainLines().every(line => !line));
});

test('Vt100Emulator.resize keeps newest lines and prompt on shrink, restores from scrollback on grow, and handles alt screen', () => {
  const rowText = (cells) => cells.map((c) => c.ch).join('').replace(/\s+$/, '');
  const emu = new Vt100Emulator(40, 27);
  for (let i = 1; i <= 60; i++) {
    emu.feed(`apples ${i}\r\n`);
  }
  emu.feed('$ ');
  assert.equal(emu.plainLines()[0], 'apples 35');
  assert.equal(emu.plainLines()[25], 'apples 60');
  assert.equal(emu.plainLines()[26], '$');
  assert.equal(emu.cursorRow, 26);
  const beforeScrollback = emu.scrollbackLength;
  assert.equal(beforeScrollback, 34);

  // Shrink height (keyboard opens): bottom lines and prompt stay on screen, older lines move into scrollback.
  emu.resize(40, 11);
  assert.equal(emu.cursorRow, 10);
  assert.equal(emu.scrollbackLength, 50);
  assert.deepEqual(emu.plainLines(), [
    'apples 51', 'apples 52', 'apples 53', 'apples 54', 'apples 55',
    'apples 56', 'apples 57', 'apples 58', 'apples 59', 'apples 60', '$',
  ]);
  // Scrolling back reveals the lines pushed up by the resize.
  assert.equal(rowText(emu.getViewportRow(0, 16)), 'apples 35');
  assert.equal(rowText(emu.getViewportRow(10, 16)), 'apples 45');
  // A SIGWINCH prompt redraw overwrites the prompt row in place without wiping output lines.
  emu.feed('\r\x1b[K$ ');
  assert.equal(emu.plainLines()[9], 'apples 60');
  assert.equal(emu.plainLines()[10], '$');

  // Grow back (keyboard closes): lines return from scrollback so the screen matches before.
  emu.resize(40, 27);
  assert.equal(emu.cursorRow, 26);
  assert.equal(emu.scrollbackLength, 34);
  assert.equal(emu.plainLines()[0], 'apples 35');
  assert.equal(emu.plainLines()[25], 'apples 60');
  assert.equal(emu.plainLines()[26], '$');

  // Rotation (wider and shorter, then back): preserves latest lines and cursor row.
  emu.resize(80, 12);
  assert.equal(emu.cursorRow, 11);
  assert.equal(emu.plainLines()[10], 'apples 60');
  assert.equal(emu.plainLines()[11], '$');
  emu.resize(40, 27);
  assert.equal(emu.cursorRow, 26);
  assert.equal(emu.plainLines()[0], 'apples 35');
  assert.equal(emu.plainLines()[26], '$');

  // Cursor above new bottom: no lines are pushed to scrollback.
  const spare = new Vt100Emulator(40, 24);
  spare.feed('one\r\ntwo\r\n$ ');
  spare.resize(40, 10);
  assert.equal(spare.scrollbackLength, 0);
  assert.equal(spare.cursorRow, 2);
  assert.deepEqual(spare.plainLines().slice(0, 3), ['one', 'two', '$']);

  // Alt screen resize keeps alt rows out of scrollback while adapting the saved main grid too.
  emu.feed('\x1b[?1049hVIM');
  emu.resize(40, 11);
  assert.equal(emu.plainLines()[0], 'VIM');
  emu.feed('\x1b[?1049l');
  assert.equal(emu.rows, 11);
  assert.equal(emu.plainLines()[10], '$');
  assert.equal(emu.plainLines()[9], 'apples 60');
  assert.equal(rowText(emu.getViewportRow(0, 1)), 'apples 50');
  assert.equal(rowText(emu.getViewportRow(0, 16)), 'apples 35');
});

test('MobileDeviceModels queues & coalesces moves, gates keyframes, coalesces acks & converts Annex-B', async () => {
  const sent = [];
  const ended = Promise.withResolvers();
  const queue = new MobileDeviceInputQueue(async (input) => {
    sent.push([input.phase, input.x]);
    if (input.phase === 'end') ended.resolve();
  });
  queue.enqueue({ type: 'touch', phase: 'begin', x: 0.1, y: 0.1, finger: 0 });
  queue.enqueue({ type: 'touch', phase: 'move', x: 0.2, y: 0.2, finger: 0 });
  queue.enqueue({ type: 'touch', phase: 'move', x: 0.3, y: 0.3, finger: 0 });
  queue.enqueue({ type: 'touch', phase: 'end', x: 0.4, y: 0.4, finger: 0 });
  await ended.promise;
  // The moves that waited for the first send went out as one.
  assert.deepEqual(sent, [['begin', 0.1], ['move', 0.3], ['end', 0.4]]);

  const gate = new MobileDeviceFrameGate();
  assert.equal(gate.decide('delta'), 'skip'); // waits for keyframe
  assert.equal(gate.decide('key'), 'decode');
  assert.equal(gate.decide('delta'), 'decode');
  gate.lost();
  assert.equal(gate.decide('delta'), 'skip');

  const acker = new MobileDeviceAckCoalescer();
  assert.equal(acker.done(1), true);
  assert.equal(acker.done(2), false);
  assert.equal(acker.take(), 2);
  assert.equal(acker.take(), null);

  // AVCC -> Annex-B conversion
  const avcC = new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 2, 0x67, 0x42, 1, 0, 2, 0x68, 0xce]);
  const parsed = parseAvcDecoderConfig(avcC);
  assert.ok(parsed !== null);
  assert.equal(parsed.lengthSize, 4);
  const sample = new Uint8Array([0, 0, 0, 2, 0x65, 0x88]);
  const annexB = convertAvccToAnnexB(sample, 4);
  assert.deepEqual(Array.from(annexB.slice(0, 4)), [0, 0, 0, 1]);

  // 4096-char text chunking
  const longText = 'a'.repeat(9000);
  const chunks = prepareMobileDeviceTextChunks(longText);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 4096);
});

test('TerminalProtocol & MobileDeviceProtocol encode RPCs and parse singular wire events', () => {
  const createParams = buildTerminalsCreateParams('/repo', 80, 24, 's1', 'apps');
  assert.equal(createParams.projectPath, '/repo');
  assert.equal(createParams.cols, 80);

  const termInfo = parseTerminalInfoFull({
    id: 't1',
    projectPath: '/repo',
    shell: '/bin/zsh',
    title: 'zsh',
    busy: true,
    createdAt: 1000,
    control: { kind: 'agent', sessionId: 's1' },
  });
  assert.equal(termInfo?.control?.kind, 'agent');

  assert.equal(parseTerminalWireEvent('terminal.data', { id: 't1', data: 'ok' })?.data, 'ok');
  assert.equal(parseTerminalWireEvent('terminal', { allowed: false })?.allowed, false);
  assert.deepEqual(parseTerminalWireEvent('terminals.restarted', { ids: ['t1'] })?.restartedIds, ['t1']);

  const dev = parseMobileDeviceInfo({
    id: 'sim-1',
    name: 'iPhone Air',
    platform: 'ios',
    kind: 'simulator',
    state: 'booted',
    input: true,
    sessionId: 's1',
  });
  assert.equal(dev?.platform, 'ios');
  const env = parseMobileDeviceEnvironment({ platform: 'darwin', ios: true, iosStream: true, android: false, problems: ['no_adb'] });
  assert.equal(env.ios, true);
  assert.equal(env.problems[0], 'no_adb');
  assert.equal(buildDeviceInputParams('sim-1', 's1', { type: 'button', name: 'home' }).deviceId, 'sim-1');
  assert.equal(parseMobileDeviceWireEvent('device.frame', { deviceId: 'sim-1', seq: 7, kind: 'seed', data: 'AA==' })?.seq, 7);
});

test('McpLibraryModels & McpProtocol cover tool-diff review, command quoting, lossless put & market events', () => {
  // Wire `removed`-only tool changes are NOT counted as held
  const changesList = parseMcpToolChangesList([
    { serverId: 's1', guard: 'hold', added: ['create_pr'], changed: ['list_issues'], removed: ['old_tool'], since: 1000 },
    { serverId: 's2', guard: 'hold', added: [], changed: [], removed: ['gone_only'], since: 1000 },
  ]);
  assert.equal(mcpToolChangesCount(changesList[0]), 2);
  assert.equal(mcpToolChangesHeld(changesList[0]), true);
  assert.equal(mcpToolChangesCount(changesList[1]), 0);
  assert.equal(mcpToolChangesHeld(changesList[1]), false);

  // Tool diff description & parameter lines
  const diffs = parseMcpToolDiffs([
    {
      name: 'search_code',
      kind: 'changed',
      before: {
        name: 'search_code',
        description: 'Old desc',
        inputSchema: { properties: { query: { type: 'string' }, limit: { type: 'number' } } },
      },
      after: {
        name: 'search_code',
        description: 'New desc',
        inputSchema: { properties: { query: { type: 'string' }, limit: { type: 'integer' }, repo: { type: 'string' } } },
      },
    },
  ]);
  const descLines = mcpToolDiffDescriptionLines(diffs[0]);
  assert.equal(descLines.length, 2);
  assert.equal(descLines[0].added, false);
  assert.equal(descLines[1].added, true);
  const paramLines = mcpToolDiffParameterLines(diffs[0]);
  assert.ok(paramLines.some((l) => !l.added && l.text === 'limit: number'));
  assert.ok(paramLines.some((l) => l.added && l.text === 'limit: integer'));
  assert.ok(paramLines.some((l) => l.added && l.text === 'repo: string'));

  // Command split/format
  assert.deepEqual(splitMcpCommandLine('npx -y "@scope/mcp server" --flag=\'a b\''), ['npx', '-y', '@scope/mcp server', '--flag=a b']);
  assert.equal(splitMcpCommandLine('npx "unclosed'), null);
  assert.equal(formatMcpCommandLine('npx', ['-y', 'my server']), "npx -y 'my server'");

  // Validation & check display precedence
  assert.equal(isValidMcpServerName('github'), true);
  assert.equal(isValidMcpServerName('kettu'), false);
  assert.equal(isValidMcpServerName('Bad Name!'), false);

  assert.equal(shownMcpCheck({ state: 'needs-sign-in' }, true, { state: 'connected' }), undefined);
  assert.equal(shownMcpCheck(undefined, true, { state: 'disconnected' })?.state, 'needs-sign-in');

  assert.equal(isDiscoveryRowListedAsFound({
    id: 'd1', name: 'gh', spec: { type: 'stdio', args: [], headers: [], env: [] },
    sources: [{ id: 'src1', name: 'claude', path: '/p', keys: [], imported: false }],
    differentKeys: [], existing: [], nameConflict: false, isNew: true,
  }), true);

  // Lossless settings round-trip + explicit version: null + integer since
  const parsed = parseMcpLibraryServersFromSettings({
    marketplace: {
      mcp: [{ id: 'm1', name: 'gh', title: 'GitHub', source: 'manual', version: null, extraCustomField: 42, spec: { type: 'http', url: 'https://api.github.com/mcp' }, on: true }],
    },
  });
  assert.equal(parsed.length, 1);
  const encoded = encodeMcpLibraryServerForPut(parsed[0]);
  assert.equal(encoded.extraCustomField, 42);
  assert.equal(encoded.version, null);
  assert.equal(encoded.run, undefined); // defaults trimmed
  assert.ok(buildMcpEditPutParams(parsed).patch.marketplace.mcpEdit.put.length === 1);

  const callsParams = buildMcpCallsParams('m1', true, 1700000000.99, 'search');
  assert.equal(callsParams.since, 1700000000);
  const calls = parseMcpCallsResponse({ calls: [{ at: 1000, serverId: 'm1', tool: 'search', ms: 45, bytes: 120, result: 'error', error: 'timeout' }] });
  assert.equal(calls.length, 1);

  assert.deepEqual(buildMarketplaceSetKeysParams('m1', { TOKEN: 'abc' }), { patch: { serverId: 'm1', values: { TOKEN: 'abc' } } });

  const termRows = parseMcpTerminalRows([{ target: 'app:cursor', file: '~/.cursor/mcp.json', on: true, own: 1, changed: 2, shared: ['gh'] }]);
  assert.equal(terminalTargetDisplayName(termRows[0].target), 'Cursor');
  assert.equal(mcpTerminalSwitchDisabled(termRows[0]), false);
  assert.ok(parseMcpTerminalPlan({ target: 'app:cursor', id: 'p1', files: [], imports: [], entries: [] })?.id === 'p1');

  assert.equal(parseMarketWireEvent('market.mcpCheckChanged', { serverId: 'm1', check: { state: 'connected', tools: 8 } })?.check?.tools, 8);
  assert.equal(parseMarketWireEvent('market.connectionChanged', { serverId: 'm1', connection: { state: 'connected' } })?.connection?.state, 'connected');
  assert.equal(parseMarketWireEvent('market.mcpToolsChanged', { serverId: 'm1', changes: { serverId: 'm1', guard: 'hold', added: ['t1'], changed: [], removed: [], since: 1 } })?.toolChanges?.added[0], 't1');
  assert.equal(parseMarketWireEvent('market.discoveryChanged', {})?.kind, 'market.discoveryChanged');
  assert.equal(parseMarketWireEvent('market.keysChanged', {})?.kind, 'market.keysChanged');
});

test('MarketServer.terminal lossless round-trip, per-server terminal helpers & older host error checks', () => {
  const parsedDefault = parseMcpLibraryServersFromSettings({
    marketplace: {
      mcp: [{
        id: 'kettu:linear',
        name: 'linear',
        title: 'Linear',
        source: 'kettu',
        version: '1.0.0',
        importedWith: { kind: 'manual' },
        futureFlag: 'keep-me',
        spec: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        agents: 'all',
        on: true,
      }],
    },
  });
  assert.equal(parsedDefault.length, 1);
  assert.equal(parsedDefault[0].terminal, undefined);
  const encodedDefault = encodeMcpLibraryServerForPut(parsedDefault[0]);
  assert.equal('terminal' in encodedDefault, false);
  assert.equal(encodedDefault.futureFlag, 'keep-me');
  assert.deepEqual(encodedDefault.importedWith, { kind: 'manual' });

  const toggledOff = {
    ...parsedDefault[0],
    terminal: false,
  };
  const putOff = buildMcpEditPutParams([toggledOff]);
  const wireOff = putOff.patch.marketplace.mcpEdit.put[0];
  assert.equal(wireOff.terminal, false);
  assert.equal(wireOff.futureFlag, 'keep-me');
  assert.deepEqual(wireOff.importedWith, { kind: 'manual' });

  const reparsed = parseMcpLibraryServersFromSettings({
    marketplace: {
      mcp: [
        wireOff,
        { ...wireOff, id: 'kettu:github', name: 'github', terminal: true },
      ],
    },
  });
  assert.equal(reparsed[0].terminal, false);
  assert.equal(reparsed[1].terminal, true);
  assert.equal(encodeMcpLibraryServerForPut(reparsed[1]).terminal, true);

  const newDefault = buildNewMcpServerEntry('kettu:a', 'a', 'A', 'kettu', null, { type: 'http', url: 'https://a.test' }, 'all');
  assert.equal('terminal' in newDefault, false);
  const newExplicit = buildNewMcpServerEntry('kettu:b', 'b', 'B', 'kettu', '2.0', { type: 'http', url: 'https://b.test' }, 'all', false);
  assert.equal(newExplicit.terminal, false);

  const rowsNoneOn = parseMcpTerminalRows([
    { target: 'claude-code', file: '~/.claude.json', on: false, own: 0, changed: 0, shared: [] },
    { target: 'codex', file: '~/.codex/config.toml', on: false, own: 0, changed: 0, shared: [] },
  ]);
  assert.deepEqual(activeMcpTerminalNames(rowsNoneOn), []);
  assert.equal(isMcpServerAlsoInTerminal(rowsNoneOn, parsedDefault[0]), false);
  assert.equal(isMcpServerAlsoInTerminal(rowsNoneOn, reparsed[1]), false);

  const rowsActive = parseMcpTerminalRows([
    { target: 'claude-code', file: '~/.claude.json', on: true, own: 0, changed: 0, shared: [] },
    { target: 'codex', file: '~/.codex/config.toml', on: true, own: 0, changed: 0, shared: [] },
    { target: 'app:cursor', file: '~/.cursor/mcp.json', on: true, own: 0, changed: 1, shared: [] },
    { target: 'claude-code', file: '~/.claude.json', on: true, own: 0, changed: 0, shared: [] },
  ]);
  const names = activeMcpTerminalNames(rowsActive);
  assert.deepEqual(names, ['Claude Code', 'Codex', 'Cursor']);
  assert.equal(formatTerminalNameList(['Claude Code'], 'en'), 'Claude Code');
  assert.equal(formatTerminalNameList(['Claude Code', 'Codex'], 'en'), 'Claude Code and Codex');
  assert.equal(formatTerminalNameList(names, 'en'), 'Claude Code, Codex and Cursor');
  assert.equal(formatTerminalNameList(['Claude Code', 'Codex'], 'zh-CN'), 'Claude Code 和 Codex');
  assert.equal(formatTerminalNameList(names, 'zh-CN'), 'Claude Code、Codex 和 Cursor');

  assert.equal(isMcpServerAlsoInTerminal(rowsActive, parsedDefault[0]), true);
  assert.equal(isMcpServerAlsoInTerminal(rowsActive, reparsed[0]), false);
  assert.equal(isMcpServerAlsoInTerminal(rowsActive, reparsed[1]), true);

  assert.equal(isUnsupportedTerminalSettingError('Unknown setting "marketplace.mcpEdit.put[0].terminal"'), true);
  assert.equal(isUnsupportedTerminalSettingError('Unknown setting "marketplace.mcp[0].terminal"'), true);
  assert.equal(isUnsupportedTerminalSettingError('Unknown setting "marketplace.mcpEdit"'), false);
  assert.equal(isUnknownMethodError('unknown_method: market.openConnect'), true);
  assert.equal(isUnknownMethodError('Unknown method "market.openConnect"'), true);
  assert.equal(isUnknownMethodError('network timeout'), false);
  assert.equal(isNotFoundRpcError('not_found: login expired'), true);
  assert.equal(isNotFoundRpcError('Login not found'), true);
});

test('what was changed by hand in a terminal stays unless the user picks Kettu\'s', () => {
  const drifts = parseMcpTerminalDrifts([
    { name: 'github', kind: 'changed', command: 'npx -y @modelcontextprotocol/server-github', keys: true },
    { name: 'sentry', kind: 'removed' },
  ]);
  const first = firstMcpDriftChoices(drifts);
  assert.deepEqual(first, [{ name: 'github', choice: 'file' }, { name: 'sentry', choice: 'file' }]);
  assert.equal(areMcpDriftsDecided(drifts, first), true);
});

test('nothing is picked for an entry that cannot be read, and nothing can be applied until it is', () => {
  const drifts = parseMcpTerminalDrifts([
    { name: 'github', kind: 'changed', command: 'npx -y @modelcontextprotocol/server-github' },
    { name: 'linear', kind: 'changed', command: '' },
    { name: 'postgres', kind: 'moved', command: 'uvx postgres-mcp' },
  ]);
  const first = firstMcpDriftChoices(drifts);
  assert.deepEqual(first, [{ name: 'github', choice: 'file' }]);
  assert.equal(areMcpDriftsDecided(drifts, first), false);
  assert.equal(areMcpDriftsDecided(drifts,
    first.concat([{ name: 'linear', choice: 'file' }, { name: 'postgres', choice: 'kettu' }])), true);
  // The answer could not be read at all.
  assert.equal(areMcpDriftsDecided(parseMcpTerminalDrifts({}), []), false);
});

test('the sheet names the file, shows both sides and applies only what was picked', () => {
  const read = (path) => readFileSync(new URL(`../../../entry/src/main/ets/${path}`, import.meta.url), 'utf8');
  const method = (source, name) => source.match(new RegExp(`\\n  private (?:async )?${name}\\([\\s\\S]*?\\n  }\\n`))[0];
  const sheet = read('components/McpTerminalSheet.ets');
  // A side says what it does in sentences, whose words stay whole at the end of a line.
  assert.match(sheet.slice(sheet.indexOf('private DriftSide(')), /^[\s\S]*?wordBreak\(WordBreak\.BREAK_WORD\)/);
  assert.doesNotMatch(sheet, /WordBreak\.BREAK_ALL/);
  const names = ['load', 'choiceFor', 'setChoice', 'fileSide', 'kettuSide', 'applyDrift'];
  const deps = { areMcpDriftsDecided, firstMcpDriftChoices, mcpSpecCommandLine, terminalTargetDisplayName,
    isMcpDriftReadable: (drift) => firstMcpDriftChoices([drift]).length > 0 };
  const View = new Function(...Object.keys(deps),
    stripTypeScriptTypes(`class View { ${names.map((name) => method(sheet, name)).join('')} }`) + '\nreturn View;')(...Object.values(deps));
  const strings = new Function(stripTypeScriptTypes(read('theme/McpStrings.ets')).replace(/^import[^;]*;\n/gm, '')
    .replace(/^export /gm, '') + '\nreturn mcpStrings;')();
  const applied = [];
  const view = Object.assign(new View(), {
    hostId: 'h1', activeMode: 'drift', activeTarget: 'claude-code', drifts: [], driftChoices: [], driftFile: '', kettuServers: [],
    ms: () => strings('en'), finishSubAction() {},
    store: {
      fetchMcpTerminalDrift: async () => parseMcpTerminalDrifts([
        { name: 'github', kind: 'changed', command: 'npx -y @modelcontextprotocol/server-github', keys: true },
        { name: 'linear', kind: 'changed', command: '' }, { name: 'sentry', kind: 'removed' }]),
      fetchMcpTerminalRows: async () => [{ target: 'codex', file: '~/.codex/config.toml' }, { target: 'claude-code', file: '~/.claude.json' }],
      fetchMcpLibraryServers: async () => [{ name: 'github', spec: { type: 'http', url: 'https://mcp.example.com/github', args: [] } }],
      resolveMcpTerminalDrift: async (host, target, choices) => { applied.push([host, target, { ...choices }]); },
    },
  });
  return view.load().then(async () => {
    assert.equal(view.driftFile, '~/.claude.json');
    const [github, linear, sentry] = view.drifts;
    assert.equal(view.choiceFor('github'), 'file');
    assert.equal(view.choiceFor('linear'), undefined);
    assert.equal(view.fileSide(github), 'npx -y @modelcontextprotocol/server-github · has a key\n' +
      'Claude Code runs it itself, and Yuyu Code lists it under Found elsewhere');
    assert.equal(view.kettuSide(github), 'https://mcp.example.com/github\nClaude Code gets it through Yuyu Code again');
    assert.match(view.fileSide(linear), /can’t be read/);
    assert.equal(view.fileSide(sentry), 'Claude Code goes without this server in a terminal');
    await view.applyDrift();
    assert.deepEqual(applied, []);
    view.setChoice('linear', 'kettu');
    await view.applyDrift();
    assert.deepEqual(applied, [['h1', 'claude-code', { github: 'file', sentry: 'file', linear: 'kettu' }]]);
  });
});

test('Remote browser OAuth protocol encodes openOnHost & decodes openedOnHost and market.openConnect', () => {
  assert.deepEqual(buildMcpConnectParams('kettu:linear'), { serverId: 'kettu:linear' });
  assert.deepEqual(buildMcpConnectParams('kettu:linear', true), { serverId: 'kettu:linear', openOnHost: true });
  assert.deepEqual(buildMcpConnectParams('kettu:linear', false), { serverId: 'kettu:linear', openOnHost: false });

  const opened = parseMcpConnectStart({
    loginId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    kind: 'browser',
    url: 'https://linear.app/oauth/authorize?client_id=kettu',
    openedOnHost: true,
  });
  assert.equal(opened?.kind, 'browser');
  assert.equal(opened?.openedOnHost, true);
  assert.equal(opened?.url, 'https://linear.app/oauth/authorize?client_id=kettu');

  const headless = parseMcpConnectStart({
    loginId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    kind: 'browser',
    url: 'https://linear.app/oauth/authorize',
    openedOnHost: false,
  });
  assert.equal(headless?.openedOnHost, false);

  const legacyHost = parseMcpConnectStart({
    loginId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    kind: 'browser',
    url: 'https://linear.app/oauth/authorize',
  });
  assert.equal(legacyHost?.openedOnHost, undefined);

  assert.deepEqual(buildMcpOpenConnectParams('0f8fad5b-d9cb-469f-a165-70867728950e'), {
    loginId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  });
  assert.deepEqual(parseMcpOpenConnectResult({ opened: true }), { opened: true });
  assert.deepEqual(parseMcpOpenConnectResult({ opened: false }), { opened: false });
  assert.deepEqual(parseMcpOpenConnectResult(null), { opened: false });
});

test('HM-7 bilingual string tables have matching non-empty EN & zh-CN keys', () => {
  const tables = [
    { file: '../../../entry/src/main/ets/theme/GitFilesStrings.ets', fn: 'gitFilesCopy' },
    { file: '../../../entry/src/main/ets/theme/ArtifactStrings.ets', fn: 'artifactCopy' },
    { file: '../../../entry/src/main/ets/theme/TerminalDevicesStrings.ets', fn: 'terminalDevicesCopy' },
    { file: '../../../entry/src/main/ets/theme/McpStrings.ets', fn: 'mcpStrings' },
  ];
  for (const t of tables) {
    const src = readFileSync(new URL(t.file, import.meta.url), 'utf8');
    const js = stripTypeScriptTypes(src)
      .replace(/^import[\s\S]*?;\r?\n/gm, '')
      .replace(/^export /gm, '');
    const fn = new Function(js + `\nreturn ${t.fn};`)();
    const en = fn('en');
    const zh = fn('zh-CN');
    assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), `${t.fn} EN/zh-CN keys must match`);
    for (const k of Object.keys(en)) {
      assert.ok(typeof en[k] === 'string' && en[k].trim().length > 0, `${t.fn} en.${k} non-empty`);
      assert.ok(typeof zh[k] === 'string' && zh[k].trim().length > 0, `${t.fn} zh.${k} non-empty`);
    }
  }
});

test('an MCP server whose saved keys wait to be confirmed is told from one that fails', () => {
  const waits = { state: 'error', reason: 'missing-variable', detail: 'NOTES_TOKEN', held: true };
  const fails = { state: 'error', reason: 'missing-variable', detail: 'NOTES_TOKEN' };
  assert.equal(parseMcpCheck(waits).held, true);
  assert.equal(parseMcpCheck(fails).held, undefined);
  assert.equal(shownMcpCheck(parseMcpCheck(waits), true, { state: 'disconnected' })?.held, true);
  assert.deepEqual(parseMcpHeldKeysMap({ notes: { names: ['NOTES_TOKEN'], now: 'https://b.test' }, other: {} }), {
    notes: ['NOTES_TOKEN'],
  });

  const [waiting, failing] = parseSessionMcpServers([
    { serverId: 'a', name: 'a', state: waits },
    { serverId: 'b', name: 'b', state: fails },
  ]);
  assert.equal(waiting.state.held, true);
  assert.equal(failing.state.held, undefined);

  const spec = { type: 'http', url: 'https://a.test' };
  const summary = buildInstalledSummary({
    settings: {
      marketplace: {
        mcp: [
          { id: 'a', name: 'a', title: 'A', on: true, spec },
          { id: 'b', name: 'b', title: 'B', on: true, spec },
        ],
      },
    },
    mcpChecks: { a: waits, b: fails },
  });
  const byId = new Map(summary.items.map((it) => [it.id, it]));
  assert.equal(byId.get('a')?.attentionKind, 'keys_held');
  assert.equal(byId.get('b')?.status, 'error');
  assert.equal(summary.attentionCounts.mcpKeys, 1);
  assert.equal(summary.attentionCounts.mcpError, 1);
});

const avcDescription = [1, 100, 0, 31, 255, 225, 0, 2, 103, 66, 1, 0, 2, 104, 206];
const keyPicture = [0, 0, 0, 2, 101, 136];
const deltaPicture = [0, 0, 0, 2, 65, 154];
const portrait = { width: 540, height: 960, orientation: 'portrait', codec: 'avc1.64001f' };

async function preview() {
  const { MobileDevicePreview } = await import('../main/ets/index.ts');
  const sent = [], done = [], shown = [], resets = [];
  const port = {
    configure(screen, codec, sets) { sent.push([codec, ...sets.slice(0, 5)]); return true; },
    submit(key, data) { sent.push([key, ...data]); return true; },
    reset() { resets.push('closed'); },
    done(seq) { done.push(seq); },
    shown(frame) { shown.push(frame.seq); },
    lost(reason) { resets.push(reason); },
  };
  const stream = new MobileDevicePreview(port);
  function frame(seq, kind, data) {
    const event = parseMobileDeviceWireEvent('device.frame', {
      deviceId: 'sim', seq, kind, data: Buffer.from(data).toString('base64'),
    });
    return stream.frame(event.seq, event.frameKind, new Uint8Array(Buffer.from(event.frameData, 'base64')));
  }
  return { stream, frame, sent, done, shown, resets };
}

test('device replay waits for screen and cumulatively acknowledges only completed pictures', async () => {
  const { stream, frame, sent, done, shown } = await preview();
  frame(1, 'description', avcDescription);
  assert.equal(frame(2, 'seed', [255, 216, 255, 217]), true);
  frame(3, 'delta', deltaPicture);
  frame(4, 'key', keyPicture);
  frame(5, 'delta', deltaPicture);
  stream.screen(portrait);
  frame(6, 'delta', deltaPicture);
  frame(7, 'seed', [255, 216, 255, 217]);
  assert.deepEqual(sent, [['avc',0,0,0,1,103], [true,0,0,0,1,101,136],
    [false,0,0,0,1,65,154], [false,0,0,0,1,65,154]]);
  assert.equal(done.at(-1), 3);
  stream.completed(1);
  assert.equal(done.at(-1), 4);
  stream.completed(2);
  assert.deepEqual(shown, [4,5,6]);
  assert.equal(done.at(-1), 7);
  assert.equal(frame(8, 'seed', [255, 216, 255, 217]), false);
});

test('rotation, invalid NALs and decoder loss all require a fresh key', async () => {
  const { stream, frame, sent, shown, resets } = await preview();
  stream.screen(portrait);
  frame(1, 'description', avcDescription);
  frame(2, 'key', keyPicture);
  stream.screen({ ...portrait, width: 960, height: 540, orientation: 'landscape_left' });
  stream.completed(1);
  frame(3, 'delta', deltaPicture);
  frame(4, 'key', [0,0,0,7,101]);
  frame(5, 'delta', deltaPicture);
  assert.deepEqual(shown, []);
  assert.equal(sent.filter(([key]) => typeof key === 'boolean').length, 1);
  frame(6, 'key', keyPicture);
  stream.fail();
  frame(7, 'delta', deltaPicture);
  frame(8, 'key', keyPicture);
  stream.completed(1);
  assert.deepEqual(shown, [8]);
  assert.ok(resets.includes('lost'));
  stream.screen({ ...portrait, width: 9000 });
  assert.equal(resets.at(-1), 'unsupported');
});

test('device HEVC uses VPS/SPS/PPS and rejects a mislabeled AVC picture', async () => {
  const { stream, frame, sent } = await preview();
  stream.screen({ ...portrait, codec: 'hvc1.1.6.L153.B0' });
  frame(1, 'description', [1,...Array(20).fill(0),255,3,...[32,33,34].flatMap(n => [n,0,1,0,2,n*2,1])]);
  frame(2, 'key', [0,0,0,3,38,1,12]);
  frame(3, 'key', keyPicture);
  assert.deepEqual(sent, [['hevc',0,0,0,1,64], [true,0,0,0,1,38,1,12]]);
});

test('watch returns the screen inside its response envelope', async () => {
  const { parseMobileDeviceScreen } = await import('../../../entry/src/main/ets/state/MobileDeviceProtocol.ts');
  assert.deepEqual(parseMobileDeviceScreen({ screen: portrait }), portrait);
});

test('device replay acknowledges delivered sequence numbers across gaps', async () => {
  const { stream, frame, done } = await preview();
  stream.screen(portrait);
  frame(1, 'description', avcDescription);
  frame(17, 'key', keyPicture);
  frame(19, 'delta', deltaPicture);
  assert.deepEqual(done, [1]);
  stream.completed(1);
  assert.deepEqual(done, [1, 17]);
});

async function devicePage(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  const kit = await import('../main/ets/index.ts');
  const { load } = await import('./ets-page.mjs');
  const { parseMobileDeviceWireEvent } = await import('../../../entry/src/main/ets/state/MobileDeviceProtocol.ts');
  const { mediaBytesToDataUrl } = await import('../../../entry/src/main/ets/state/MediaProtocol.ts');
  const calls = [];
  const device = { id: 'sim', state: 'booted', kind: 'simulator', sessionId: 's', problems: [], input: true };
  let online = true;
  const store = {
    desktopReachable: () => online, isHostConnected: () => online, hostById: () => ({}),
    onHostEvent: () => () => {}, retainDeviceListWatch() {}, releaseDeviceListWatch() {},
    listMobileDevicesFull: async () => [device],
    deviceWatch: async (...args) => {
      calls.push(['watch', ...args]);
      if (options.pending) return options.pending;
      if (options.watch) throw new HostCallError(options.watch, options.watch);
      return portrait;
    },
    deviceUnwatch: async (...args) => { calls.push(['unwatch', ...args]); },
    deviceFrame: async () => null, deviceAppearance: async () => null,
    deviceScreenshot: async () => {
      calls.push(['shot']);
      if (options.noShot) throw new HostCallError('unknown_method', 'unknown_method');
      return options.shot ? options.shot() : 'AA==';
    },
    showToast: message => calls.push(['toast', message]),
    deviceSendInput: async (...args) => {
      calls.push(['input', ...args]);
      if (options.send) await options.send();
    },
    deviceAck: async (...args) => { calls.push(['ack', ...args]); },
  };
  const { deviceDisconnectLabel } = load('components/LiveSurfaceParts.ets', kit);
  const { DeviceViewerPage } = load('pages/DeviceViewerPage.ets', {
    ...kit, ...load('theme/TerminalDevicesStrings.ets'), HostCallError, HostRequestNotStarted, isUnsentHostRequest, parseMobileDeviceWireEvent,
    ...await import('../../../entry/src/main/ets/yuyu/YuyuDeviceText.ts'),
    deviceDisconnectLabel, mediaBytesToDataUrl, emptySecuritySnapshot: () => ({ locked: false }),
    systemDateTime: { getUptime: Date.now, TimeType: {} },
    util: { Base64Helper: class { decodeSync(s) { return new Uint8Array(Buffer.from(s, 'base64')); } } },
    DeviceVideoController: class { surfaceId = '1'; },
    createDeviceDecoder: () => ({
      submit: () => true, poll: () => ({ completed: 1, width: 540, height: 960 }), close() {},
    }),
  });
  const page = Object.assign(new DeviceViewerPage.struct(), { store, hostId: 'h', sessionId: 's', initialDevice: device });
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  page.aboutToAppear();
  t.after(() => page.aboutToDisappear());
  await tick(0);
  function event(type, raw) { page.handleHostEvent({ type, raw: { deviceId: 'sim', ...raw } }); }
  function frame(seq, kind, bytes) { event('device.frame', { seq, kind, data: Buffer.from(bytes).toString('base64') }); }
  return { calls, page, frame, tick, event, online: value => { online = value; page.syncVisibility(); } };
}

test('ten seconds live never poll screenshots and a late seed cannot replace decoded video', async t => {
  const { calls, page, frame, tick } = await devicePage(t);
  frame(1, 'description', avcDescription);
  frame(2, 'key', keyPicture);
  await tick(4);
  assert.deepEqual(calls.filter(c => c[0] === 'ack').map(c => c.at(-1)), [1]);
  await tick(20);
  frame(3, 'seed', [255,216,255,217]);
  await tick(10000);
  assert.equal(page.frameDataUrl, '');
  assert.equal(page.liveVideo, true);
  assert.equal(calls.filter(c => c[0] === 'shot').length, 0);
});

test('device reconnect, lock and restart each retire the old watch before reconnecting', async t => {
  const { calls, page, tick, event, online, frame } = await devicePage(t);
  frame(1, 'description', avcDescription);
  online(false);
  await tick(1000);
  online(true);
  await tick(1100);
  page.security = { locked: true };
  page.syncVisibility();
  page.security.locked = false;
  page.syncVisibility();
  await tick(1100);
  event('devices.restarted');
  event('devices.restarted');
  await tick(1100);
  assert.deepEqual(calls.map(c => c[0]), ['watch','unwatch','watch','unwatch','watch','unwatch','watch']);
  page.hostId = 'other';
  page.onHostChanged();
  assert.deepEqual(calls.at(-1), ['unwatch','h','sim','s']);
});

test('a restricted watch or changed owner stops requests, including screenshots', async t => {
  const { calls, page, tick, event } = await devicePage(t, { watch: 'restricted' });
  await tick(10000);
  assert.equal(page.streamState, 'error');
  assert.equal(calls.filter(c => c[0] === 'shot').length, 0);
  const before = calls.length;
  event('devices.restarted');
  event('devices.changed', { devices: [{ id: 'sim', sessionId: 'other', state: 'booted' }] });
  await tick(10000);
  assert.equal(calls.length, before);
});

test('fallback has a reason, a single flight and ignores old screenshots on ownership loss', async t => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const { calls, page, event, tick } = await devicePage(t, { watch: 'unknown_method', shot: () => pending });
  await tick(10000);
  assert.ok(page.fallbackReason);
  assert.equal(calls.filter(c => c[0] === 'shot').length, 1);
  event('devices.changed', { devices: [] });
  resolve('AA==');
  await tick(3000);
  assert.equal(page.frameDataUrl, '');
  assert.equal(calls.filter(c => c[0] === 'shot').length, 1);
});

test('an older computer without watch or screenshots stops with an explanation', async t => {
  const { calls, page, tick } = await devicePage(t, { watch: 'method_not_found', noShot: true });
  await tick(5000);
  assert.equal(calls.filter(c => c[0] === 'shot').length, 1);
  assert.equal(page.streamState, 'error');
  assert.equal(page.streamError, 'This computer cannot preview this device.');
});

test('a pending watch cannot trigger snapshot fallback before a rejection', async t => {
  let reject;
  const pending = new Promise((_, r) => { reject = r; });
  const { calls, event, frame, page, tick } = await devicePage(t, { pending });
  event('device.screen', { screen: { ...portrait, codec: 'vp9' } });
  frame(1, 'seed', [255,216,255,217]);
  await tick(20);
  reject(new Error('restricted'));
  await tick(1000);
  assert.equal(page.streamState, 'error');
  assert.deepEqual(calls.map(c => c[0]), ['watch','unwatch']);
});

test('owner loss clears the live watch and an unsent acknowledgement', async t => {
  const { calls, event, frame, page, tick } = await devicePage(t);
  frame(1, 'description', avcDescription);
  event('devices.changed', { devices: [{ id: 'sim', state: 'booted', sessionId: 'another' }] });
  await tick(3000);
  assert.equal(page.streamState, 'error');
  assert.deepEqual(calls.map(c => c[0]), ['watch','unwatch']);
});

test('simulator turns once and touch coordinates stay in the displayed orientation', async t => {
  const { page, event } = await devicePage(t);
  event('device.screen', { screen: { ...portrait, orientation: 'landscape_left' } });
  assert.equal(page.deviceAspectRatio(), 960 / 540);
  assert.equal(page.pictureRotation(), 90);
  page.stageWidth = 480;
  page.stageHeight = 270;
  page.device.input = true;
  const inputs = [];
  page.inputQueue = { enqueue: input => inputs.push(input), clear() {} };
  page.handleTouchEvent({ type: 'TouchType.Down', touches: [{ x: 120, y: 216 }] });
  assert.deepEqual(inputs, [{ type: 'touch', phase: 'begin', x: 0.25, y: 0.8, finger: 0 }]);
  event('device.screen', { screen: { ...portrait, orientation: 'landscape_right' } });
  assert.equal(page.pictureRotation(), -90);
  event('device.screen', { screen: { ...portrait, orientation: 'portrait_upside_down' } });
  assert.equal(page.pictureRotation(), 180);
  event('device.screen', { screen: { ...portrait, width: 960, height: 540, orientation: 'landscape_left' } });
  assert.equal(page.deviceAspectRatio(), 960 / 540);
  assert.equal(page.pictureRotation(), 0);
});

test('snapshot mode retains ordered input only while the session holds the device', async t => {
  const { page, event, calls, tick } = await devicePage(t, { watch: 'unknown_method' });
  page.sendHardwareButton('home');
  await tick(1);
  event('device.opened', { sessionId: 'other' });
  page.sendHardwareButton('back');
  await tick(1);
  assert.deepEqual(calls.filter(([key]) => key === 'input'), [
    ['input','h','sim','s',{ type: 'button', button: 'home' }],
  ]);
});

test('a missing key after reconfiguration recovers once without opening the device', async t => {
  const { calls, frame, tick } = await devicePage(t);
  frame(1, 'description', avcDescription);
  frame(2, 'key', keyPicture);
  await tick(40);
  frame(3, 'description', [...avcDescription.slice(0,-1), 207]);
  frame(4, 'delta', deltaPicture);
  await tick(3000);
  await tick(1);
  assert.equal(calls.filter(([key]) => key === 'watch').length, 2);
  assert.equal(calls.filter(([key]) => key === 'unwatch').length, 1);
});

test('pending and stopped previews keep device text until a working preview sends it', async t => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const { calls, page, event, tick } = await devicePage(t, { pending });
  const keyboard = () => page.moreMenuItems().find(item => item.label === page.copy().typeOnDevice);
  page.textDraft = 'keep me';
  page.sendText();
  assert.equal(page.textDraft, 'keep me');
  assert.equal(calls.at(-1)[0], 'toast');
  assert.equal(keyboard(), undefined);
  resolve(portrait);
  await tick(0);
  const oldMenu = keyboard();
  assert.ok(oldMenu);
  event('device.stream', { state: 'stopped' });
  assert.equal(keyboard(), undefined);
  oldMenu.action();
  assert.equal(page.keyboardOpen, false);
  page.sendText();
  assert.equal(page.textDraft, 'keep me');
  assert.equal(calls.filter(c => c[0] === 'input').length, 0);
  await page.startStream();
  page.sendText();
  await tick(0);
  assert.equal(calls.find(c => c[0] === 'input').at(-1).text, 'keep me');
  assert.equal(page.textDraft, '');
});

test('device input keeps unsent chunks and never clears a newer draft', async t => {
  let count = 0;
  const { page, tick } = await devicePage(t, { send: async () => {
    if (++count === 2) throw new HostCallError('restricted', 'Input refused');
  } });
  page.textDraft = 'x'.repeat(4096) + 'tail';
  page.sendText();
  await tick(0);
  assert.equal(page.textDraft, 'tail');
  await page.startStream();
  page.sendText();
  page.textDraft = 'later';
  await tick(0);
  assert.equal(page.textDraft, 'later');
  page.hostId = 'other';
  page.onHostChanged();
  assert.equal(page.textDraft, '');
});

test('text typed while an input is pending is the only text sent next', async t => {
  const ack = Promise.withResolvers();
  const { page, calls, tick } = await devicePage(t, { send: () => ack.promise });
  page.textDraft = 'first';
  page.sendText();
  assert.equal(page.textDraft, '');
  page.textDraft += 'next';
  page.sendText();
  ack.resolve();
  await tick(0);
  assert.equal(page.textDraft, 'next');
  page.sendText();
  await tick(0);
  assert.deepEqual(calls.filter(c => c[0] === 'input').map(c => c.at(-1).text), ['first', 'next']);
  assert.equal(page.textDraft, '');
});

test('failed device text restores only the unconfirmed suffix before later edits', async t => {
  const ack = Promise.withResolvers();
  let n = 0;
  const { page, calls, tick } = await devicePage(t, { send: async () => {
    if (++n === 2) await ack.promise;
  } });
  const rest = 'b'.repeat(4096) + 'last';
  page.textDraft = 'a'.repeat(4096) + rest;
  page.sendText();
  await tick(0);
  page.textDraft = 'next';
  ack.reject(new HostCallError('restricted', 'Input refused'));
  await tick(0);
  assert.equal(page.textDraft, rest + 'next');
  assert.equal(calls.filter(c => c[0] === 'input').length, 2);
  await page.startStream();
  assert.equal(page.textDraft, rest + 'next');
});

test('a late device success leaves only unsent chunks and newer typing after a pause', async t => {
  const ack = Promise.withResolvers();
  const { page, calls, tick } = await devicePage(t, { send: () => ack.promise });
  const first = 'a'.repeat(4096);
  page.textDraft = first + 'tail';
  page.sendText();
  page.textDraft = 'later';
  page.foreground = false;
  page.syncVisibility();
  assert.equal(page.textDraft, 'taillater');
  page.foreground = true;
  page.syncVisibility();
  await tick(0);
  page.sendText();
  assert.equal(calls.filter(c => c[0] === 'input').length, 1);
  ack.resolve();
  await tick(0);
  assert.equal(page.textDraft, 'taillater');
  page.sendText();
  await tick(0);
  assert.deepEqual(calls.filter(c => c[0] === 'input').map(c => c.at(-1).text), [first, 'taillater']);
});

test('a late device refusal restores the rejected chunk once without stopping the new stream', async t => {
  const ack = Promise.withResolvers();
  const { page, tick, online } = await devicePage(t, { send: () => ack.promise });
  page.textDraft = 'first';
  page.sendText();
  online(false);
  assert.equal(page.textDraft, '');
  online(true);
  await tick(0);
  page.textDraft = 'second';
  ack.reject(new HostCallError('restricted', 'Input refused'));
  await tick(0);
  assert.equal(page.textDraft, 'firstsecond');
  assert.equal(page.canType(), true);
});

for (const paused of [true, false]) {
  test('an uncertain device reply asks the user to check before typing again, paused=' + paused, async t => {
    const ack = Promise.withResolvers();
    const { page, calls, tick } = await devicePage(t, { send: () => ack.promise });
    page.language = paused ? 'zh-CN' : 'en';
    page.textDraft = 'first';
    page.sendText();
    page.textDraft = 'later';
    if (paused) {
      page.foreground = false;
      page.syncVisibility();
    }
    ack.reject(new Error('host_restarted'));
    await tick(0);
    assert.equal(page.textDraft, 'later');
    if (paused) {
      assert.equal(calls.some(c => c[0] === 'toast'), false);
      page.foreground = true;
      page.syncVisibility();
      await tick(0);
    }
    page.syncVisibility();
    const notice = devicePreviewText(page.language).textUnconfirmed;
    assert.ok(notice);
    assert.deepEqual(calls.filter(c => c[0] === 'toast'), [['toast', notice]]);
  });
}

test('a late text refusal belongs to the original preview even after switching back', async t => {
  const ack = Promise.withResolvers();
  const { page, tick } = await devicePage(t, { send: () => ack.promise });
  page.textDraft = 'original';
  page.sendText();
  page.hostId = 'other';
  page.onHostChanged();
  assert.equal(page.textDraft, '');
  page.hostId = 'h';
  page.onHostChanged();
  await tick(0);
  page.textDraft = 'new draft';
  ack.reject(new HostCallError('restricted', 'Input refused'));
  await tick(0);
  assert.equal(page.textDraft, 'new draft');
});

test('losing input while typing returns the queued text once and preserves the end of a touch', async t => {
  const ack = Promise.withResolvers();
  const { page, calls, tick } = await devicePage(t, { send: () => ack.promise });
  const rest = 'b'.repeat(4096) + 'tail';
  page.textDraft = 'a'.repeat(4096) + rest;
  page.sendText();
  page.inputQueue.enqueue({ type: 'touch', phase: 'end', x: 0.5, y: 0.5, finger: 0 });
  page.textDraft = 'more';
  page.device.input = false;
  ack.resolve();
  await tick(0);
  assert.equal(page.textDraft, rest + 'more');
  assert.equal(calls.filter(c => c[0] === 'toast').length, 1);
  assert.deepEqual(calls.filter(c => c[0] === 'input').map(c => c.at(-1).type), ['text', 'touch']);
});

for (const paused of [false, true]) {
  test('device text keeps the unsent input before newer edits, paused=' + paused, async t => {
    const ack = Promise.withResolvers();
    const { page, calls, tick } = await devicePage(t, { send: () => ack.promise });
    page.language = paused ? 'zh-CN' : 'en';
    const input = 'a'.repeat(4096) + 'tail';
    page.textDraft = input;
    page.sendText();
    page.textDraft = 'later';
    if (paused) {
      page.foreground = false;
      page.syncVisibility();
    }
    ack.reject(new HostRequestNotStarted('unavailable'));
    await tick(0);
    assert.equal(page.textDraft, input + 'later');
    if (paused) {
      assert.equal(calls.some(c => c[0] === 'toast'), false);
      page.foreground = true;
      page.syncVisibility();
      await tick(0);
    }
    page.syncVisibility();
    assert.deepEqual(calls.filter(c => c[0] === 'toast'), [['toast', devicePreviewText(page.language).textNotSent]]);
    assert.equal(calls.filter(c => c[0] === 'input').length, 1);
  });
}
