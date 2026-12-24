import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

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
