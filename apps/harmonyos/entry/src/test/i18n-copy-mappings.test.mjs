import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  buildBeforeYouInstallFacts,
  buildConversationExportMarkdown,
  buildInstalledSummary,
  formatThemeFileError,
  formatThemeLoadFailure,
  pullRequestStateLabel,
} from '@yuyu/kit';
import * as kit from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { parseInstalledPlugin } from '../main/ets/state/HostAdminProtocol.ts';
import { batchPlugin, marketBatchUpdates } from '../main/ets/state/MarketplaceProtocol.ts';
import { marketUpdateResult, yuyuPluginUpdateOnComputer } from '../main/ets/yuyu/YuyuMarketText.ts';
import { parseBotRoutines } from '../main/ets/state/BotProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parsePluginViewContent } from '../main/ets/state/PluginPanelProtocol.ts';
import { parseHostConfigSyncState } from '../main/ets/state/RemoteFilesSyncProtocol.ts';
import { parseGenUiEntry } from '../main/ets/state/RequestProtocol.ts';
import { swarmRemoveMemberPrompt, swarmSwitchModelPrompt } from '../main/ets/state/SwarmProtocol.ts';
import {
  formatMarketplaceThemeErrorCode,
  formatThemeInstallError,
  parseThemeInstallResponse,
} from '../main/ets/state/ThemesProtocol.ts';
import {
  formatBotRoutineScheduleText,
  formatNoticeEntryText,
  formatRpcFailure,
  formatSharingFailure,
  localizeTurnFailedTitle,
  marketHoldReasonLabel,
  mcpBackupReasonLabel,
  mcpBackupSummaryText,
  modelRequestStatusLabel,
  resolvePermissionOptionLabel,
  resolvePlanOptionLabel,
  rpcFailureWords,
  sharingErrorWords,
  sharingFailureCodeText,
} from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

function readEts(relPath) {
  return readFileSync(new URL(`../main/ets/${relPath}`, import.meta.url), 'utf8');
}

/** Extracts top-level `key: 'value'` pairs from an `EN` or `ZH` string table declaration. */
function extractTableEntries(source, declName) {
  const startRe = new RegExp(`(?:export\\s+)?const\\s+${declName}\\b[^=]*=\\s*\\{`);
  const match = startRe.exec(source);
  assert.ok(match, `Missing ${declName}`);
  let i = match.index + match[0].length - 1;
  let depth = 0;
  let end = source.length;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl < 0 ? source.length : nl + 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
    i++;
  }
  const body = source.slice(match.index + match[0].length, end);
  const out = new Map();
  const propRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(['"])((?:\\.|(?!\2)[^\\])*)\2/g;
  let prop;
  while ((prop = propRe.exec(body)) !== null) {
    out.set(prop[1], prop[3]);
  }
  return out;
}

test('H-01: buildBeforeYouInstallFacts localizes theme pre-install facts in zh-CN and en', () => {
  const item = {
    id: 'theme-nord',
    kind: 'theme',
    slug: 'nord',
    name: 'Nord',
    description: 'Arctic palette',
    publisher: 'yuyu-works',
    handle: 'yuyu-works',
    verified: true,
    installs: 120,
    version: '1.0.0',
    tags: [],
    allowedTools: [],
    locales: {},
    themeSummary: {
      modes: ['dark'],
      css: true,
      contrastLight: 0,
      contrastDark: 2,
    },
  };

  const zhFacts = buildBeforeYouInstallFacts(item, null, null, null, 'Mac Studio', 'zh-CN');
  assert.equal(zhFacts.length, 4);
  for (const fact of zhFacts) {
    assert.match(fact.title, /[\u4e00-\u9fff]/, `expected Chinese title for ${fact.id}: ${fact.title}`);
    assert.match(fact.subtitle, /[\u4e00-\u9fff]/, `expected Chinese subtitle for ${fact.id}: ${fact.subtitle}`);
  }
  assert.ok(zhFacts[0].subtitle.includes('Mac Studio'));
  assert.ok(zhFacts[1].title.includes('深色'));
  assert.ok(zhFacts[2].title.includes('CSS'));
  assert.ok(zhFacts[3].title.includes('2'));

  const enFacts = buildBeforeYouInstallFacts(item, null, null, null, 'Mac Studio', 'en');
  assert.equal(enFacts[0].title, 'Appearance choice stays on this device');
  assert.equal(enFacts[1].title, 'Dark only');
  assert.equal(enFacts[2].title, 'Includes custom CSS (desktop only)');
  assert.equal(enFacts[3].title, '2 low-contrast pairs');
});

test('installed search keeps nested plugin names and shows the same review requirement as details', () => {
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
    ...kit, marketBatchUpdates, yuyuPluginUpdateOnComputer, yuyuUiCopy: () => ({ attentionUpdateNeedsApproval: 'Review' }),
    marketplaceStrings: () => ({ installedStatusUpdateAvailable: 'Update' }),
  });
  const plugins = [
    { id: 'full', contents: { name: 'Full' }, held: { contents: {}, updateToken: 'A' } },
    { id: 'phone', title: 'Phone', contents: { name: 'old' }, held: { updateToken: 'B' } },
    { id: 'nested', contents: { title: 'Title', name: 'Name' }, availableUpdate: null },
    { id: 'both', name: 'Both', held: {}, availableUpdate: { revision: 'r2' } },
    { id: 'auto', name: 'Auto', held: null, availableUpdate: { revision: 'r2', version: '2' } },
  ];
  const summary = buildInstalledSummary({ plugins: { plugins } });
  const find = (id) => summary.items.find((item) => item.id === id);
  assert.deepEqual(plugins.map(({ id }) => find(id)?.name), ['Full', 'Phone', 'Title', 'Both', 'Auto']);
  const page = Object.assign(Object.create(SearchMarketplace.struct.prototype), {
    installedState: () => 'ready', effectiveHostId: () => 'host', installedSummary: summary,
    store: { hostPlugins: () => plugins.map(parseInstalledPlugin) },
  });
  for (const language of ['en', 'zh-CN']) {
    page.strings = { language };
    assert.equal(page.attentionTagText(find('full')), yuyuPluginUpdateOnComputer(language));
    assert.equal(page.installedStatusLabel(find('full')), yuyuPluginUpdateOnComputer(language));
    assert.equal(page.attentionTagText(find('phone')), 'Review');
    assert.equal(page.installedStatusLabel(find('phone')), 'Update');
    assert.deepEqual(page.updatableItems().map((item) => item.id), ['auto']);
    assert.equal(find('auto').needsAttention, false);
    assert.equal(find('auto').updateVersion, '2');
  }
  // A held offer in the displayed list cannot join a batch through a newer cache.
  plugins.find((p) => p.id === 'both').held = null;
  plugins.find((p) => p.id === 'auto').availableUpdate = { revision: 'r3' };
  assert.deepEqual(page.updatableItems(), []);
});

test('Update All rechecks each available plugin before sending it', async () => {
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
    ...kit, batchPlugin, marketBatchUpdates, marketUpdateResult, marketplaceStrings: () => ({}),
  });
  const plugins = ['first', 'second', 'third'].map((id) => ({
    id, name: id, availableUpdate: { revision: 'r2', version: null },
  }));
  let cache = plugins.map(parseInstalledPlugin);
  const applied = [];
  const page = Object.assign(Object.create(SearchMarketplace.struct.prototype), {
    installedState: () => 'ready', installedSummary: buildInstalledSummary({ plugins }), effectiveHostId: () => 'host',
    loadInstalled: async () => {}, strings: { language: 'en' },
    store: {
      hostPlugins: () => cache,
      verifyPluginBatch: async () => undefined,
      applyHostPluginUpdate: async (host, plugin) => {
        applied.push([host, plugin.id]);
        cache = cache.map((p) => p.id === plugin.id ? { ...p, revision: 'r2', availableUpdate: undefined } : p.id === 'second'
          ? parseInstalledPlugin({ ...p, held: { revision: 'r2', updateToken: 'review' } }) : p);
      },
      showToast: (_text, _icon, _action, kind) => assert.notEqual(kind, 'alert'),
    },
  });
  assert.deepEqual(page.updatableItems().map((item) => item.id), ['first', 'second', 'third']);
  cache[2] = parseInstalledPlugin({ ...plugins[2], held: { revision: 'r2' } });
  await page.runUpdateAll();
  assert.deepEqual(applied, [['host', 'first']]);
});

test('H-02: buildInstalledSummary emits structured attentionKind for all 8 installed warnings', () => {
  const summary = buildInstalledSummary({
    settings: {
      marketplace: {
        mcp: [
          { id: 'auth-mcp', name: 'auth-mcp', title: 'Auth MCP', on: true, spec: { type: 'http', url: 'https://a.test' } },
          { id: 'err-mcp', name: 'err-mcp', title: 'Err MCP', on: true, spec: { type: 'http', url: 'https://b.test' } },
          { id: 'custom-err', name: 'custom-err', title: 'Custom Err', on: true, spec: { type: 'http', url: 'https://c.test' } },
          { id: 'changed-mcp', name: 'changed-mcp', title: 'Changed MCP', on: true, spec: { type: 'stdio', command: 'npx' } },
        ],
      },
    },
    connections: {
      'auth-mcp': { state: 'needs-reconnect' },
      'err-mcp': { state: 'error' },
      'custom-err': { state: 'error', message: 'TLS handshake failed' },
    },
    mcpToolChanges: [
      { serverId: 'changed-mcp', added: ['t1'], changed: ['t2'] },
    ],
    mcpDiscovery: {
      servers: [{ id: 'ext-1', name: 'Ext Server', sources: [{ app: 'Cursor' }] }],
    },
    plugins: [
      { id: 'plg-disabled', title: 'Disabled Plugin', enabled: true, scriptState: 'disabled' },
      { id: 'plg-setup', title: 'Setup Plugin', enabled: true, contents: { settings: [{ key: 'apiKey', type: 'secret', required: true }] } },
      { id: 'plg-held', title: 'Held Plugin', enabled: true, held: { version: '2.0.0' } },
    ],
    workflows: [
      { id: 'wf-1', name: 'Unapproved WF', enabled: true, approved: false },
    ],
  });

  const byId = new Map(summary.items.map((it) => [it.id, it]));
  assert.equal(byId.get('auth-mcp')?.attentionKind, 'sign_in_expired');
  assert.equal(byId.get('err-mcp')?.attentionKind, 'connection_error');
  assert.equal(byId.get('custom-err')?.attentionKind, undefined);
  assert.equal(byId.get('custom-err')?.attentionReason, 'TLS handshake failed');
  assert.equal(byId.get('changed-mcp')?.attentionKind, 'tools_changed');
  assert.equal(byId.get('changed-mcp')?.changedToolsCount, 2);
  assert.equal(byId.get('found-mcp:ext-1')?.attentionKind, 'found_elsewhere');
  assert.equal(byId.get('plg-disabled')?.attentionKind, 'script_disabled');
  assert.equal(byId.get('plg-setup')?.attentionKind, 'needs_setup');
  assert.equal(byId.get('plg-held')?.attentionKind, 'update_needs_approval');
  assert.equal(byId.get('wf-1')?.attentionKind, 'needs_approval');

  const searchPage = readEts('pages/SearchMarketplace.ets');
  assert.match(searchPage, /private attentionTagText\(item: MarketplaceInstalledItem\): string/);
  assert.match(searchPage, /case 'sign_in_expired': return yc\.attentionSignInExpired;/);
  assert.match(searchPage, /case 'needs_approval': return yc\.attentionNeedsApproval;/);
  assert.match(searchPage, /formatThemeInstallError\(res, this\.strings\.language/);
  assert.match(searchPage, /rpcFailureWords\(err, this\.strings\.language/);

  const itemPage = readEts('pages/MarketplaceItemPage.ets');
  assert.match(itemPage, /formatThemeInstallError\(res, this\.lang/);
  assert.match(itemPage, /rpcFailureWords\(err, this\.lang/);
});

test('H-03, H-04, H-05, H-07, H-08, H-24: pages and components avoid hardcoded English literals', () => {
  const searchPage = readEts('pages/SearchMarketplace.ets');
  assert.ok(!searchPage.includes("title: 'Yuyu Code'"));
  assert.match(searchPage, /themeBuiltinName/);

  const themesView = readEts('components/MarketplaceThemesView.ets');
  assert.ok(!themesView.includes("Text('Yuyu Code')"));
  assert.ok(!themesView.includes("?? 'Plugin'"));
  assert.ok(!themesView.includes("'Could not import theme.'"));
  assert.match(themesView, /formatThemeLoadFailure\(entry\.failure, this\.lang\)/);
  assert.match(themesView, /formatThemeInstallError\(/);

  const addSheets = readEts('components/MarketplaceAddSheets.ets');
  assert.ok(!addSheets.includes("Text('GitHub URL')"));
  assert.ok(!addSheets.includes("Text('Yuyu Code MCP')"));
  assert.ok(!addSheets.includes("title: 'Yuyu Code'"));
  assert.ok(!addSheets.includes('`Commands: '));
  assert.ok(!addSheets.includes('`Roles: '));

  const pluginPage = readEts('pages/MarketplacePluginPage.ets');
  assert.ok(!pluginPage.includes('`Commands ('));
  assert.ok(!pluginPage.includes('`Roles ('));
  assert.ok(!pluginPage.includes('`Skills: '));
  assert.ok(!pluginPage.includes('`Workflows: '));
  assert.ok(!pluginPage.includes('`MCP servers: '));

  const runStatus = readEts('components/RunStatusLine.ets');
  assert.match(runStatus, /sessionStrings\(this\.language\)\.tokensSuffix/);

  const changesPage = readEts('components/ChangesPage.ets');
  assert.match(changesPage, /pullRequestStateLabel\(this\.pr\.state, this\.language\)/);
  assert.match(changesPage, /yuyuUiCopy\(this\.language\)\.prChecksCompact/);

  const gitSheets = readEts('components/GitSheets.ets');
  assert.ok(!gitSheets.includes('this.pr.state.toUpperCase()'));
  assert.match(gitSheets, /pullRequestStateLabel\(this\.pr\.state, this\.language\)/);

  const panelSheets = readEts('components/SessionPanelSheets.ets');
  assert.ok(!panelSheets.includes("Text('Tokens')"));
  assert.ok(!panelSheets.includes("|| 'Model'"));
  assert.match(panelSheets, /modelRequestStatusLabel\(req\.status, this\.strings\.language\)/);
  assert.match(panelSheets, /yuyuUiCopy\(this\.strings\.language\)\.tokensInputShort/);
  assert.match(panelSheets, /yuyuUiCopy\(this\.strings\.language\)\.tokensOutputShort/);
  assert.match(gitSheets, /yuyuUiCopy\(this\.language\)\.prChecksSummary/);

  const botAddRes = readEts('components/BotAddResourceSheet.ets');
  assert.ok(!botAddRes.includes("Text('PROD')"));
  assert.match(botAddRes, /sshSessionStrings\(this\.lang\)\.prodBadge/);

  const botChan = readEts('components/BotChannelConfigSheet.ets');
  assert.ok(!botChan.includes("placeholder: 'e.g. yuyu-works/yuyu-code'"));
  assert.match(botChan, /yuyuUiCopy\(this\.lang\)\.scopePlaceholder/);

  const hostGen = readEts('pages/HostGeneralSettingsPage.ets');
  assert.match(hostGen, /hostAdminStrings\(this\.strings\.language\)\.generalIdleRule/);
  assert.match(hostGen, /\.replace\('\{out\}'[\s\S]*?\.replace\('\{in\}'/);
  assert.equal((readEts('theme/HostAdminStrings.ets').match(/generalIdleRule: '[^'\n]*\{out\}[^'\n]*\{in\}/g) ?? []).length, 2);

  const providersPage = readEts('pages/ModelProvidersPage.ets');
  assert.ok(!providersPage.includes("|| 'Ctx'"));
  assert.match(providersPage, /yuyuUiCopy\(this\.lang\)\.providerContextShort/);

  const mcpTerm = readEts('components/McpTerminalSheet.ets');
  assert.ok(!mcpTerm.includes('servers`)'));
  assert.match(mcpTerm, /mcpBackupSummaryText\(b\.reason, b\.servers, this\.lang\)/);

  const artSheets = readEts('components/ArtifactSheets.ets');
  assert.ok(!artSheets.includes('`Version ${v.version}`'));
  assert.match(artSheets, /yuyuUiCopy\(this\.language\)\.versionNumber/);
  assert.match(readEts('yuyu/share/SharePageText.ts'), /sharingErrorWords\(/);

  const sharingPage = readEts('pages/HostSharingSettingsPage.ets');
  assert.ok(!sharingPage.includes('err instanceof Error ? err.message'));
  assert.match(sharingPage, /sharingErrorWords\(/);

  const welcome = readEts('pages/WelcomeView.ets');
  assert.ok(!welcome.includes("placeholder: 'K7M9-P4X2 / https://code.anzhiyu.com/pair#...'"));
  assert.match(welcome, /this\.strings\.pairLinkPlaceholder/);

  const deviceViewer = readEts('pages/DeviceViewerPage.ets');
  assert.ok(!deviceViewer.includes("?? 'Mac'"));
  assert.match(deviceViewer, /this\.copy\(\)\.computerTitle/);

  const homeTabs = readEts('pages/HomeSessionsTab.ets');
  assert.ok(!homeTabs.includes("?? 'Plan'"));
  assert.match(homeTabs, /yuyuUiCopy\(this\.lang\(\)\)\.planFallback/);

  const nativeViewers = readEts('components/ArtifactNativeViewers.ets');
  assert.ok(!nativeViewers.includes("?? 'Image'"));
  assert.match(nativeViewers, /yuyuUiCopy\(this\.language\)\.imageFallback/);

  const accessCards = readEts('components/AccessRequestCards.ets');
  assert.ok(!accessCards.includes("'Agent'"));
  const sysCards = readEts('components/SystemRequestCards.ets');
  assert.ok(!sysCards.includes("'Agent'"));
  const approvalCard = readEts('components/ApprovalCard.ets');
  assert.ok(!approvalCard.includes("'Agent'"));
  assert.match(approvalCard, /yuyuUiCopy\(this\.strings\.language\)\.agentFallback/);

  const planCard = readEts('components/PlanApprovalCard.ets');
  assert.match(planCard, /planOptionLabel\(opt, this\.strings\.language\)/);
  const reqDock = readEts('components/RequestDock.ets');
  assert.match(reqDock, /planOptionLabel\(opt, this\.lang\)/);
});

test('H-06: parseBotRoutines preserves structured schedule and formatBotRoutineScheduleText localizes it', () => {
  const routines = parseBotRoutines({
    routines: [
      { id: 'r1', name: 'Hourly', prompt: 'p', enabled: true, trigger: { schedule: { every: 'hours', hours: 2 } } },
      { id: 'r2', name: 'Daily', prompt: 'p', enabled: true, trigger: { schedule: { every: 'day', hour: 9, minute: 5 } } },
      { id: 'r3', name: 'Weekdays', prompt: 'p', enabled: true, trigger: { schedule: { every: 'weekdays', hour: 9, minute: 0 } } },
      { id: 'r4', name: 'Weekly', prompt: 'p', enabled: true, trigger: { schedule: { every: 'week', hour: 18, minute: 30 } } },
      { id: 'r5', name: 'Monthly', prompt: 'p', enabled: true, trigger: { schedule: { every: 'month', hour: 8, minute: 0 } } },
      { id: 'r6', name: 'Custom', prompt: 'p', enabled: true, trigger: { schedule: { every: 'cron_custom' } } },
    ],
  }, 'host-1');

  assert.equal(routines.length, 6);
  const fmt = (r, lang) => formatBotRoutineScheduleText(
    r.schedule?.every,
    r.schedule?.hours,
    r.schedule?.hour,
    r.schedule?.minute,
    r.scheduleSummary,
    lang,
  );
  assert.equal(fmt(routines[0], 'en'), 'Every 2h');
  assert.equal(fmt(routines[0], 'zh-CN'), '每 2 小时');
  assert.equal(fmt(routines[1], 'en'), 'Daily 09:05');
  assert.equal(fmt(routines[1], 'zh-CN'), '每天 09:05');
  assert.equal(fmt(routines[2], 'en'), 'Weekdays 09:00');
  assert.equal(fmt(routines[2], 'zh-CN'), '工作日 09:00');
  assert.equal(fmt(routines[3], 'en'), 'Weekly 18:30');
  assert.equal(fmt(routines[3], 'zh-CN'), '每周 18:30');
  assert.equal(fmt(routines[4], 'en'), 'Monthly 08:00');
  assert.equal(fmt(routines[4], 'zh-CN'), '每月 08:00');
  assert.equal(fmt(routines[5], 'zh-CN'), 'cron_custom');
});

test('H-08: protocol parsers omit hardcoded English fallbacks and SessionMenuModel localizes Assistant', () => {
  const syncState = parseHostConfigSyncState({
    handoff: { requestId: 'h1', sasCode: '123456' },
  });
  assert.equal(syncState.handoff?.peerDeviceName, '');

  const genUi = parseGenUiEntry({ id: 'g1', mode: 'spec', interaction: 'blocking', status: 'waiting' });
  assert.equal(genUi?.title, '');

  const formView = parsePluginViewContent({ kind: 'form', fields: [] });
  assert.equal(formView?.kind, 'form');
  assert.equal(formView?.submit.label, '');

  const entries = [
    { id: 'u1', kind: 'user', createdAt: 1, text: 'Hello' },
    { id: 'a1', kind: 'assistant', createdAt: 2, text: 'Hi' },
  ];
  const zhExport = buildConversationExportMarkdown('测试', '', '', '', entries, 'zh-CN');
  assert.ok(zhExport.content.includes('## 助手'));
  assert.ok(!zhExport.content.includes('## Assistant'));
  const enExport = buildConversationExportMarkdown('Test', '', '', '', entries, 'en');
  assert.ok(enExport.content.includes('## Assistant'));
});

test('H-09: theme file errors, load failures, and marketplace theme install errors localize in zh-CN and en', () => {
  const fileCodes = [
    { code: 'too-large' },
    { code: 'file-too-large', file: 'bg.png' },
    { code: 'not-json', file: 'theme.json', line: 4 },
    { code: 'not-theme' },
    { code: 'not-package' },
    { code: 'newer-format' },
    { code: 'reserved-name' },
    { code: 'missing-variant', variant: 'dark' },
    { code: 'invalid-color', path: 'dark.colors.bg' },
    { code: 'invalid-field', path: 'name' },
    { code: 'unsafe-path', file: '../x' },
    { code: 'disallowed-file', file: 'a.exe' },
    { code: 'invalid-font', file: 'f.woff2' },
    { code: 'invalid-asset', file: 'a.png' },
    { code: 'unsafe-svg', file: 'a.svg' },
    { code: 'missing-asset', asset: 'bg.png' },
    { code: 'unknown-code' },
  ];
  for (const err of fileCodes) {
    const zh = formatThemeFileError(err, 'zh-CN');
    const en = formatThemeFileError(err, 'en');
    assert.match(zh, /[\u4e00-\u9fff]/, `missing Chinese for ${err.code}: ${zh}`);
    assert.ok(en.length > 0);
    assert.notEqual(zh, en);
  }

  for (const failure of [
    { code: 'missing' },
    { code: 'unreadable' },
    { code: 'invalid' },
  ]) {
    const zh = formatThemeLoadFailure(failure, 'zh-CN');
    const en = formatThemeLoadFailure(failure, 'en');
    assert.match(zh, /[\u4e00-\u9fff]/);
    assert.notEqual(zh, en);
  }

  for (const code of ['unreachable', 'mismatch', 'cloud-off', 'not-found', 'taken-down', 'signed-out', 'unreadable', 'other-code']) {
    const zh = formatMarketplaceThemeErrorCode(code, 'zh-CN');
    const en = formatMarketplaceThemeErrorCode(code, 'en');
    assert.match(zh, /[\u4e00-\u9fff]/, `missing Chinese for ${code}: ${zh}`);
    assert.notEqual(zh, en);
  }

  const parsed = parseThemeInstallResponse({ status: 'failed', error: { code: 'signed-out' } });
  assert.equal(parsed.marketplaceErrorCode, 'signed-out');
  assert.match(formatThemeInstallError(parsed, 'zh-CN'), /登录鱼鱼 Code/);
  assert.match(formatThemeInstallError(parsed, 'en'), /Sign in to Yuyu Code/);
});

test('H-11: Swarm coordinator prefill prompts localize by language', () => {
  const enSwitch = swarmSwitchModelPrompt('ui', 'en');
  const zhSwitch = swarmSwitchModelPrompt('ui', 'zh-CN');
  assert.ok(enSwitch.includes('@ui'));
  assert.match(zhSwitch, /@ui/);
  assert.match(zhSwitch, /[\u4e00-\u9fff]/);

  const enRemove = swarmRemoveMemberPrompt('ui', 'en');
  const zhRemove = swarmRemoveMemberPrompt('ui', 'zh-CN');
  assert.ok(enRemove.includes('@ui'));
  assert.match(zhRemove, /@ui/);
  assert.match(zhRemove, /[\u4e00-\u9fff]/);

  const dmPage = readEts('pages/SwarmMemberDMPage.ets');
  assert.match(dmPage, /swarmSwitchModelPrompt\(this\.member\.name, this\.language\)/);
  assert.match(dmPage, /swarmRemoveMemberPrompt\(this\.member\.name, this\.language\)/);
});

test('H-12 & H-14: string tables have translated ZH copy, key parity, and aligned {name} placeholder', () => {
  const tables = [
    ['MarketplaceStrings.ets', 'EN', 'ZH'],
    ['WorkflowStrings.ets', 'EN_WORKFLOW', 'ZH_WORKFLOW'],
    ['ProjectStrings.ets', 'EN_PROJECT_STRINGS', 'ZH_PROJECT_STRINGS'],
    ['BotStrings.ets', 'EN_BOT_STRINGS', 'ZH_BOT_STRINGS'],
    ['RoutineStrings.ets', 'EN_ROUTINE', 'ZH_ROUTINE'],
    ['SshSessionStrings.ets', 'EN', 'ZH'],
    ['BotV2Strings.ets', 'EN_BOT_V2', 'ZH_BOT_V2'],
    ['Strings.ets', 'EN_STRINGS', 'ZH_STRINGS'],
    ['SessionStrings.ets', 'EN', 'ZH'],
    ['GitFilesStrings.ets', 'EN', 'ZH'],
    ['ArtifactStrings.ets', 'EN', 'ZH'],
    ['HostAdminStrings.ets', 'EN', 'ZH'],
    ['ProvidersThemesStrings.ets', 'EN', 'ZH'],
    ['OverviewStrings.ets', 'OVERVIEW_EN', 'OVERVIEW_ZH'],
    ['RequestStrings.ets', 'EN', 'ZH'],
    ['WorkbenchSwarmStrings.ets', 'EN', 'ZH'],
  ];

  const byFile = new Map();
  for (const [file, enName, zhName] of tables) {
    const src = readEts(`theme/${file}`);
    const en = extractTableEntries(src, enName);
    const zh = extractTableEntries(src, zhName);
    assert.deepEqual([...en.keys()].sort(), [...zh.keys()].sort(), `key mismatch in ${file}`);
    byFile.set(file, { en, zh });
  }

  const mktZh = byFile.get('MarketplaceStrings.ets').zh;
  assert.equal(mktZh.get('pageTitle'), '市场');
  assert.equal(mktZh.get('searchDiscoverPlaceholder'), '搜索市场');
  assert.equal(mktZh.get('catSkills'), '技能');
  assert.equal(mktZh.get('catWorkflows'), '工作流');
  assert.equal(mktZh.get('importAllSkillsGroup'), '技能');
  assert.match(mktZh.get('addFolderPathPlaceholder'), /[\u4e00-\u9fff]/);
  assert.match(mktZh.get('youEditHandlePlaceholder'), /[\u4e00-\u9fff]/);

  assert.equal(byFile.get('WorkflowStrings.ets').zh.get('worktreeChipNew'), '新工作树');
  assert.equal(byFile.get('ProjectStrings.ets').zh.get('worktreesTitle'), '工作树');
  assert.equal(byFile.get('ProjectStrings.ets').zh.get('agentFilter'), '智能体');
  assert.equal(byFile.get('BotStrings.ets').zh.get('agentLabel'), '智能体');
  assert.equal(byFile.get('RoutineStrings.ets').zh.get('fieldAgent'), '智能体');
  assert.equal(byFile.get('SshSessionStrings.ets').zh.get('prodBadge'), '生产');

  const botV2Zh = byFile.get('BotV2Strings.ets').zh;
  assert.equal(botV2Zh.get('handlePlaceholder'), '代号');
  assert.match(botV2Zh.get('folderPathPlaceholder'), /[\u4e00-\u9fff]/);
  // H-14: {name} placeholder must be present in both EN and ZH roleDeliveryFooter.
  assert.ok(byFile.get('BotV2Strings.ets').en.get('roleDeliveryFooter').includes('{name}'));
  assert.ok(botV2Zh.get('roleDeliveryFooter').includes('{name}'));

  const strZh = byFile.get('Strings.ets').zh;
  assert.equal(strZh.get('ovModeInbox'), '收件箱');
  assert.equal(strZh.get('ovModeFlow'), '流程');
  assert.equal(strZh.get('ovModeTimeline'), '时间线');

  // Verify all 21 zh-CN overrides are registered in tools/yuyu/harmonyos-strings.mjs OWN_BY_KEY
  // so upstream syncs preserve them, and Yuyu-only UI copy lives in YuyuUiCopy.ts (outside TABLES).
  const brandScript = readFileSync(
    new URL('../../../../../tools/yuyu/harmonyos-strings.mjs', import.meta.url),
    'utf8',
  );
  const expectedOwnKeys = [
    'entry/src/main/ets/theme/BotStrings.ets:zh:agentLabel',
    'entry/src/main/ets/theme/BotV2Strings.ets:zh:handlePlaceholder',
    'entry/src/main/ets/theme/BotV2Strings.ets:zh:roleDeliveryFooter',
    'entry/src/main/ets/theme/BotV2Strings.ets:zh:folderPathPlaceholder',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:pageTitle',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:searchDiscoverPlaceholder',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:catSkills',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:catWorkflows',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:addFolderPathPlaceholder',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:importAllSubtitle',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:importAllSkillsGroup',
    'entry/src/main/ets/theme/MarketplaceStrings.ets:zh:youEditHandlePlaceholder',
    'entry/src/main/ets/theme/ProjectStrings.ets:zh:worktreesTitle',
    'entry/src/main/ets/theme/ProjectStrings.ets:zh:agentFilter',
    'entry/src/main/ets/theme/ProjectStrings.ets:zh:allAgentsCount',
    'entry/src/main/ets/theme/RoutineStrings.ets:zh:fieldAgent',
    'entry/src/main/ets/theme/SshSessionStrings.ets:zh:prodBadge',
    'entry/src/main/ets/theme/Strings.ets:zh:ovModeInbox',
    'entry/src/main/ets/theme/Strings.ets:zh:ovModeFlow',
    'entry/src/main/ets/theme/Strings.ets:zh:ovModeTimeline',
    'entry/src/main/ets/theme/WorkflowStrings.ets:zh:worktreeChipNew',
  ];
  for (const ownKey of expectedOwnKeys) {
    assert.ok(brandScript.includes(ownKey), `missing OWN_BY_KEY entry for ${ownKey}`);
  }

  const enOwn = yuyuUiCopy('en');
  const zhOwn = yuyuUiCopy('zh-CN');
  assert.deepEqual(Object.keys(enOwn).sort(), Object.keys(zhOwn).sort());
  assert.equal(Object.keys(enOwn).length, 111);
  for (const key of Object.keys(enOwn)) {
    const enVal = enOwn[key];
    const zhVal = zhOwn[key];
    assert.ok(enVal.length > 0 && zhVal.length > 0, `empty YuyuUiCopy value for ${key}`);
    const enTokens = [...enVal.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((m) => m[0]).sort();
    const zhTokens = [...zhVal.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((m) => m[0]).sort();
    assert.deepEqual(zhTokens, enTokens, `placeholder mismatch in YuyuUiCopy.${key}`);
    assert.match(zhVal, /[\u4e00-\u9fff]/, `missing Chinese characters in YuyuUiCopy.${key}: ${zhVal}`);
  }
});

test('S-02: LiveSessions preserves notice metadata and turn_failed title re-localizes cleanly', () => {
  const wire = new LiveSessions('h1', 'Studio Mac');
  const req = wire.snapshotSession('sess-1');
  const update = wire.receive({
    type: 'response',
    id: req.id,
    result: {
      seq: 1,
      session: { id: 'sess-1', title: 'Test', status: 'ready', agentId: 'claude-code' },
      entries: [
        {
          id: 'n1',
          kind: 'notice',
          createdAt: 100,
          severity: 'error',
          cause: 'turn_failed',
          title: 'The turn failed',
          description: 'Upstream 502',
        },
        {
          id: 'n2',
          kind: 'notice',
          createdAt: 101,
          severity: 'error',
          after: 'u1',
          title: '本轮对话失败',
        },
      ],
    },
  });
  const entries = update?.thread?.entries ?? [];
  const n1 = entries.find((e) => e.id === 'n1');
  const n2 = entries.find((e) => e.id === 'n2');
  assert.equal(n1?.noticeCause, 'turn_failed');
  assert.equal(n1?.noticeTitle, 'The turn failed');
  assert.equal(n1?.noticeDescription, 'Upstream 502');
  assert.equal(n2?.noticeAfter, 'u1');

  assert.equal(
    formatNoticeEntryText(n1.noticeTitle, n1.noticeDescription, n1.severity, n1.noticeCause, n1.noticeAfter, n1.text, 'zh-CN'),
    '本轮对话失败\nUpstream 502',
  );
  assert.equal(
    formatNoticeEntryText(n2.noticeTitle, n2.noticeDescription, n2.severity, n2.noticeCause, n2.noticeAfter, n2.text, 'en'),
    'The turn failed',
  );
  // Custom error title or non-error notice must stay untouched.
  assert.equal(
    localizeTurnFailedTitle('Custom error', 'error', 'turn_failed', undefined, 'zh-CN'),
    'Custom error',
  );
  assert.equal(
    localizeTurnFailedTitle('The turn failed', 'info', 'turn_failed', undefined, 'zh-CN'),
    'The turn failed',
  );
});

test('S-05: fixed permission option IDs localize in zh-CN/en while dynamic & unknown labels pass through', () => {
  const cases = [
    ['__kettu_allow_bot_mcp__', 'allow_always', 'Always allow for this Bot', 'Always allow for this Bot', '对此 Bot 始终允许'],
    ['allow_for_session', 'allow_always', 'Allow for this session', 'Always allow in this session', '本会话始终允许'],
    ['allow_permissions_session', 'allow_always', 'Allow for this session', 'Always allow in this session', '本会话始终允许'],
    ['allow_permissions_turn', 'allow_once', 'Allow for this turn', 'Allow for this turn', '这一轮内都允许'],
    ['decline', 'reject_once', 'Deny, and keep going', 'Deny, and keep going', '拒绝，并继续'],
    ['cancel', 'reject_once', 'Deny, and say what to do instead', 'Deny, and say what to do instead', '拒绝，并说明该怎么做'],
    ['dismiss', 'reject_once', 'Dismiss without answering', 'Dismiss without answering', '不作回答，直接关闭'],
    ['reject_permissions', 'reject_once', 'Deny', 'Deny, and keep going', '拒绝，并继续'],
    ['exit-plan-auto', 'allow_always', 'Auto', 'Auto', '自动'],
    ['exit-plan-accept-edits', 'allow_always', 'Accept edits', 'Accept edits', '接受编辑'],
    ['exit-plan-default', 'allow_once', 'Default', 'Default', '默认'],
    ['reject_always', 'reject_always', 'Always deny', 'Always deny', '始终拒绝'],
  ];
  for (const [id, kind, raw, expectedEn, expectedZh] of cases) {
    assert.equal(resolvePermissionOptionLabel(id, kind, raw, 'en'), expectedEn, `EN failed for ${id}`);
    assert.equal(resolvePermissionOptionLabel(id, kind, raw, 'zh-CN'), expectedZh, `ZH failed for ${id}`);
  }
  // Genuine cancelled kind takes precedence over cancel optionId.
  assert.equal(resolvePermissionOptionLabel('cancel', 'cancelled', 'Cancel', 'en'), 'Cancel');
  assert.equal(resolvePermissionOptionLabel('cancel', 'cancelled', 'Cancel', 'zh-CN'), '取消');
  // Dynamic allow_always and reject_always rule options preserve host text.
  assert.equal(
    resolvePermissionOptionLabel('accept_execpolicy_amendment', 'allow_always', 'Always allow `git status`', 'zh-CN'),
    'Always allow `git status`',
  );
  assert.equal(
    resolvePermissionOptionLabel('apply_network_policy_amendment:0', 'allow_always', 'Always allow api.example.com', 'zh-CN'),
    'Always allow api.example.com',
  );
  assert.equal(
    resolvePermissionOptionLabel('allow-with-updates', 'allow_always', 'Allow and remember directory', 'zh-CN'),
    'Allow and remember directory',
  );
  assert.equal(
    resolvePermissionOptionLabel('apply_network_policy_amendment:0', 'reject_always', 'Always block api.example.com', 'zh-CN'),
    'Always block api.example.com',
  );
  assert.equal(
    resolvePermissionOptionLabel('future_custom_id', 'future_kind', 'Custom Option', 'zh-CN'),
    'Custom Option',
  );
  // Plan mode picker only maps known exit-plan-* IDs and preserves custom plan choices.
  assert.equal(resolvePlanOptionLabel('exit-plan-auto', 'Auto', 'zh-CN'), '自动');
  assert.equal(resolvePlanOptionLabel('exit-plan-accept-edits', 'Accept edits', 'zh-CN'), '接受编辑');
  assert.equal(resolvePlanOptionLabel('exit-plan-default', 'Default', 'zh-CN'), '默认');
  assert.equal(resolvePlanOptionLabel('custom-plan-mode', 'Review before edits', 'zh-CN'), 'Review before edits');
});

test('S-09: PR states, model request statuses, and MCP backup reasons localize with raw fallback', () => {
  assert.equal(pullRequestStateLabel('merged', 'zh-CN'), '已合并');
  assert.equal(pullRequestStateLabel('closed', 'zh-CN'), '已关闭');
  assert.equal(pullRequestStateLabel('open', 'zh-CN'), '开放');

  assert.equal(modelRequestStatusLabel('done', 'zh-CN'), '已完成');
  assert.equal(modelRequestStatusLabel('completed', 'zh-CN'), '已完成');
  assert.equal(modelRequestStatusLabel('streaming', 'zh-CN'), '运行中');
  assert.equal(modelRequestStatusLabel('failed', 'zh-CN'), '失败');
  assert.equal(modelRequestStatusLabel('cancelled', 'zh-CN'), '已取消');
  assert.equal(modelRequestStatusLabel('custom_state', 'zh-CN'), 'custom_state');

  assert.equal(mcpBackupReasonLabel('takeover', 'zh-CN'), '打开之前');
  assert.equal(mcpBackupReasonLabel('update', 'zh-CN'), '更新之前');
  assert.equal(mcpBackupReasonLabel('apply', 'zh-CN'), '处理改动之前');
  assert.equal(mcpBackupReasonLabel('restore', 'zh-CN'), '恢复之前');
  assert.equal(mcpBackupReasonLabel('off', 'zh-CN'), '关闭之前');
  assert.equal(mcpBackupReasonLabel('manual_note', 'zh-CN'), 'manual_note');
  assert.equal(mcpBackupSummaryText('update', 3, 'zh-CN'), '更新之前 · 3 个服务器');
  assert.equal(mcpBackupSummaryText('update', 1, 'en'), 'Before an update · 1 server');
  assert.equal(mcpBackupSummaryText('update', 3, 'en'), 'Before an update · 3 servers');
});

test('S-10: marketHoldReasonLabel maps all 5 holdReason codes and keeps unknown values verbatim', () => {
  for (const code of ['native_review', 'script_review', 'permission_review', 'scan_review', 'scan_error']) {
    const zh = marketHoldReasonLabel(code, 'zh-CN');
    const en = marketHoldReasonLabel(code, 'en');
    assert.match(zh, /[\u4e00-\u9fff]/, `expected Chinese for ${code}`);
    assert.notEqual(zh, code);
    assert.notEqual(en, code);
  }
  assert.equal(marketHoldReasonLabel('Automated review', 'zh-CN'), 'Automated review');
  assert.equal(marketHoldReasonLabel('future_reason', 'en'), 'future_reason');
});

test('S-11: Page Sharing failure mapper covers all 17 codes + failed with Yuyu Code branding and raw fallback', () => {
  const codes = [
    'network',
    'signed_out',
    'other_account',
    'storage_full',
    'page_too_large',
    'taken_down',
    'sharing_suspended',
    'sharing_disabled',
    'unsupported_file',
    'rate_limited',
    'not_found',
    'invalid_token',
    'no_subdomain',
    'worker_limit',
    'no_account',
    'encryption',
    'unavailable',
    'failed',
  ];
  for (const code of codes) {
    const zh = sharingFailureCodeText(code, 'zh-CN');
    const en = sharingFailureCodeText(code, 'en');
    assert.ok(zh !== null && /[\u4e00-\u9fff]/.test(zh), `missing Chinese for ${code}`);
    assert.ok(en !== null && en.length > 0, `missing English for ${code}`);
    assert.ok(!/kettu/i.test(zh), `unexpected upstream name in ZH for ${code}: ${zh}`);
    assert.ok(!/kettu/i.test(en), `unexpected upstream name in EN for ${code}: ${en}`);
  }
  assert.equal(sharingFailureCodeText('unknown_future_code', 'zh-CN'), null);
  assert.equal(
    formatSharingFailure('unknown_future_code', 'Server detail', 'zh-CN'),
    'Server detail',
  );
  assert.equal(
    formatSharingFailure('unknown_future_code', undefined, 'zh-CN', '连接失败'),
    '连接失败',
  );
  assert.equal(
    formatSharingFailure('unknown_future_code', undefined, 'zh-CN'),
    'unknown_future_code',
  );
  const hostErr = new HostCallError('sharing_failed', 'Raw English', 'storage_full');
  assert.match(sharingErrorWords(hostErr, 'zh-CN'), /云端存储已满/);
  assert.match(sharingErrorWords(hostErr, 'en'), /cloud storage is full/);
});

test('S-12: rpcFailureWords maps known RPC codes and keeps custom server messages verbatim', () => {
  assert.match(rpcFailureWords(new Error('offline'), 'zh-CN', undefined, 'Studio Mac'), /未连接到 Studio Mac/);
  assert.match(rpcFailureWords(new Error('Host is offline'), 'zh-CN'), /电脑已离线/);
  assert.match(rpcFailureWords(new Error('offline'), 'en', undefined, 'Studio Mac'), /Studio Mac isn't connected/);
  assert.match(formatRpcFailure('host_restarted', undefined, '', 'zh-CN', undefined, 'Studio Mac'), /连接已断开/);
  for (const message of ['host_restarted', 'transport']) {
    assert.match(rpcFailureWords(new Error(message), 'zh-CN', undefined, 'Studio Mac'), /与 Studio Mac 的连接已断开/);
    assert.match(rpcFailureWords(new Error(message), 'en'), /connection dropped/);
  }
  assert.match(rpcFailureWords(new Error('Request cancelled'), 'zh-CN'), /请求已取消/);
  assert.match(rpcFailureWords(new Error('Request cancelled'), 'en'), /was cancelled\. Try again/);
  assert.match(rpcFailureWords(new Error('Request timed out'), 'zh-CN'), /请求超时/);
  assert.match(rpcFailureWords(new Error('Request timed out'), 'en'), /The request timed out/);
  assert.match(formatRpcFailure('timeout', undefined, '', 'zh-CN'), /超时/);
  assert.match(formatRpcFailure('unknown_method', undefined, '', 'zh-CN', undefined, 'Studio Mac'), /暂不支持/);
  assert.match(formatRpcFailure('busy', undefined, 'busy', 'zh-CN'), /正忙/);
  assert.match(formatRpcFailure('invalid_message', undefined, '', 'zh-CN'), /无法解析/);
  assert.match(
    rpcFailureWords(new HostCallError('internal', 'Host request failed'), 'zh-CN', '保存失败'),
    /保存失败/,
  );
  assert.equal(
    rpcFailureWords(new HostCallError('internal', 'Host request failed', 'some_reason'), 'zh-CN', '保存失败'),
    '保存失败',
  );
  // Unknown / custom server messages pass through unchanged.
  assert.equal(
    rpcFailureWords(new HostCallError('validation', 'Branch already exists'), 'zh-CN', '保存失败'),
    'Branch already exists',
  );
});


test('S-05b: scoped allow_always labels keep raw scope and reveal hidden characters while generic labels localize', () => {
  assert.equal(
    resolvePermissionOptionLabel('always', 'allow_always', 'Always allow *', 'zh-CN'),
    'Always allow *',
  );
  assert.equal(
    resolvePermissionOptionLabel('allow_server', 'allow_always', 'Allow entire server', 'zh-CN'),
    'Allow entire server',
  );
  assert.equal(
    resolvePermissionOptionLabel('always', 'allow_always', 'Always allow *', 'en'),
    'Always allow *',
  );
  // Generic wording without hidden characters still localizes cleanly.
  assert.equal(resolvePermissionOptionLabel('always', 'allow_always', 'Always allow', 'zh-CN'), '始终允许');
  assert.equal(resolvePermissionOptionLabel('always', 'allow_always', 'Allow always', 'zh-CN'), '始终允许');
  assert.equal(resolvePermissionOptionLabel('always', 'allow_always', 'Always allow', 'en'), 'Always allow');
  assert.equal(resolvePermissionOptionLabel('always', 'allow_always', '', 'zh-CN'), '始终允许');
  // Hidden characters are surfaced even on otherwise generic or scoped text.
  assert.equal(
    resolvePermissionOptionLabel('always', 'allow_always', 'Always allow\u202e*', 'zh-CN'),
    'Always allow[U+202E]*',
  );
  assert.equal(
    resolvePermissionOptionLabel('always', 'allow_always', 'Always allow\u200b', 'zh-CN'),
    'Always allow[U+200B]',
  );
});
