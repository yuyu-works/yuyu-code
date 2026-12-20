import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBeforeYouInstallFacts,
  buildInstalledSummary,
  hasRiskToolTags,
  preselectSafeChangedTools,
} from '../main/ets/index.ts';

import {
  buildMcpNoticeParams,
  buildMcpStopInstanceParams,
} from '../../../entry/src/main/ets/state/McpProtocol.ts';

import {
  buildArtifactDeleteParams,
} from '../../../entry/src/main/ets/state/ArtifactsProtocol.ts';

import {
  buildRoutineRunsParams,
} from '../../../entry/src/main/ets/state/RoutineProtocol.ts';

import {
  addUsageParts,
} from '../../../entry/src/main/ets/components/UsageStats.ts';

import {
  partsTotal,
} from '../../../entry/src/main/ets/state/UsageTypes.ts';

import {
  offlineCachedPage,
} from '../../../entry/src/main/ets/state/UsageFeed.ts';

import {
  UsageCalendar,
} from '../../../entry/src/main/ets/state/UsageCalendar.ts';

test('hasRiskToolTags and preselectSafeChangedTools preselect only safe added/changed tools', () => {
  assert.equal(hasRiskToolTags([]), false);
  assert.equal(hasRiskToolTags(['read-only']), false);
  assert.equal(hasRiskToolTags(['idempotent', 'Read-Only']), false);
  assert.equal(hasRiskToolTags(['changes']), true);
  assert.equal(hasRiskToolTags(['deletes']), true);
  assert.equal(hasRiskToolTags(['read-only', 'destructive']), true);
  assert.equal(hasRiskToolTags(['write']), true);

  const diffs = [
    { name: 'list_issues', kind: 'added' },
    { name: 'search_code', kind: 'changed' },
    { name: 'create_issue', kind: 'added' },
    { name: 'delete_repo', kind: 'added' },
    { name: 'old_tool', kind: 'removed' },
    { name: 'untagged_query', kind: 'added' },
  ];
  const tagsByTool = {
    list_issues: ['read-only'],
    search_code: ['read-only'],
    create_issue: ['changes'],
    delete_repo: ['deletes'],
    old_tool: ['read-only'],
    untagged_query: [],
  };

  const selected = preselectSafeChangedTools(diffs, tagsByTool);
  assert.deepEqual(selected, ['list_issues', 'search_code', 'untagged_query']);
});

test('buildBeforeYouInstallFacts emits skill tool chips and host-clear remote MCP copy', () => {
  const skillItem = {
    id: 'frontend-design',
    kind: 'skill',
    source: 'skills-catalog',
    name: 'Frontend Design',
    description: 'Design high-craft interfaces',
    publisher: 'Kettu',
    slug: 'frontend-design',
    official: true,
    trust: 'official',
    version: '1.0.0',
    installs: null,
    updatedAt: '',
    visibility: 'public',
    iconDataUrl: null,
    locales: {},
    steps: [],
    waits: [],
    addsSummary: [],
    platformHint: null,
    actionVerb: 'install',
    installed: false,
    repositoryUrl: null,
    websiteUrl: null,
    license: null,
    allowedTools: ['read_file', 'write_file', 'browser_navigate'],
    runsHint: null,
  };
  const skillFacts = buildBeforeYouInstallFacts(skillItem, null, null, null, 'MacBook Pro', 'en');
  const toolsFact = skillFacts.find((f) => f.id === 'tools');
  assert.ok(toolsFact);
  assert.equal(toolsFact.title, 'Uses agent tools');
  assert.deepEqual(toolsFact.chips, ['read_file', 'write_file', 'browser_navigate']);

  const mcpItem = {
    id: 'figma',
    kind: 'mcp',
    source: 'mcp-registry',
    name: 'Figma',
    description: 'Inspect Figma frames',
    publisher: 'Figma',
    slug: 'figma',
    official: true,
    trust: 'official',
    version: '1.2.0',
    installs: null,
    updatedAt: '',
    visibility: 'public',
    iconDataUrl: null,
    locales: {},
    steps: [],
    waits: [],
    addsSummary: [],
    platformHint: null,
    actionVerb: 'connect',
    installed: false,
    repositoryUrl: null,
    websiteUrl: 'https://www.figma.com',
    license: null,
    allowedTools: [],
    runsHint: 'https://mcp.figma.com/mcp',
    specType: 'http',
    oauthFlow: 'browser',
    specRaw: { type: 'http', url: 'https://mcp.figma.com/mcp', oauth: { flow: 'browser' } },
  };
  const mcpFacts = buildBeforeYouInstallFacts(mcpItem, null, null, null, 'MacBook Pro', 'en');
  const authFact = mcpFacts.find((f) => f.id === 'oauth_browser');
  const remoteFact = mcpFacts.find((f) => f.id === 'remote');
  assert.ok(authFact);
  assert.equal(authFact.title, 'You sign in to Figma on MacBook Pro');
  assert.match(authFact.subtitle, /figma\.com opens in the browser there\./);
  assert.ok(remoteFact);
  assert.equal(remoteFact.title, 'Nothing runs on your computer');
  assert.equal(remoteFact.subtitle, 'Agents reach Figma through Yuyu Code, at figma.com.');
});

test('buildInstalledSummary formats Sign-in expired, singular/plural tool changes, and held plugin updates', () => {
  const summary = buildInstalledSummary({
    settings: {
      marketplace: {
        mcp: [
          { id: 'github', name: 'github', title: 'GitHub', on: true, spec: { type: 'http', url: 'https://api.github.com' } },
          { id: 'postgres', name: 'postgres', title: 'Postgres', on: true, spec: { type: 'stdio', command: 'npx' } },
          { id: 'linear-mcp', name: 'linear', title: 'Linear MCP', on: true, spec: { type: 'http', url: 'https://mcp.linear.app' } },
        ],
      },
    },
    connections: {
      github: { state: 'needs-reconnect' },
    },
    mcpToolChanges: [
      { serverId: 'postgres', added: ['query_explain'], changed: [] },
      { serverId: 'linear-mcp', added: ['a', 'b'], changed: ['c'] },
    ],
    plugins: [
      {
        id: 'linear',
        title: 'Linear',
        enabled: true,
        held: { version: '1.3.0', permissions: ['network:api.linear.app'] },
      },
    ],
  });

  const byId = new Map(summary.items.map((it) => [it.id, it]));
  assert.equal(byId.get('github')?.attentionReason, 'Sign-in expired');
  assert.equal(byId.get('postgres')?.attentionReason, '1 tool changed');
  assert.equal(byId.get('linear-mcp')?.attentionReason, '3 tools changed');
  assert.equal(byId.get('linear')?.attentionReason, 'Update needs approval');
});

test('MCP, Artifacts, and Routines wire param builders match desktop RPC schemas', () => {
  assert.deepEqual(buildMcpNoticeParams('notice-42'), { id: 'notice-42' });
  assert.deepEqual(buildMcpStopInstanceParams('inst-7', 'srv-9'), { serverId: 'srv-9', instance: 'inst-7' });
  assert.deepEqual(buildMcpStopInstanceParams('inst-7'), { id: 'inst-7' });

  assert.deepEqual(buildArtifactDeleteParams('art-1'), { id: 'art-1' });
  assert.deepEqual(buildArtifactDeleteParams('art-1', true), { id: 'art-1', permanently: true });

  assert.deepEqual(buildRoutineRunsParams('rtn-1'), { id: 'rtn-1' });
  assert.deepEqual(buildRoutineRunsParams('rtn-1', 1733990400123.75), {
    id: 'rtn-1',
    before: 1733990400123,
  });
});

test('Usage 64-bit safe accumulation and offline cache slicing avoid overflow and NaN', () => {
  const sum = {
    input: 2_500_000_000,
    output: 1_800_000_000,
    cacheRead: 3_000_000_000,
    cacheWrite: 0,
    reasoning: 0,
    cost: 12.5,
    requests: 80,
    turns: 100,
    unpricedTokens: 0,
    cacheSaved: 1.5,
  };
  addUsageParts(sum, {
    input: 2_000_000_000,
    output: Number.NaN,
    cacheRead: Number.POSITIVE_INFINITY,
    cacheWrite: 500_000_000,
    reasoning: -10,
    cost: Number.NaN,
    requests: 20,
    turns: 50,
    unpricedTokens: 2,
    cacheSaved: Number.POSITIVE_INFINITY,
  });
  assert.equal(sum.input, 4_500_000_000);
  assert.equal(sum.output, 1_800_000_000);
  assert.equal(sum.cacheRead, 3_000_000_000);
  assert.equal(sum.cacheWrite, 500_000_000);
  assert.equal(sum.reasoning, 0);
  assert.equal(partsTotal(sum), 9_800_000_000);
  assert.equal(sum.cost, 12.5);
  assert.equal(sum.requests, 100);
  assert.equal(sum.turns, 150);
  assert.equal(sum.unpricedTokens, 2);
  assert.equal(sum.cacheSaved, 1.5);

  const cal = new UsageCalendar(0, 'UTC');
  const today = cal.day(Date.UTC(2026, 11, 10, 12, 0, 0));
  const firstDay = cal.add(-29, today);
  const starts = cal.dayStarts({ from: firstDay, to: cal.add(1, today) });
  const cached = {
    calendar: cal,
    today,
    starts,
    range: { from: firstDay, to: cal.add(1, today) },
    summary: {
      days: [
        { day: cal.add(-6, today), agentId: 'claude', parts: sum },
        { day: today, agentId: 'claude', parts: sum },
      ],
      clock: [],
      models: [],
      projects: [],
      sources: {},
      first: firstDay,
      agents: ['claude'],
      pricesAsOf: '2026-12-10',
    },
    hours: null,
    clock: [],
    scope: 'all',
  };
  // Offline fallback: switching to 1-day with null hours falls back cleanly to 7d inside cached bounds
  const sliced = offlineCachedPage(cached, { kind: 'days', days: 1 });
  assert.equal(sliced.range.to, cal.add(1, today));
  assert.equal(sliced.range.from, cal.add(-6, today));
  assert.equal(sliced.hours, null);
});
