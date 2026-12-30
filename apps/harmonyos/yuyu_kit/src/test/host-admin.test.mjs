import { parseCompactInput, compactSteps, compactLabel } from '../../../entry/src/main/ets/state/AgentSettingsModel.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  antigravityAutoCompactThreshold,
  appendLiveLoad,
  compactionLabelKey,
  compareSemver,
  computerUseShortcutDisplayText,
  computerUseShortcutKeys,
  detectComputerHostOS,
  detectHostFolderPlatform,
  DRIVES_SENTINEL,
  emptyHostUpdateTracker,
  fleetAutoConfirmAction,
  formatByteRate,
  formatDiskBytes,
  formatMemoryOf,
  formatRecordingElapsed,
  formatWatts,
  hostBatteryLevel,
  hostDebugSummaryPorts,
  hostDiskLevel,
  hostFolderCrumbs,
  hostFolderParent,
  hostFolderShortcuts,
  hostMemoryLevel,
  hostSupportsAgyAutoCompact,
  hostVerboseHoursLeft,
  isCloudflareToken,
  isHostVerboseActive,
  isMountedVolumePath,
  isOwnRelayAccessKey,
  isOwnRelayLoopbackHost,
  isOwnRelayOfficialHost,
  isValidComputerUseShortcut,
  groupPluginAllowances,
  listPluginPermissions,
  normalizeHostFolderForComparison,
  cloneNotificationChoices,
  isNotificationKindEnabled,
  offeredNotificationKinds,
  ownRelayKeyTail,
  ownRelayUrlProblem,
  parseInspectedPluginPlan,
  parseOwnRelayDiscoveryLink,
  parseOwnRelayLink,
  parsePluginPermission,
  pickPluginText,
  primaryPowerReading,
  resolveComputerUsePlatformDisplay,
  resolveComputerUseSupport,
  sanitizePowerLoad,
  summarizeFleetUpdates,
  trackerApplyStatus,
  trackerConnectionChanged,
  trackerReconcileAfterReconnect,
} from '../main/ets/index.ts';

test('ComputerUseState validates shortcuts, renders OS keycaps, and resolves platform & support', () => {
  assert.equal(isValidComputerUseShortcut(''), true);
  assert.equal(isValidComputerUseShortcut('Control+Alt+Command+.'), true);
  assert.equal(isValidComputerUseShortcut('Control+Alt+Shift+F12'), true);
  assert.equal(isValidComputerUseShortcut('Escape'), false);
  assert.equal(isValidComputerUseShortcut('Control+Control+A'), false);

  assert.deepEqual(computerUseShortcutKeys('Control+Alt+Command+.', 'macOS'), ['⌃', '⌥', '⌘', '.']);
  assert.equal(computerUseShortcutDisplayText('Control+Alt+Command+.', 'macOS'), '⌃⌥⌘.');
  assert.deepEqual(computerUseShortcutKeys('Control+Alt+Shift+.', 'windows'), ['Ctrl', 'Alt', 'Shift', '.']);
  assert.equal(computerUseShortcutDisplayText('Control+Alt+Shift+.', 'windows'), 'Ctrl+Alt+Shift+.');

  assert.equal(detectComputerHostOS('macOS 15'), 'macOS');
  assert.equal(detectComputerHostOS('Windows 11'), 'windows');
  assert.equal(detectComputerHostOS('Ubuntu Linux'), 'linux');

  assert.equal(resolveComputerUseSupport(false, undefined), 'loading');
  assert.equal(resolveComputerUseSupport(true, true), 'supported');
  assert.equal(resolveComputerUseSupport(true, false), 'unsupported');
  assert.equal(resolveComputerUseSupport(true, undefined), 'older');

  const macDisp = resolveComputerUsePlatformDisplay('macOS', {
    driver: true, accessibility: 'granted', screenRecording: 'denied',
  });
  assert.equal(macDisp.kind, 'macOS');
  assert.equal(macDisp.screenRecording, 'denied');

  const waylandDisp = resolveComputerUsePlatformDisplay('linux', {
    driver: true, sessionType: 'wayland', desktop: 'GNOME',
  });
  assert.equal(waylandDisp.kind, 'linux');
  assert.equal(waylandDisp.linuxKind, 'waylandGNOME');
});

test('HostLoadModels formats power/memory/disk, evaluates thresholds, and retains 1h history', () => {
  const power = sanitizePowerLoad(14.25, 8.1, -3, 'discharging');
  assert.equal(power.systemWatts, 14.25);
  assert.equal(power.batteryWatts, undefined);
  assert.deepEqual(primaryPowerReading(power), { kind: 'system', watts: 14.25 });
  assert.equal(formatWatts(14.24), '14.2 W');
  assert.equal(formatWatts(15.0), '15 W');
  assert.equal(formatDiskBytes(12_500_000_000), '12.5 GB');
  assert.equal(formatByteRate(2_000_000), '2 MB/s');
  assert.equal(formatMemoryOf({ used: 8 * 1024 ** 3, total: 16 * 1024 ** 3, state: 'plenty' }, false), '8 of 16 GB');
  assert.equal(hostMemoryLevel({ used: 1, total: 2, state: 'tight' }), 'warn');
  assert.equal(hostDiskLevel({ name: 'Macintosh HD', free: 1_500_000_000, total: 500_000_000_000 }), 'critical');
  assert.equal(hostBatteryLevel({ percent: 15, charging: false, onBattery: true }), 'warn');

  let state = appendLiveLoad(undefined, {
    at: 1000, cpu: { percent: 25, cores: 8 }, memory: { used: 4e9, total: 16e9, state: 'plenty' }, container: false,
  }, 1000);
  state = appendLiveLoad(state, {
    at: 4_000_000, cpu: { percent: 62, cores: 8 }, memory: { used: 8e9, total: 16e9, state: 'tight' }, container: false,
  }, 4_000_000);
  assert.equal(state.readings.length, 1);
  assert.equal(state.readings[0].cpu, 62);
});

test('HostUpdateTracker and FleetUpdateCoordinator track multi-host updates, restart, and unsaved guards', () => {
  assert.ok(compareSemver('0.1.51', '0.1.50') > 0);
  const readyStatus = {
    stateKind: 'ready',
    readyVersion: '0.1.51',
    current: '0.1.50',
    mode: 'install',
    readOnly: false,
    manual: false,
    moveFailed: false,
    githubUnreachable: false,
  };
  let t1 = trackerApplyStatus(emptyHostUpdateTracker(), readyStatus, 1000);
  // Restart across disconnect & reconnect with new version
  t1 = trackerApplyStatus(t1, { ...readyStatus, phase: 'restarting' }, 2000);
  t1 = trackerConnectionChanged(t1, false, 3000);
  assert.equal(t1.restartSession.sawDisconnect, true);
  t1 = trackerReconcileAfterReconnect(t1, '0.1.51', undefined, 8000);
  assert.equal(t1.completedUpdate.fromVersion, '0.1.50');
  assert.equal(t1.completedUpdate.toVersion, '0.1.51');

  // Unsaved files blocks fleet auto-confirmation!
  const confWithUnsaved = {
    requestId: 'r1',
    version: '0.1.51',
    initiator: { kind: 'remote', deviceId: 'dev-1' },
    busy: { sessions: 1, waitableSessions: 1, terminals: 0, unsavedFiles: 2 },
    choices: ['now', 'whenIdle', 'cancel'],
    requestedAt: 1000,
  };
  assert.equal(fleetAutoConfirmAction(confWithUnsaved, 'whenIdle', true), undefined);
  assert.equal(fleetAutoConfirmAction({
    ...confWithUnsaved,
    busy: { sessions: 1, waitableSessions: 1, terminals: 0, unsavedFiles: 0 },
  }, 'whenIdle', true), 'whenIdle');

  const summary = summarizeFleetUpdates([
    {
      id: 'h1', name: 'Studio', currentVersion: '0.1.50', isConnected: true,
      tracker: trackerApplyStatus(emptyHostUpdateTracker(), readyStatus),
      runningSessions: 0, inBatch: false, batchSkipped: false,
    },
    {
      id: 'h2', name: 'Air', currentVersion: '0.1.50', isConnected: false,
      tracker: emptyHostUpdateTracker(),
      runningSessions: 0, inBatch: false, batchSkipped: false,
    },
  ], false, 9000);
  assert.equal(summary.overallPhase, 'available');
  assert.equal(summary.triggerableCount, 1);
  assert.equal(summary.skippedHosts.length, 1);
  assert.equal(summary.skippedHosts[0].skipReason, 'offline');
});

test('HostFolderPath handles macOS /Volumes, Windows drives sentinel & UNC, Linux root, and breadcrumbs', () => {
  assert.equal(detectHostFolderPlatform('macOS'), 'macOS');
  assert.equal(detectHostFolderPlatform('Windows 11'), 'windows');
  assert.equal(detectHostFolderPlatform('Ubuntu Linux'), 'linux');
  assert.equal(isMountedVolumePath('/Volumes/SSD/Code', 'macOS'), true);
  assert.equal(isMountedVolumePath('/Users/a', 'macOS'), false);

  const winCrumbs = hostFolderCrumbs('D:\\Projects\\Kettu', 'windows', true);
  assert.deepEqual(winCrumbs.map(c => c.path), [DRIVES_SENTINEL, 'D:\\', 'D:\\Projects', 'D:\\Projects\\Kettu']);
  assert.equal(hostFolderParent('D:\\', 'windows', true), DRIVES_SENTINEL);
  assert.equal(hostFolderParent(DRIVES_SENTINEL, 'windows', true), undefined);

  const macShortcuts = hostFolderShortcuts('macOS', '/Users/me', '/Users/me', undefined, false);
  assert.deepEqual(macShortcuts.map(s => s.kind), ['home', 'volumes', 'root']);

  const winShortcuts = hostFolderShortcuts('windows', 'C:\\Users\\me', 'C:\\Users\\me', ['C:\\', 'D:\\'], true);
  assert.deepEqual(winShortcuts.map(s => s.kind), ['home', 'drives', 'drive', 'drive']);
  assert.equal(normalizeHostFolderForComparison('D:\\Code\\', 'windows'), 'd:\\code');
});

test('HostAdminModels validates diagnostics, own relay, cloudflare, plugins, compact, and notifications', () => {
  assert.equal(formatRecordingElapsed(1000, 66000), '01:05');
  assert.equal(formatRecordingElapsed(0, 3665000), '1:01:05');
  assert.equal(isHostVerboseActive(10000, 5000), true);
  assert.equal(hostVerboseHoursLeft(7200001, 1), 2);
  assert.deepEqual(hostDebugSummaryPorts({ cdpPort: 9222, inspectors: [9229, 9222] }), [9222, 9229]);

  assert.equal(ownRelayUrlProblem('https://relay.example.com'), undefined);
  assert.equal(ownRelayUrlProblem('https://user:pass@relay.example.com'), 'credentials');
  assert.equal(ownRelayUrlProblem('https://relay.example.com/sub'), 'path');
  assert.equal(ownRelayUrlProblem('ftp://relay.example.com'), 'scheme');
  assert.equal(isOwnRelayAccessKey('short'), false);
  assert.equal(isOwnRelayAccessKey('abcdefghijklmnop123456'), true);
  const parsedLink = parseOwnRelayLink('kettu://relay?url=https%3A%2F%2Fmy.relay.test%2F&pin=abc&key=secretkey12345678');
  assert.deepEqual(parsedLink, { url: 'https://my.relay.test', pin: 'abc', accessKey: 'secretkey12345678' });

  assert.equal(isCloudflareToken('valid_cf_token_123'), true);
  assert.equal(isCloudflareToken('bad token with spaces'), false);
  const percent = { unit: 'percent', min: 50, max: 75 };
  const window = { unit: 'window', min: 1, max: 2000000 };
  assert.equal(parseCompactInput(percent, '75%'), 75);
  assert.equal(parseCompactInput(percent, '272K'), undefined);
  assert.equal(parseCompactInput(window, '272k'), 272000);
  assert.equal(parseCompactInput(window, '1.5M'), 1500000);
  assert.equal(parseCompactInput(window, 'lots'), undefined);
  assert.deepEqual(compactSteps(percent), [50, 60, 70, 75]);
  assert.deepEqual(['percent', 'window', 'window'].map((unit, i) => compactLabel(unit, [85, 272000, 128001][i])), ['85%', '272K', '128K']);

  assert.equal(pickPluginText({ 'zh-CN': '中文', en: 'English' }, 'Own', 'zh-CN'), '中文');
  assert.equal(pickPluginText({ zh: '简称' }, 'Own', 'zh-CN'), '简称');
  const perms = listPluginPermissions(['sessions.start', 'network:*.github.com', 'prompt.attach']);
  assert.deepEqual(perms.map(p => p.risk), ['normal', 'caution', 'high']);
  assert.equal(perms[0].domain, 'github.com');
  assert.equal(perms[0].subdomains, true);

  const kinds = offeredNotificationKinds({
    permission: true, turnEnded: true, errors: true, routines: false, onlyAway: true, details: true,
    muted: [], tasks: true, updates: false,
  });
  assert.deepEqual(kinds, ['permission', 'turnEnded', 'errors', 'routines', 'tasks', 'updates']);
});

test('Own relay links validate keys, pins and connection origins', () => {
  const validKeyBody = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const validKey = `krk_${validKeyBody}`;
  const validPin = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

  assert.equal(isOwnRelayAccessKey(validKey), true);
  assert.equal(isOwnRelayAccessKey('krk_short'), false);
  assert.equal(isOwnRelayAccessKey('krk_not_valid_32_bytes_length_123456'), false);
  assert.equal(isOwnRelayAccessKey('a'.repeat(512)), true);
  assert.equal(isOwnRelayAccessKey('a'.repeat(513)), false);
  assert.equal(isOwnRelayAccessKey('contains space key 12345'), false);
  assert.equal(ownRelayKeyTail(validKey), 'AAAA');

  assert.equal(isOwnRelayLoopbackHost('localhost'), true);
  assert.equal(isOwnRelayLoopbackHost('127.0.0.1'), true);
  assert.equal(isOwnRelayLoopbackHost('[::1]'), true);
  assert.equal(isOwnRelayLoopbackHost('192.168.1.10'), false);
  assert.equal(isOwnRelayOfficialHost('https://relay.kettu.sh'), true);
  assert.equal(isOwnRelayOfficialHost('https://hk.relay.kettu.sh'), true);
  for (const host of ['code', 'yuyu-code-relay', 'yuyu-code-push', 'yuyu-code-download',
    'yuyu-code-app', 'yuyu-code-connectors']) {
    assert.equal(isOwnRelayOfficialHost('https://' + host + '.anzhiyu.com'), true);
  }
  assert.equal(isOwnRelayOfficialHost('https://kettu.page'), true);
  assert.equal(isOwnRelayOfficialHost('https://kettu.sh'), true);
  assert.equal(isOwnRelayOfficialHost('https://my-relay.example.com'), false);

  assert.deepEqual(
    parseOwnRelayLink(`https://relay.example.com:443/#key=${validKey}&pin=${validPin}`),
    { url: 'https://relay.example.com', accessKey: validKey, pin: validPin },
  );
  assert.deepEqual(
    parseOwnRelayLink(`https://relay.example.com:8443#key=${validKey}`),
    { url: 'https://relay.example.com:8443', accessKey: validKey },
  );
  assert.deepEqual(
    parseOwnRelayLink(`https://[2001:db8::5]:7443#key=${validKey}&pin=${validPin}`),
    { url: 'https://[2001:db8::5]:7443', accessKey: validKey, pin: validPin },
  );
  assert.deepEqual(
    parseOwnRelayLink(`http://127.0.0.1:8787#key=${validKey}`),
    { url: 'http://127.0.0.1:8787', accessKey: validKey },
  );
  assert.deepEqual(
    parseOwnRelayLink(`http://localhost:8787#key=${validKey}`),
    { url: 'http://localhost:8787', accessKey: validKey },
  );

  const rejected = [
    `http://relay.example.com#key=${validKey}`,
    `http://192.168.1.5:8787#key=${validKey}`,
    `https://relay.kettu.sh#key=${validKey}`,
    `https://hk.relay.kettu.sh#key=${validKey}`,
    `https://kettu.sh#key=${validKey}`,
    `https://relay.example.com/v1#key=${validKey}`,
    `https://relay.example.com?x=1#key=${validKey}`,
    `https://user:pass@relay.example.com#key=${validKey}`,
    `https://relay.example.com#pin=${validPin}`,
    `https://relay.example.com#key=krk_bad`,
    `https://relay.example.com#key=${validKey}&key=${validKey}`,
    `https://relay.example.com#key=${validKey}&pin=invalid-pin`,
    `http://localhost:8787#key=${validKey}&pin=${validPin}`,
    `kettu://relay?url=https%3A%2F%2Frelay.kettu.sh&key=${validKey}`,
  ];
  for (const link of rejected) {
    assert.equal(parseOwnRelayLink(link), undefined, `应当拒绝非法链接: ${link}`);
    assert.equal(parseOwnRelayDiscoveryLink(link), undefined, `发现解析应当拒绝: ${link}`);
  }

  assert.equal(
    parseOwnRelayDiscoveryLink('kettu://relay?url=https%3A%2F%2Fmy.relay.test%2F&pin=abc&key=secretkey12345678'),
    undefined,
  );
  assert.deepEqual(
    parseOwnRelayDiscoveryLink(`kettu://relay?url=https%3A%2F%2Fmy.relay.test%2F&pin=${validPin}&key=${validKey}`),
    { url: 'https://my.relay.test', accessKey: validKey, pin: validPin },
  );
});


test('parsePluginPermission classifies PERMISSION_TABLE, network:* and unknown names as high risk', () => {
  const normal = [
    'sessions.summary', 'system.notify', 'system.open', 'providers.read',
    'tools', 'workspace.read', 'usage.read', 'remote.hosts',
    'network:api.example.com', 'network:*.github.com',
  ];
  for (const raw of normal) {
    assert.equal(parsePluginPermission(raw).risk, 'normal', `expected normal for ${raw}`);
  }

  const caution = [
    'prompt.attach', 'requests.check', 'git.read', 'system.clipboard',
    'system.shortcuts', 'background', 'models.ask', 'plugins.call',
    'projects.paths', 'projects.add', 'artifacts',
  ];
  for (const raw of caution) {
    assert.equal(parsePluginPermission(raw).risk, 'caution', `expected caution for ${raw}`);
  }

  const high = [
    'sessions.content', 'sessions.start', 'sessions.control', 'prompt.rewrite',
    'requests.answer', 'requests.decide', 'files.read', 'files.write',
    'files.anywhere', 'process.run', 'native', 'terminal', 'git.write',
    'network:*', 'network.custom', 'network.listen', 'providers.register',
    'agents.register', 'extensions.register', 'memory', 'automation',
    'bots.bridge', 'bots.manage', 'settings.write', 'browser.control',
    'devices.control', 'computer.control', 'ssh', 'remote.stream',
    'remote.forward', 'kettu.connector', 'desktop.control',
    'network:', 'network:not-a-domain', 'future.unknown.permission',
  ];
  for (const raw of high) {
    assert.equal(parsePluginPermission(raw).risk, 'high', `expected high for ${raw}`);
  }
  assert.equal(parsePluginPermission('network:*').kind, 'network:*');
  assert.equal(parsePluginPermission('network:api.example.com').kind, 'network');
  assert.equal(parsePluginPermission('network:api.example.com').domain, 'api.example.com');
});

test('parseInspectedPluginPlan decodes allows and native programs and UI renders risk tiers without bullets', () => {
  const plan = parseInspectedPluginPlan({
    token: 'tok_risk',
    blocked: 'Requires desktop consent',
    program: { bar: null, own: { platform: 'darwin', arch: 'arm64', run: 'bin/helper', url: 'https://example.com/helper.tar.gz', sha256: 'abc', size: 10 }, build: null },
    contents: {
      name: 'risky-plugin',
      title: 'Risky Plugin',
      description: 'Desc',
      native: true,
      programs: { source: 'owner/repo', start: 'demand', headless: true, programs: [] },
      permissions: ['files.write', 'network:*', 'network:api.example.com'],
      allows: [
        { item: 'skill', name: 'deploy', kind: 'tool', what: 'Bash(rm -rf *)', high: true },
        { item: 'command', name: 'ship', kind: 'tool', what: 'Bash(rm -rf *)', high: false },
        { item: 'skill', name: 'info', kind: 'tool', what: 'Read', high: false },
      ],
    },
  });
  assert.ok(plan !== null);
  assert.equal(plan.blocked, 'Requires desktop consent');
  assert.equal(plan.native, true);
  assert.deepEqual(plan.nativePrograms, ['helper']);
  assert.equal(plan.nativeSource, 'owner/repo');
  const rows = groupPluginAllowances(plan.allows);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].high, true);
  assert.equal(rows[0].what, 'Bash(rm -rf *)');
  assert.deepEqual(rows[0].items, ['deploy', '/ship']);
  assert.equal(rows[1].high, false);

  const installSheet = readFileSync(
    new URL('../../../entry/src/main/ets/components/MarketplaceInstallSheet.ets', import.meta.url),
    'utf8',
  );
  assert.match(installSheet, /listPluginPermissions\(plan\.permissions\)/);
  assert.match(installSheet, /yuyuPluginHighRisk\(/);
  assert.match(installSheet, /groupPluginAllowances\(plan\.allows\)/);
  assert.match(installSheet, /plan\.nativePrograms/);
  assert.doesNotMatch(installSheet, /Text\(`• \$\{perm\}`\)/);

  const pluginPage = readFileSync(
    new URL('../../../entry/src/main/ets/pages/MarketplacePluginPage.ets', import.meta.url),
    'utf8',
  );
  assert.match(pluginPage, /listPluginPermissions\(p\.held\.permissions\)/);
  assert.match(pluginPage, /yuyuPluginHighRisk\(/);
  assert.doesNotMatch(pluginPage, /Text\(`• \$\{perm\.raw\}`\)/);

  const marketProto = readFileSync(
    new URL('../../../entry/src/main/ets/state/MarketplaceProtocol.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(marketProto, /platform:\s*2/);
  assert.doesNotMatch(marketProto, /['"]access['"]/);
});

test('platform permissions keep domain rules, stable risk order and conservative unknowns', () => {
  const raw = ['yuyu.jobs.submit', 'yuyu.files.pick', 'yuyu.pages', 'yuyu.library', 'yuyu.media.export',
    'yuyu.profiles.use', 'yuyu.sessions.attach', 'yuyu.future', 'network:*.example.org', 'network:bad'];
  assert.deepEqual(listPluginPermissions(raw).map(p => [p.raw, p.risk]), [
    ['yuyu.pages', 'normal'], ['network:*.example.org', 'normal'],
    ['yuyu.files.pick', 'caution'], ['yuyu.library', 'caution'], ['yuyu.media.export', 'caution'],
    ['yuyu.jobs.submit', 'high'], ['yuyu.profiles.use', 'high'], ['yuyu.sessions.attach', 'high'],
    ['yuyu.future', 'high'], ['network:bad', 'high'],
  ]);
});

test('MCP review shows every command and destination without remote paths or query strings', () => {
  const plan = parseInspectedPluginPlan({ token: 'review', contents: { name: 'files', servers: [
    { name: 'files', type: 'stdio', runs: 'node server.js --arg\u202e' },
    { name: 'docs', type: 'streamable-http', runs: 'https://Docs.example:8443/path?value=private' },
    { name: 'stream', type: 'sse', runs: 'https://stream.example/feed' },
  ] } });
  assert.deepEqual(plan.serverTargets, [
    { name: 'files', command: true, target: 'node server.js --arg[U+202E]' },
    { name: 'docs', command: false, target: 'docs.example:8443' },
    { name: 'stream', command: false, target: 'stream.example' },
  ]);
});

test('expiry follows plan limits even when turned off, but is absent on older computers', () => {
  const base = { muted: [], tasks: true, planLimits: true, updates: true };
  assert.equal(offeredNotificationKinds(cloneNotificationChoices(base)).includes('subscriptionExpiry'), false);
  for (const value of [false, true]) {
    const copy = cloneNotificationChoices({ ...base, subscriptionExpiry: value });
    assert.deepEqual(offeredNotificationKinds(copy).slice(-3), ['planLimits', 'subscriptionExpiry', 'updates']);
    assert.equal(isNotificationKindEnabled(copy, 'subscriptionExpiry'), value);
    assert.equal(isNotificationKindEnabled(copy, 'planLimits'), true);
  }
});

test('Antigravity auto-compact threshold defaults, version gate, and compaction label key', () => {
  assert.equal(antigravityAutoCompactThreshold(undefined), 85);
  assert.equal(antigravityAutoCompactThreshold({}), 85);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: {} } }), 85);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: false } } }), null);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 70 } } }), 70);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 10 } } }), 10);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 100 } } }), 100);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 9 } } }), 85);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 101 } } }), 85);
  assert.equal(antigravityAutoCompactThreshold({ agents: { antigravity: { autoCompactThreshold: 75.5 } } }), 85);

  // Version gate for 0.1.109+, 0.0.0 dev builds, unknown/non-semver, older versions, and field-present override.
  assert.equal(hostSupportsAgyAutoCompact('0.1.109'), true);
  assert.equal(hostSupportsAgyAutoCompact('v0.1.109'), true);
  assert.equal(hostSupportsAgyAutoCompact('0.1.110'), true);
  assert.equal(hostSupportsAgyAutoCompact('0.2.0'), true);
  assert.equal(hostSupportsAgyAutoCompact('1.0.0'), true);
  assert.equal(hostSupportsAgyAutoCompact('0.0.0'), true);
  assert.equal(hostSupportsAgyAutoCompact('0.0.0-dev'), true);
  assert.equal(hostSupportsAgyAutoCompact(undefined), true);
  assert.equal(hostSupportsAgyAutoCompact(''), true);
  assert.equal(hostSupportsAgyAutoCompact('0.1.108'), false);
  assert.equal(hostSupportsAgyAutoCompact('v0.1.108'), false);
  assert.equal(hostSupportsAgyAutoCompact('0.1.109-rc.1'), false);
  assert.equal(hostSupportsAgyAutoCompact('0.1.24'), false);
  assert.equal(hostSupportsAgyAutoCompact('0.0.99'), false);
  assert.equal(
    hostSupportsAgyAutoCompact('0.1.108', { agents: { antigravity: { autoCompactThreshold: false } } }),
    true,
  );
  assert.equal(
    hostSupportsAgyAutoCompact('0.1.108', { agents: { antigravity: { autoCompactThreshold: 80 } } }),
    true,
  );

  // Compaction label key selection across triggers and statuses.
  assert.equal(compactionLabelKey('in_progress', 'idle'), 'inProgressIdle');
  assert.equal(compactionLabelKey('completed', 'idle'), 'completedIdle');
  assert.equal(compactionLabelKey('failed', 'idle'), 'failedIdle');
  assert.equal(compactionLabelKey('cancelled', 'idle'), 'cancelledIdle');
  assert.equal(compactionLabelKey('in_progress', 'threshold'), 'inProgressThreshold');
  assert.equal(compactionLabelKey('completed', 'threshold'), 'completedThreshold');
  assert.equal(compactionLabelKey('failed', 'threshold'), 'failedThreshold');
  assert.equal(compactionLabelKey('cancelled', 'threshold'), 'cancelledThreshold');
  assert.equal(compactionLabelKey('completed', 'user'), 'completedByUser');
  assert.equal(compactionLabelKey('in_progress', 'user'), 'inProgress');
  assert.equal(compactionLabelKey('failed', 'user'), 'failed');
  assert.equal(compactionLabelKey('cancelled', 'user'), 'cancelled');
  assert.equal(compactionLabelKey('completed', undefined), 'completed');
  assert.equal(compactionLabelKey('completed', 'future_trigger'), 'completed');
  assert.equal(compactionLabelKey('in_progress', 'future_trigger'), 'inProgress');
});
