import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanConfigValue,
  buildHomeProjectsForHost,
  buildHomeProjectsSnapshot,
  computeHomeProjectReorder,
  formatHostRouteDisplay,
  formatUnifiedHostConnection,
  HOME_BOTS_COLLAPSED_KEY,
  isBooleanOn,
  isValidNewFolderName,
  optionSpeed,
  smartSwitchComputerSelection,
  ultracodeOn,
  unifiedHostRouteCopy,
} from '../main/ets/index.ts';

function makeHost(id, name, overrides = {}) {
  return {
    id,
    name,
    platform: 'darwin',
    version: '0.2.0',
    connection: 'direct',
    latencyMs: 12,
    addresses: ['192.168.1.10'],
    activeSessions: 0,
    needsYouCount: 0,
    pairedAt: 1000,
    ...overrides,
  };
}

function makeProject(path, name, overrides = {}) {
  return {
    path,
    name,
    missing: false,
    lastOpenedAt: 1000,
    movable: true,
    isRepository: true,
    ...overrides,
  };
}

function makeNode(id, hostId, projectPath, overrides = {}) {
  return {
    id,
    kind: 'session',
    hostId,
    hostName: hostId,
    projectPath,
    scratch: projectPath === '',
    group: 'idle',
    needsYou: false,
    requests: 0,
    createdAt: 1000,
    updatedAt: 2000,
    children: [],
    ...overrides,
  };
}

test('formatUnifiedHostConnection uses Local network, Official relay · Region, and Update Yuyu Code to connect', () => {
  const caps = { hasOfficial: true, hasOwn: false, ownPinned: false, ownOrigin: null };
  const directEn = formatUnifiedHostConnection(makeHost('h1', 'Mac'), [], [], caps, 'en');
  assert.equal(directEn.kind, 'direct');
  assert.equal(directEn.badge, 'Local network');

  const directZh = formatUnifiedHostConnection(makeHost('h1', 'Mac'), [], [], caps, 'zh-CN');
  assert.equal(directZh.badge, '局域网');

  const relayHost = makeHost('h2', 'Studio', {
    connection: 'relay',
    relayRegion: 'Tokyo',
    relayIsOwn: false,
  });
  const relayEn = formatUnifiedHostConnection(relayHost, [], [], caps, 'en');
  assert.equal(relayEn.kind, 'official');
  assert.equal(relayEn.badge, 'Official relay · Tokyo');

  const relayZh = formatUnifiedHostConnection(relayHost, [], [], caps, 'zh-CN');
  assert.equal(relayZh.badge, '官方中继 · Tokyo');

  const updateHost = makeHost('h3', 'OldMac', {
    connection: 'offline',
    connectionReason: 'update_host',
  });
  assert.equal(formatUnifiedHostConnection(updateHost, [], [], caps, 'en').badge, 'Update Yuyu Code to connect');
  assert.equal(formatUnifiedHostConnection(updateHost, [], [], caps, 'zh-CN').badge, '更新鱼鱼 Code 以连接');
  assert.equal(unifiedHostRouteCopy('en').direct, 'Local network');
  assert.equal(HOME_BOTS_COLLAPSED_KEY, 'homeBotsCollapsed');
});

test('formatHostRouteDisplay labels known sponsored relay origins as sponsored', () => {
  const host = makeHost('sponsor-host', 'Studio', {
    connection: 'relay', relayOrigin: 'https://192.0.2.45:7443', relayRegion: 'Singapore Sponsor', relayIsOwn: false,
  });
  const sponsorRows = [{
    id: 'sponsor-sg', origin: host.relayOrigin, name: 'Singapore Sponsor', names: {}, state: 'active',
    pinned: true, rtt: 18, measured: true,
  }];
  const copy = {
    ...unifiedHostRouteCopy('en'),
    sponsorBadge: 'Sponsored node',
    sponsorRegionBadge: 'Sponsored · %s',
  };
  assert.equal(formatHostRouteDisplay(host, [], [], { hasOfficial: true, hasOwn: false, ownPinned: false, ownOrigin: null }, copy, sponsorRows).badge,
    'Sponsored · Singapore Sponsor');
  assert.equal(formatHostRouteDisplay({ ...host, relayRegion: '' }, [], [],
    { hasOfficial: true, hasOwn: false, ownPinned: false, ownOrigin: null }, copy, sponsorRows).badge,
    'Sponsored · Singapore Sponsor');
  assert.equal(formatHostRouteDisplay(host, [], [], { hasOfficial: true, hasOwn: false, ownPinned: false, ownOrigin: null },
    { ...copy, sponsorRegionBadge: 'Sponsored · %s' }, [
      { ...sponsorRows[0], name: '192.0.2.45', names: {} },
    ]).badge, 'Sponsored node');
});

test('buildHomeProjectsForHost and buildHomeProjectsSnapshot keep No project first, then pinned by pinnedProjectOrder, then unpinned', () => {
  const host = makeHost('h1', 'MacBook');
  const projects = [
    makeProject('/work/alpha', 'Alpha'),
    makeProject('/work/beta', 'Beta', { pinnedAt: 200 }),
    makeProject('/work/gamma', 'Gamma', { pinnedAt: 100 }),
    makeProject('/work/delta', 'Delta'),
    makeProject('/work/old', 'Old', { archivedAt: 500 }),
  ];
  const nodes = [
    makeNode('s-scratch', 'h1', '', { scratch: true }),
    makeNode('s-alpha', 'h1', '/work/alpha'),
    makeNode('s-beta', 'h1', '/work/beta'),
    makeNode('s-gamma', 'h1', '/work/gamma'),
    makeNode('s-delta', 'h1', '/work/delta'),
  ];

  const rows = buildHomeProjectsForHost(host, projects, nodes, ['/work/beta', '/work/gamma']);
  assert.deepEqual(
    rows.map((r) => r.project?.path ?? ':none'),
    [':none', '/work/beta', '/work/gamma', '/work/alpha', '/work/delta'],
  );

  // Without explicit pinnedProjectOrder, pinned projects fall back to pinnedAt ascending.
  const rowsByPinnedAt = buildHomeProjectsForHost(host, projects, nodes);
  assert.deepEqual(
    rowsByPinnedAt.map((r) => r.project?.path ?? ':none'),
    [':none', '/work/gamma', '/work/beta', '/work/alpha', '/work/delta'],
  );

  // Multi-host flat list moves pinned projects into top Pinned (pinnedAt asc) and keeps No project first in flatItems.
  const host2 = makeHost('h2', 'Linux');
  const projects2 = [
    makeProject('/srv/api', 'API', { pinnedAt: 150 }),
    makeProject('/srv/web', 'Web'),
  ];
  const nodes2 = [
    makeNode('s-api', 'h2', '/srv/api'),
    makeNode('s-web', 'h2', '/srv/web'),
  ];
  const snap = buildHomeProjectsSnapshot(
    [host, host2],
    { h1: projects, h2: projects2 },
    nodes.concat(nodes2),
    true,
    'flat',
    'custom',
    true,
    ['h2//srv/web', 'h1//work/alpha', 'h2//srv/api', 'h1//work/beta'],
    { h1: { pinnedProjectOrder: ['/work/beta', '/work/gamma'] } },
  );
  assert.deepEqual(
    snap.pinned.projects.map((p) => p.row.id),
    ['h1//work/gamma', 'h2//srv/api', 'h1//work/beta'],
  );
  assert.deepEqual(
    snap.flatItems.map((r) => r.id),
    [
      'h1/:none',
      'h2//srv/web',
      'h1//work/alpha',
      'h1//work/delta',
    ],
  );
  // By-computer keeps pinnedProjectOrder under the host's pinnedProjects band.
  const groupedSnap = buildHomeProjectsSnapshot(
    [host, host2],
    { h1: projects, h2: projects2 },
    nodes.concat(nodes2),
    true,
    'computer',
    'custom',
    true,
    [],
    { h1: { pinnedProjectOrder: ['/work/beta', '/work/gamma'] } },
  );
  const g1 = groupedSnap.groups.find((g) => g.host.id === 'h1');
  assert.deepEqual(
    g1.pinnedProjects.map((r) => r.project?.path),
    ['/work/beta', '/work/gamma'],
  );
});

test('computeHomeProjectReorder enforces No project fixed, pinned among pinned, unpinned among unpinned', () => {
  const host = makeHost('h1', 'MacBook');
  const projects = [
    makeProject('/p1', 'P1', { pinnedAt: 10 }),
    makeProject('/p2', 'P2', { pinnedAt: 20 }),
    makeProject('/u1', 'U1'),
    makeProject('/u2', 'U2'),
    makeProject('/u3', 'U3'),
  ];
  const nodes = [makeNode('s0', 'h1', '', { scratch: true })];
  const rows = buildHomeProjectsForHost(host, projects, nodes, ['/p1', '/p2']);
  // Order: [0]=:none, [1]=/p1(pin), [2]=/p2(pin), [3]=/u1, [4]=/u2, [5]=/u3

  // Cannot move No project
  assert.deepEqual(computeHomeProjectReorder(rows, 0, 2, true, []), { kind: 'noop' });

  // Moving pinned /p1 past unpinned clamps inside pinned band -> ['/p2', '/p1']
  assert.deepEqual(computeHomeProjectReorder(rows, 1, 5, true, []), {
    kind: 'pinned_order',
    hostId: 'h1',
    order: ['/p2', '/p1'],
  });

  // Moving unpinned /u3 above No project clamps inside unpinned band -> before /u1
  assert.deepEqual(computeHomeProjectReorder(rows, 5, 0, true, []), {
    kind: 'host_move',
    hostId: 'h1',
    projectPath: '/u3',
    beforePath: '/u1',
  });

  // Moving unpinned /u1 to end -> beforePath = null
  assert.deepEqual(computeHomeProjectReorder(rows, 3, 5, true, []), {
    kind: 'host_move',
    hostId: 'h1',
    projectPath: '/u1',
    beforePath: null,
  });

  // Flat mode keeps reorders local and clamped to band
  const flatMove = computeHomeProjectReorder(rows, 4, 0, false, []);
  assert.equal(flatMove.kind, 'flat_move');
  if (flatMove.kind === 'flat_move') {
    assert.deepEqual(flatMove.nextFlatOrder, ['h1/:none', 'h1//p1', 'h1//p2', 'h1//u2', 'h1//u1', 'h1//u3']);
  }
});

test('smartSwitchComputerSelection preserves project by path/name/basename and agent by id/harness', () => {
  const targetProjects = [
    makeProject('/Users/dev/kettu-ios', 'Kettu iOS'),
    makeProject('/Users/dev/backend', 'API Server'),
    makeProject('/Users/dev/archived', 'ArchivedApp', { archivedAt: 100 }),
  ];
  const targetAgents = [
    { id: 'claude~max', harnessId: 'claude' },
    { id: 'codex', harnessId: 'codex' },
  ];

  // Exact path + harness prefix match
  const r1 = smartSwitchComputerSelection({
    previousProjectPath: '/Users/dev/kettu-ios',
    previousProjectName: 'Kettu iOS',
    previousAgentId: 'claude~pro',
    targetProjects,
    targetAgents,
    defaultAgentId: 'codex',
  });
  assert.deepEqual(r1, {
    projectPath: '/Users/dev/kettu-ios',
    projectMissing: false,
    agentId: 'claude~max',
    agentMissing: false,
  });

  // Cross-OS folder basename match + missing agent falls back to default
  const r2 = smartSwitchComputerSelection({
    previousProjectPath: 'C:\\Projects\\backend',
    previousProjectName: 'Different Name',
    previousAgentId: 'gemini',
    targetProjects,
    targetAgents,
    defaultAgentId: 'codex',
  });
  assert.deepEqual(r2, {
    projectPath: '/Users/dev/backend',
    projectMissing: false,
    agentId: 'codex',
    agentMissing: true,
  });

  // Missing project clears to null with projectMissing=true; archived projects are skipped
  const r3 = smartSwitchComputerSelection({
    previousProjectPath: '/Users/dev/archived',
    previousProjectName: 'ArchivedApp',
    previousAgentId: 'codex',
    targetProjects,
    targetAgents,
    defaultAgentId: 'claude~max',
  });
  assert.deepEqual(r3, {
    projectPath: null,
    projectMissing: true,
    agentId: 'codex',
    agentMissing: false,
  });

  // No project stays No project without warning
  const r4 = smartSwitchComputerSelection({
    previousProjectPath: null,
    previousProjectName: '',
    previousAgentId: 'codex',
    targetProjects,
    targetAgents,
    defaultAgentId: 'codex',
  });
  assert.equal(r4.projectPath, null);
  assert.equal(r4.projectMissing, false);
});

test('isValidNewFolderName rejects empty, dot segments, and path separators', () => {
  assert.equal(isValidNewFolderName('my-project'), true);
  assert.equal(isValidNewFolderName('  docs 2026  '), true);
  assert.equal(isValidNewFolderName(''), false);
  assert.equal(isValidNewFolderName('   '), false);
  assert.equal(isValidNewFolderName('.'), false);
  assert.equal(isValidNewFolderName('..'), false);
  assert.equal(isValidNewFolderName('a..b'), true);
  assert.equal(isValidNewFolderName('v1.0..v1.1'), true);
  assert.equal(isValidNewFolderName('2026-01..2026-03'), true);
  assert.equal(isValidNewFolderName(' . . '), false);
  assert.equal(isValidNewFolderName('.notes 2'), true);
  assert.equal(isValidNewFolderName('a/b'), false);
  assert.equal(isValidNewFolderName('a\\b'), false);
  assert.equal(isValidNewFolderName('bad\u0000name'), false);
});

test('booleanConfigValue, isBooleanOn, ultracodeOn, and optionSpeed resolve inherited defaultValue', () => {
  const inheritedOn = {
    id: '__ultracode',
    category: 'other',
    name: 'Ultracode',
    type: 'boolean',
    value: 'default',
    defaultValue: true,
    choices: [],
  };
  const inheritedOff = { ...inheritedOn, defaultValue: false };
  const inheritedUnknown = { ...inheritedOn, defaultValue: null };
  const explicitOffOverDefaultOn = { ...inheritedOn, value: false };
  const fastInheritedOn = {
    id: 'fast',
    category: 'other',
    name: 'Fast mode',
    type: 'boolean',
    value: 'default',
    defaultValue: true,
    choices: [],
  };

  assert.equal(booleanConfigValue(inheritedOn), true);
  assert.equal(isBooleanOn(inheritedOn), true);
  assert.equal(ultracodeOn([inheritedOn]), true);

  assert.equal(booleanConfigValue(inheritedOff), false);
  assert.equal(isBooleanOn(inheritedOff), false);
  assert.equal(ultracodeOn([inheritedOff]), false);

  assert.equal(booleanConfigValue(inheritedUnknown), undefined);
  assert.equal(isBooleanOn(inheritedUnknown), false);
  assert.equal(ultracodeOn([inheritedUnknown]), false);

  assert.equal(booleanConfigValue(explicitOffOverDefaultOn), false);
  assert.equal(isBooleanOn(explicitOffOverDefaultOn), false);
  assert.equal(ultracodeOn([explicitOffOverDefaultOn]), false);

  assert.equal(optionSpeed(fastInheritedOn)?.label, 'Fast mode');
});
