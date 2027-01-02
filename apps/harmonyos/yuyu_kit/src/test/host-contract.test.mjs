import { formatCount } from '../../../entry/src/main/ets/state/CountWords.ts';
// Holds the requests this client sends to the host's own method tables: each method must exist, and each
// request must carry the params the host requires and none it does not know. The Cloud Sync page is also held
// to the state it is sent: it opens with one made from the host's own type.
//
// Read from source text, so these are not covered: the types of the values, fields nested inside a param,
// methods whose name is built at runtime (`sessions.${method}`), params the reader cannot follow to an
// object literal, and the params of the methods the remote host answers itself (files, frames, media).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as kit from '../main/ets/index.ts';
import { DEMO_MAC_HOST_ID, DemoHostResponder } from '../../../entry/src/main/ets/state/DemoHostResponder.ts';
import { needsUnlockedApp } from '../../../entry/src/main/ets/state/AppLockActions.ts';
import { HostCallError } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { mediaBytesToDataUrl } from '../../../entry/src/main/ets/state/MediaProtocol.ts';
import * as liveRequests from '../../../entry/src/main/ets/state/MobileDeviceProtocol.ts';
import * as syncRequests from '../../../entry/src/main/ets/state/RemoteFilesSyncProtocol.ts';
import * as syncText from '../../../entry/src/main/ets/yuyu/YuyuCloudSyncText.ts';
import { yuyuInstanceCopy } from '../../../entry/src/main/ets/yuyu/YuyuInstanceText.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import { controls, load, open, textOn } from './ets-page.mjs';
import { choicesOf, clientMethodNames, mismatch, readClientRequests, readHostContract, sampleOf } from './host-contract.mjs';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));

function sources(folder, extension) {
  return readdirSync(root + folder, { recursive: true })
    .filter((file) => extension.test(file) && !file.endsWith('.test.ts'))
    .map((file) => ({ file, source: readFileSync(`${root}${folder}/${file}`, 'utf8') }));
}

// The order the remote host looks a method up in, so an earlier table wins.
const TABLES = ['HostAdminContract', 'TerminalContract', 'DeviceContract', 'RemoteDesktopRemoteContract', 'HostContract'];
const shared = sources('src/shared', /\.ts$/).map(({ source }) => source);
const contract = readHostContract(shared, TABLES);

// What the remote host answers without a table.
const remoteHost = readFileSync(`${root}src/remote-host/server.ts`, 'utf8');
const answeredThere = new Set([
  ...[...remoteHost.matchAll(/if \(method === '(\w+\.\w+)'\) return/g)].map((found) => found[1]),
  'notifications.get',
  'notifications.set',
]);

const mobile = ['apps/harmonyos/entry/src/main/ets', 'apps/harmonyos/yuyu_kit/src/main/ets']
  .flatMap((folder) => sources(folder, /\.e?ts$/))
  .filter(({ file }) => !file.endsWith('AppLockActions.ts'));
const requests = readClientRequests(mobile);

// Requests that differ from the table on purpose.
const ALLOWED = new Map([
  // The remote host reads `patchResync` before it passes the request on.
  ['sessions.show', 'sends unknown patchResync'],
  // The host fills in its default for clients older than the setting.
  ['routines.create', 'may omit required keptRunSessions'],
  // All three callers pass `leaseId` or `all`; the builder's optional arguments cannot show it.
  ['ssh.revokeLease', 'may omit required leaseId'],
]);

// Known to fail, by the issue that tracks them. Remove a method here once its requests are right.
const KNOWN_GAPS = new Map(Object.entries({
}).flatMap(([issue, methods]) => methods.map((method) => [method, `#${issue}`])));

// Requests the host does not take yet. The pages offer them only to a host that announces their feature.
const BEHIND_FEATURE = {
  [kit.BROWSER_SELECT_TAB_FEATURE]: ['browser.selectTab'],
  [kit.BROWSER_CONTROL_FEATURE]: [
    'browser.takeOver', 'browser.navigate', 'browser.newTab', 'browser.closeTab', 'browser.reload',
    'browser.goBack', 'browser.goForward', 'browser.resize', 'browser.screenshot', 'browser.revokeAccess',
    'browser.handedBack',
  ],
  [kit.SYNC_APPROVALS_FEATURE]: ['sync.resolveGateItems', 'sync.approveKeyHandoff', 'sync.rejectKeyHandoff'],
  [kit.BOT_WORK_SPEND_FEATURE]: ['bots.spend'],
};
// In the host's table for the computer that shows the browser. The host refuses it from a phone.
const NOT_FROM_PHONES = 'browser.handedBack';
const features = Object.keys(BEHIND_FEATURE);
const announced = features.filter((feature) => [remoteHost, ...shared].some((source) => source.includes(`'${feature}'`)));
const waiting = new Set(features.filter((feature) => !announced.includes(feature)).flatMap((feature) => BEHIND_FEATURE[feature]));
if (!announced.includes(kit.BOT_WORK_SPEND_FEATURE)) {
  // Older hosts do not accept `work` on bots.create; AppStore strips it unless bot-work-spend is advertised.
  ALLOWED.set('bots.create', 'sends unknown work');
}

// Sender controls are negotiated by the presence of the muted list, including an empty one.
// On a host with that capability all three calls must be present and match the real table.
const senderMethods = ['agentInbox.mute', 'agentInbox.removeSender', 'agentInbox.restoreSender'];
const listsMutedSenders = shared.some(source => /'agentInbox\.list'\s*:\s*\{[^']*?muted\??:\s*AgentInboxSender\[\]/.test(source));
if (!listsMutedSenders) {
  senderMethods.forEach(method => waiting.add(method));
  // Older list validators read status/limit/cursor and ignore the optional summary flag.
  ALLOWED.set('agentInbox.list', 'sends unknown finished');
}

test('sender management is available with the muted list and only on an unlocked app', () => {
  for (const method of senderMethods) {
    assert.equal(contract.has(method), listsMutedSenders, method);
    assert.equal(needsUnlockedApp(method), true, method);
  }
  const item = { id: 'm', sessionId: 's', title: 'Done', status: 'open', createdAt: 100 };
  for (const muted of [undefined, []]) {
    const rows = kit.inboxSenderThreads([{ hostId: 'h', item }], muted && new Map([['h', muted]]));
    assert.equal(rows[0].supportsSenderActions, muted !== undefined);
  }
});

// Classify background reads separately from the app's list of actions that need an unlock.
const READ_ONLY = new Set([
  'agentInbox.list',
  'agentProviders.get', 'agentProviders.listAll',
  'agents.autoCompact', 'agents.check', 'agents.checkUpdates', 'agents.claudeSettings',
  'agents.detectedPrograms', 'agents.environment', 'agents.lightAgents', 'agents.list',
  'agents.listSessions', 'agents.options', 'agents.refreshAccount', 'agents.refreshLimits',
  'artifacts.closeFrame', 'artifacts.comments', 'artifacts.consents', 'artifacts.export', 'artifacts.file',
  'artifacts.list', 'artifacts.openFrame', 'artifacts.printPdf', 'artifacts.read', 'artifacts.unwatch',
  'artifacts.versions', 'artifacts.watch',
  'attachments.held', 'attachments.read',
  'bots.channelsList', 'bots.chats', 'bots.checkFolder', 'bots.export', 'bots.get', 'bots.groups', 'bots.list', 'bots.listTargets',
  'bots.memoryProposals', 'bots.readAvatar', 'bots.show', 'bots.spaceList', 'bots.spend', 'bots.workspaceList',
  'bots.workspaceRead',
  'browser.screenshot', 'browser.tabs',
  'commands.list',
  'computer.status',
  'devices.ack', 'devices.allowed', 'devices.appearance', 'devices.environment', 'devices.frame',
  'devices.list', 'devices.screenshot', 'devices.unwatch', 'devices.unwatchList', 'devices.watch',
  'devices.watchList',
  'diagnostics.status',
  'file.archive', 'file.read',
  'files.list', 'files.listFolder', 'files.read', 'files.search', 'files.unwatch', 'files.watch',
  'forwards.listPorts', 'forwards.status',
  'fs.listDir', 'fs.read', 'fs.roots', 'fs.stat',
  'git.avatarUrl', 'git.branches', 'git.changes', 'git.commit', 'git.currentPullRequest', 'git.fileDiff',
  'git.issue', 'git.pullRequest', 'git.status', 'git.tools', 'git.unwatch', 'git.watchReferences',
  'host.info', 'host.load.unwatch', 'host.load.watch', 'host.report',
  'inbox.status',
  'market.account', 'market.builtinSkills', 'market.catalog', 'market.checkSkillUpdates',
  'market.community', 'market.communityInstalled', 'market.communityListing', 'market.communityWorkflow',
  'market.connections', 'market.detectSignIn', 'market.discoverMcp', 'market.heldKeys', 'market.keys',
  'market.mcpCalls', 'market.mcpChecks', 'market.mcpInsight', 'market.mcpInstances', 'market.mcpLogs',
  'market.mcpTerminal', 'market.mcpTerminalBackups', 'market.mcpTerminalDrift', 'market.mcpTerminalOffPlan',
  'market.mcpTerminalPlan', 'market.mcpToolChanges', 'market.mcpToolDiff', 'market.ownPlugins',
  'market.previewMcp', 'market.published', 'market.search', 'market.sharedListing', 'market.skillFiles',
  'market.skillRepository', 'market.skillTerminal', 'market.skills', 'market.versionFiles',
  'mcp.status',
  'media.read',
  'memory.backendStatus', 'memory.get', 'memory.importScan', 'memory.list', 'memory.overview',
  'memory.query',
  'notifications.get',
  'paths.complete', 'paths.drives',
  'plugins.inspect', 'plugins.linkCard', 'plugins.list', 'plugins.mentionSearch', 'plugins.refs',
  'plugins.viewData',
  'projects.list', 'projects.noProject', 'projects.worktreeSettings',
  'providers.discover', 'providers.get', 'providers.list', 'providers.presets', 'providers.refreshBalance',
  'providers.syncModels',
  'remote.activity', 'remote.measureRelays', 'remote.pendingDiscovery', 'remote.status',
  'remoteDesktop.ack', 'remoteDesktop.close', 'remoteDesktop.pause', 'remoteDesktop.releaseAll',
  'remoteDesktop.requestKeyframe', 'remoteDesktop.status',
  'roles.list', 'roles.listEditable',
  'routines.list', 'routines.runs',
  'sessions.blob', 'sessions.branches', 'sessions.checkSend', 'sessions.context',
  'sessions.contextEstimates', 'sessions.delegateAgents', 'sessions.discoverImportable', 'sessions.entry',
  'sessions.find', 'sessions.idleRelease', 'sessions.list', 'sessions.mcpServers',
  'sessions.modelRequestRaw', 'sessions.modelRequests', 'sessions.modelRequestsOverview', 'sessions.open',
  'sessions.outline', 'sessions.outputs', 'sessions.page', 'sessions.refreshModels', 'sessions.requests',
  'sessions.runningWork', 'sessions.search', 'sessions.show', 'sessions.sideAgents', 'sessions.snapshot',
  'sessions.summary', 'sessions.taskOutput', 'sessions.unwatch', 'sessions.watch',
  'settings.get',
  'sharing.openLink', 'sharing.refresh', 'sharing.status', 'sharing.visitors',
  'ssh.listForwards', 'ssh.listLeases',
  'sshVault.discoverConfig', 'sshVault.exportAudit', 'sshVault.get', 'sshVault.queryAudit',
  'star.state',
  'storage.scan',
  'sync.status',
  'tasks.get', 'tasks.inspectWorktree', 'tasks.list', 'tasks.sessions',
  'terminals.ack', 'terminals.attach', 'terminals.list',
  'themes.asset', 'themes.get',
  'updates.check', 'updates.runningWork', 'updates.status',
  'usage.externalQuotas', 'usage.refreshExternalQuotas', 'usage.status', 'usage.summary', 'usage.total',
  'workflows.list', 'workflows.read', 'workflows.settings', 'workflows.suggestionFile',
  'workflows.suggestions',
  'worktrees.inspect', 'worktrees.setupLog',
]);

test('every phone request is either a background read or requires an unlocked app', () => {
  const known = new Set([...contract.keys(), ...answeredThere, ...Object.values(BEHIND_FEATURE).flat(), 'pairing.rollback']);
  const methods = clientMethodNames(mobile, known, requests);
  assert.deepEqual([...methods].filter(method => !READ_ONLY.has(method) && !needsUnlockedApp(method)).sort(), [],
    'Classify each new host method in READ_ONLY or AppLockActions');
  assert.deepEqual([...READ_ONLY].filter(needsUnlockedApp), []);
});

test('sending a session message requires an unlocked app through either method', () => {
  assert.equal(needsUnlockedApp('sessions.prompt'), true);
  assert.equal(needsUnlockedApp('sessions.send'), true);
});

test('the lock inventory includes calls through constants, wrappers and action unions', () => {
  const source = [
    "export const SAVE_METHOD = 'tasks.save';",
    "client.call(wire.request(SAVE_METHOD, {}));",
    'store.requestHost(id, "host.load.change", params);',
    "const name = active ? 'projects.hide' : 'projects.show';",
    "invokeAction(name); // 'projects.ignored'",
    "  change(method: 'first' | 'second') {",
    "    return this.request('artifacts.' + method, {});",
    "  }",
    "  act(method: 'retry' | 'cancel') {",
    "    return this.request(`sessions.${method}`, {});",
    "  }",
  ].join('\n');
  const known = new Set(['projects.hide', 'projects.show', 'projects.ignored']);
  assert.deepEqual([...clientMethodNames([{ file: 'client.ts', source }], known)].sort(), [
    'artifacts.first', 'artifacts.second', 'host.load.change', 'projects.hide', 'projects.show',
    'sessions.cancel', 'sessions.retry', 'tasks.save',
  ]);
});

const problems = requests.flatMap(({ file, line, method, shapes }) => {
  const at = `${file}:${line} ${method}`;
  if (answeredThere.has(method)) return [];
  if (!contract.has(method)) return [{ method, text: `${at}: the host has no such method` }];
  const accepted = contract.get(method);
  return (accepted && shapes ? shapes : [])
    .map((shape) => mismatch(shape, accepted))
    .filter((reason) => reason !== undefined && reason !== ALLOWED.get(method))
    .map((reason) => ({ method, text: `${at}: ${reason}` }));
});

test('every request names a host method and the params it takes', () => {
  assert.deepEqual(problems.filter(({ method }) => !KNOWN_GAPS.has(method) && !waiting.has(method))
    .map(({ text }) => text), []);
});

test('the known gaps are still gaps', () => {
  const failing = new Set(problems.map(({ method }) => method));
  assert.deepEqual([...KNOWN_GAPS.keys()].filter((method) => !failing.has(method)), []);
});

test('the host announces a feature once it takes all of its requests', () => {
  for (const feature of features) {
    const missing = BEHIND_FEATURE[feature].filter((method) => !contract.has(method));
    assert.equal(announced.includes(feature), missing.length === 0, `${feature} is missing ${missing.join(', ')}`);
  }
});

const parts = {
  formatCount,
  ...kit, ...liveRequests, ...syncRequests, ...syncText, HostCallError, mediaBytesToDataUrl, yuyuUiCopy,
  ...load('theme/ProvidersThemesStrings.ets'), ...load('theme/TerminalDevicesStrings.ets'),
  yuyuInstanceCopy, emptyInstanceSnapshot: () => ({ policy: { allowCloudSync: true } }),
  pasteboard: { createData() {}, getSystemPasteboard: () => ({ setData: async () => {} }) },
  askLinkConfirmation() {}, scaledFont: (size) => size,
};
const { CloudSyncPage } = load('pages/CloudSyncPage.ets', parts);

const syncTypes = [readFileSync(`${root}src/shared/config-sync.ts`, 'utf8')];
const synced = {
  ...sampleOf('ConfigSyncState', syncTypes), status: 'idle', error: null, backendId: 'availableBackends.id',
};

/** Presses everything on a page, two controls in a row, each time from its opening. Tells what the host is asked. */
async function pressAll(page, theirs, answers) {
  const asked = new Set();
  const refused = {};
  const paths = [[]];
  for (const path of paths) {
    const pressed = [];
    const requestHost = async (_, method) => {
      asked.add(method);
      if ((contract.has(method) && method !== NOT_FROM_PHONES)
        || theirs.some((feature) => BEHIND_FEATURE[feature].includes(method))) return answers[method] ?? null;
      refused[method] ??= pressed.join(', then ') || 'opened';
      throw new HostCallError('unknown_method', `Unknown method: ${method}`);
    };
    const store = {
      hosts: [], hostById: () => undefined, isHostConnected: () => true, hostWelcomeFeatures: () => theirs,
      findSession: () => undefined, browserTabsBySession: {}, activeSessionId: 'mac/s', inForeground: true,
      workflowOwner: () => 'owner', overviewResolutionScope: id => id, hostConnectionGeneration: () => 1,
      hostOnline: () => true, hostWriteGuard: () => () => true, onHostConnectionChange: () => () => {},
      onHostEvent: () => () => {},
      browserTabsForSession: () => answers['browser.tabs']?.tabs ?? [],
      refreshBrowserTabs: async () => { await requestHost('mac', 'browser.tabs'); },
      requestHost, sessionAction: async () => {}, setDraft() {}, showToast() {},
    };
    const shown = open(page, { store, hostId: 'mac', sessionId: 'mac/s', palette: {} });
    try {
      await new Promise(setImmediate);
      for (const index of path) {
        const { label, press } = controls(shown)[index];
        pressed.push(label);
        press();
        await new Promise(setImmediate);
      }
      if (path.length < 2) controls(shown).forEach((_, index) => paths.push([...path, index]));
    } finally {
      shown.aboutToDisappear?.();
    }
  }
  return { asked, refused };
}

test('a page offers a control only to a host that takes its request', async () => {
  const { BrowserLivePage } = load('pages/BrowserLivePage.ets', {
    ...parts, ...load('components/LiveSurfaceParts.ets', parts), securityLock: { snapshot: () => ({ loaded: true }) },
  });

  const tab = { id: 't', url: 'https://example.com', title: 'Example', active: true, by: 'agent', allowed: true };
  const driven = { ...tab, canGoBack: true, canGoForward: true };
  const asks = { title: 'Sign in', entryId: 'e' };
  const states = [
    ...[
      [], [tab], [driven], [{ ...driven, control: 'agent' }], [{ ...driven, control: 'asks', asks }],
      [{ ...driven, control: 'you' }], [{ ...tab, released: true }], [{ ...tab, by: 'user' }],
    ].map((tabs) => [BrowserLivePage, { 'browser.tabs': { tabs } }]),
    ...[synced, { ...synced, status: 'locked', keyInitialized: false }]
      .map((status) => [CloudSyncPage, { 'sync.status': status, 'sync.now': status }]),
  ];

  const today = await Promise.all(states.map(([page, answers]) => pressAll(page, announced, answers)));
  assert.deepEqual(Object.assign({}, ...today.map(({ refused }) => refused)), {});
  assert.ok(today.some(({ asked }) => asked.has('control.answerAsk')));

  const later = await Promise.all(states.map(([page, answers]) => pressAll(page, features, answers)));
  const asked = new Set(later.flatMap((state) => [...state.asked]));
  assert.deepEqual(BEHIND_FEATURE[kit.BROWSER_CONTROL_FEATURE].filter((method) => !asked.has(method)), []);
  // #273 keeps gate decisions and handoff approval on the computer, even when it advertises these calls.
  for (const method of BEHIND_FEATURE[kit.SYNC_APPROVALS_FEATURE]) {
    assert.equal(today.some(({ asked }) => asked.has(method)), false, method);
    assert.equal(asked.has(method), false, method);
  }
});

/** Opens the Cloud Sync page of a computer in this state, and its sheets. */
async function openSync(state) {
  const asked = [];
  const requestHost = async (_, method, params) => {
    asked.push([method, params]);
    return state;
  };
  const store = { hosts: [], isHostConnected: () => true, hostConnectionGeneration: () => 1, hostWelcomeFeatures: () => [], requestHost, showToast() {} };
  const page = open(CloudSyncPage, { store, hostId: 'mac', palette: {}, execSheetOpen: true, sasSheetOpen: true });
  await new Promise(setImmediate);
  return { page, asked, text: textOn(page) };
}

test('the Cloud Sync page shows what the computer sends, and names it', async () => {
  const everyOther = (switches) => Object.fromEntries(Object.keys(switches).map((key, index) => [key, index % 2 > 0]));
  const [coreDomains, optionalDomains] = [synced.coreDomains, synced.optionalDomains].map(everyOther);
  const name = (key) => syncText.syncDomainName(key, 'en');
  const rows = (switches) =>
    Object.entries(switches).map(([key, on]) => `${name(key)} ${on ? 'On' : 'Off'}`).join(' ');

  const { text } = await openSync({ ...synced, coreDomains, optionalDomains });
  assert.ok(text.includes(`Core domains ${rows(coreDomains)} Optional domains ${rows(optionalDomains)} Sync`), text);
  const keys = [...Object.keys(coreDomains), ...Object.keys(optionalDomains), 'optional', 'a key from a later version'];
  assert.equal(new Set(keys.map(name)).size, keys.length);

  // The texts in the sample are paths and codes, so these are the only fields that reach the screen as they are.
  const texts = (value) => typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap(texts);
  assert.deepEqual(new Set(texts(synced).filter((path) => new RegExp(`\\b${path}\\b`).test(text))), new Set([
    'keyFingerprint', 'availableBackends.name', 'pendingApprovals.summary', 'pendingApprovals.sourceDevice',
    'conflicts.title', 'handoff.peerDeviceName', 'handoff.sasCode',
  ]));
});

test('the Cloud Sync page says what it was not told', async () => {
  const { settings, ...coreDomains } = synced.coreDomains;
  const { text } = await openSync({
    ...synced, coreDomains, backendId: 'gone',
    pendingApprovals: synced.pendingApprovals.map((item) => ({ ...item, summary: '' })),
  });
  assert.ok(text.includes('Settings & preferences Unknown'), text);
  assert.ok(text.includes('Storage backend Unknown'), text);
  assert.ok(text.includes('Executable config changes (1)') && text.includes('No name'), text);

  const conflict = (domain, itemId, title) => syncText.syncConflictName({ domain, itemId, title }, 'en');
  assert.equal(conflict('themes', 'nordic-frost', 'nordic-frost'), 'Themes · No name');
  assert.equal(conflict('secrets', 'provider-key:p1', 'p1'), 'Credentials vault (E2EE) · No name');
  assert.equal(conflict('workflows', 'review', 'review'), 'Workflows · review');
  assert.equal(conflict('mcp', 'server:github', 'github'), 'MCP servers · github');
});

test('a computer without the key asks one that is online, by its name', async () => {
  const locked = { ...synced, status: 'locked', keyInitialized: false, handoff: null };
  const requests = ({ page }) => controls(page).filter(({ label }) => label.startsWith('Request'));

  const online = await openSync(locked);
  assert.deepEqual(requests(online).map(({ label }) => label), ['Request the key from onlinePeers.name']);
  requests(online)[0].press();
  assert.deepEqual(online.asked.at(-1), ['sync.handoff', { targetHostId: 'onlinePeers.hostId' }]);

  const alone = await openSync({ ...locked, onlinePeers: [] });
  assert.ok(alone.text.includes('No other paired computer is online'), alone.text);
  assert.deepEqual(requests(alone), []);

  const outgoing = { ...synced.handoff, direction: 'outgoing' };
  const asking = await openSync({ ...locked, handoff: outgoing });
  assert.ok(asking.text.includes('Check that handoff.peerDeviceName shows the same code'), asking.text);
  const done = await openSync({ ...locked, handoff: { ...outgoing, status: 'completed' } });
  assert.ok(!done.text.includes('handoff.'), done.text);
});

test('each status of cloud sync has its words, and only a finished sync reads as synced', async () => {
  const says = async (state) => {
    const { text } = await openSync({ ...synced, ...state });
    return /End-to-End Encrypted Sync (.*?)(?: Sync now| Transfers your)/.exec(text)?.[1];
  };
  const words = {
    disabled: 'Sync is off', idle: 'Synced', syncing: 'Syncing…', error: 'Sync error',
    account_confirm: /merge it\. Waiting for you$/, locked: /new recovery code.* Waiting for you$/,
    generation_mismatch: /reset.* Waiting for you$/, pro_required: /plan.* Not synced$/,
  };
  assert.deepEqual(new Set(Object.keys(words)), new Set(choicesOf('SyncStateKind', syncTypes)));
  for (const [status, expected] of Object.entries(words)) {
    if (typeof expected === 'string') assert.equal(await says({ status }), expected);
    else assert.match(await says({ status, error: 'local=3, remote=4' }), expected);
  }
  assert.equal(await says({ lastSyncAt: null }), 'Not synced');
  assert.equal(await says({ error: 'No network' }), 'No network Sync error');
  assert.equal(await says({ status: 'locked', keyInitialized: false }), 'Sync key not set up');
});

test('the Cloud Sync page lists what did not sync, and why', async () => {
  const issues = [
    { domain: 'skills', itemId: 'custom:s1', title: 'pdf-tools', reason: 'too_large' },
    { domain: 'commands-roles', itemId: 'role:r1', title: 'Reviewer', reason: 'quota' },
  ];
  const sent = sampleOf('SyncIssue', syncTypes);
  assert.deepEqual(Object.keys(issues[0]).filter((name) => !(name in sent)), []);
  const row = ({ page }) => controls(page).find(({ label }) => label.includes('did not sync'));

  const some = await openSync({ ...synced, issues });
  assert.match(some.text, /\bSynced\b.*\b2 items did not sync Everything else keeps syncing\./);
  row(some).press();
  assert.match(textOn(some.page), /Items that did not sync .*· pdf-tools a file over 128 KB\b.*· Reviewer not uploaded,/);

  const offline = await openSync({ ...synced, issues, status: 'error', error: 'No network' });
  assert.ok(row(offline) && !offline.text.includes('Everything else keeps syncing'), offline.text);
  const none = [
    {}, { issues: [] },
    { issues, status: 'disabled', enabled: false }, { issues, status: 'locked', keyInitialized: false },
  ];
  for (const state of none) assert.equal(row(await openSync({ ...synced, ...state })), undefined);
});

test('each reason an item did not sync has its words, and an unknown one shows no code', () => {
  const item = { domain: 'mcp', itemId: 'server:s1', title: 'github' };
  const reasons = [...choicesOf('SyncIssueReason', syncTypes), 'a_reason_from_a_later_version'];
  const issues = [
    ...reasons.map((reason) => ({ ...item, reason })),
    ...['commands-roles', 'workflows', 'skills'].map((domain) => ({ ...item, domain, reason: 'too_large' })),
    { domain: 'workflows', itemId: '', title: '', reason: 'read_failed' },
  ];
  for (const language of ['en', 'zh']) {
    const words = issues.map((issue) => syncText.syncIssueReason(issue, language));
    assert.equal(new Set(words).size, issues.length);
    issues.forEach(({ reason }, index) => assert.ok(words[index] && !words[index].includes(reason), reason));
  }
});

test('an item that did not sync is not named by an id', () => {
  const name = (domain, itemId, title) => syncText.syncIssueName({ domain, itemId, title }, 'en');
  assert.equal(name('mcp', 'server:s1', 'github'), 'MCP servers · github');
  assert.equal(name('mcp', 'server:s1', ''), 'MCP servers');
  assert.equal(name('commands-roles', '', ''), 'Slash commands & roles');
  assert.equal(name('themes', 'themes', 'themes'), 'Themes');
  assert.equal(name('secrets', 'provider-key:p1', 'p1'), 'Credentials vault (E2EE)');
  assert.equal(name('settings', `conflict-notice-${'a'.repeat(64)}`, 'conflict-notice'), 'Sync conflict notice');
});

test('the demo computer sends its cloud sync state as a real one does', () => {
  const answer = new DemoHostResponder(DEMO_MAC_HOST_ID).handle(JSON.stringify({ id: 1, method: 'sync.status' }));
  const keys = (state) =>
    [state, state.coreDomains, state.optionalDomains, state.availableBackends?.[0], state.onlinePeers?.[0]]
      .map((part) => new Set(Object.keys(part ?? {})));
  assert.deepEqual(keys(JSON.parse(answer).result), keys(synced));
});

test('the reader still sees the tables and nearly every request', () => {
  for (const method of ['routines.runs', 'settings.get', 'terminals.list', 'devices.open', 'remoteDesktop.status']) {
    assert.ok(contract.get(method), method);
  }
  assert.ok(answeredThere.has('media.read'));
  const readable = requests.filter(({ shapes }) => shapes !== null).length;
  assert.ok(requests.length > 600, `${requests.length} requests found`);
  assert.ok(readable / requests.length > 0.95, `${readable} of ${requests.length} requests readable`);
});

test('the reader follows builders, variables and choices, and names what is wrong', () => {
  const host = readHostContract([`
export interface Page { routineId: string; before?: number }
export type Target = { id: string } | { path: string; line?: number }
export interface ExtraTable {
  'plugins.viewData': { params: { pluginId: string }; result: void }
}
export interface MidTable
  extends
    ExtraTable {
  'plugins.list': { params: void; result: void }
}
export interface Table extends MidTable {
  // a comment with a brace {
  'routines.runs': { params: Page; result: void }
  'files.open': { params: Target & { quiet?: boolean }; result: void }
  'files.list': { params: void; result: void }
}`], ['Table']);
  const check = (code) => readClientRequests([{ file: 'a.ts', source: code }]).map(({ method, shapes }) =>
    shapes && shapes.map((shape) => mismatch(shape, host.get(method))));

  const builder = (key) => `
export function build(id: string, before?: number): Object {
  const out: WireObj = { ${key}: id };
  if (before !== undefined) {
    out.before = before;
  }
  return out;
}
  const raw = await this.requestHost(hostId, 'routines.runs', build(id));`;
  assert.deepEqual(check(builder('routineId')), [[undefined]]);
  assert.deepEqual(check(builder('id')), [['sends unknown id, never sends required routineId']]);
  assert.deepEqual(check(`
  open(path: string): Request {
    const params: WireObject = { path };
    if (quiet) {
      params.quiet = true;
    }
    return this.request('files.open', params as Object);
  }`), [[undefined]]);
  assert.deepEqual(check(`rpc('files.open', byId ? { id } : { line: 1 })`),
    [[undefined, 'never sends required path']]);
  assert.deepEqual(check(`rpc('files.open', { ...(id ? { id } : {}) })`), [['may omit required id']]);
  assert.deepEqual(check(`rpc('files.list', null); rpc('files.list', handedIn(1));`), [[undefined], null]);
  assert.deepEqual(check(`rpc('plugins.list', null); rpc('plugins.viewData', { pluginId });`), [[undefined], [undefined]]);
  assert.deepEqual(check(`rpc('plugins.viewData', {});`), [['never sends required pluginId']]);
});

test("an agent provider's key goes to that provider, not to the agent", () => {
  const request = new LiveSessions().setAgentProviderKey('opencode', 'openrouter', 'k');
  assert.equal(request.method, 'agents.providerAction');
  assert.deepEqual(request.params, { agentId: 'opencode', providerId: 'openrouter', action: 'set-key', key: 'k' });
});
