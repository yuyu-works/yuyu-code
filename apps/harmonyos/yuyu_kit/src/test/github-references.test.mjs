import assert from 'node:assert/strict';
import test from 'node:test';
import * as inlineMath from '../../../entry/src/main/ets/state/InlineMathCache.ts';
import * as kit from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { buildGitProjectPathParams, parseGitRepoStatus } from '../../../entry/src/main/ets/state/GitFilesProtocol.ts';
import { openApp } from '../../../entry/src/test/app-store.mjs';

import { load, open, textOn, controls, all } from './ets-page.mjs';
import * as ui from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';
import * as referenceState from '../../../entry/src/main/ets/state/GitHubReferences.ts';

const { GitHubReferences } = referenceState;

const repo = { owner: 'Acme', repo: 'demo' };
const base = 'https://github.com/Acme/demo';
const issue = (n) => `${base}/issues/${n}`;
const pull = (n) => `${base}/pull/${n}`;
const urls = (text, project) => kit.extractComposerLinkChips(text, project).map(ref => ref.url);
const found = (n, state = 'open') => ({
  kind: 'issue',
  issue: { ...repo, number: n, url: issue(n), title: 'Keep <b>literal</b>', state,
    author: { login: 'dev', name: 'Dev' }, labels: [{ name: 'bug' }], comments: 3 },
});

test('drafts and messages resolve explicit URLs, named references and repository-only numbers', () => {
  const text = `#1 **Acme/demo#2** [files](https://www.github.com/Acme/demo/pull/3/files?x=1#diff) ${issue(4)}.`;
  assert.deepEqual(urls(text), [issue(2), pull(3), issue(4)]);
  assert.deepEqual(urls(text, repo), [issue(1), issue(2), pull(3), issue(4)]);
  assert.deepEqual(urls('| Link |\n| --- |\n| #5 |', repo), [issue(5)]);
  assert.deepEqual(urls(`#3 acme/DEMO#3 ${pull(3)}`, repo), [issue(3)]);
  const spans = kit.linkGitHubMentions(kit.markdownSpans('see #1 or Acme/demo#2'), repo);
  assert.deepEqual(spans.filter(s => s.url).map(s => [s.text, s.url]), [['#1', issue(1)], ['Acme/demo#2', issue(2)]]);
});

test('code, other destinations, lookalike hosts, entities and invalid numbers stay text', () => {
  assert.deepEqual(urls([
    '`#1` `' + pull(2) + '` [#3](https://example.org) https://example.org/a/b#4',
    'http://github.com/Acme/demo/pull/5 https://github.com.evil/Acme/demo/issues/6',
    'https://github.com@evil.test/Acme/demo/pull/7 https://github.com:443/Acme/demo/issues/8',
    'https://github.com/Acme/../issues/9 https://github.com/Acme/demo/pull/0',
    '#0 &#10; path/Acme/demo#11 #12x #13-foo #1234567890 ##14 #15th',
    '~~~', 'Acme/demo#16 ' + issue(17), '~~~',
  ].join('\n'), repo), []);
});

test('the live session exposes the project remote and delivers git.reference', () => {
  const wire = new LiveSessions('h', 'host');
  const status = wire.gitStatus('/project', 'panel');
  const response = wire.receive({ type: 'response', id: status.id,
    result: { projectPath: '/project', repo: { root: '/project' }, remote: { github: repo } } });
  assert.deepEqual(response.gitStatus.github, repo);
  const event = { type: 'git.reference', url: issue(1), found: found(1) };
  assert.deepEqual(wire.receive({ type: 'event', event })?.hostEvent?.raw, event);
});

async function page(answer) {
  const calls = [];
  const refs = new GitHubReferences('h', async (method, params) => {
    calls.push({ method, ...params });
    if (method === 'git.watchReferences') return;
    return answer(method, params);
  });
  return { refs, calls };
}

const drain = () => new Promise(resolve => setImmediate(resolve));
const ignore = () => {};

test('twenty visible references share reads and one watch across rows and scrolling', async () => {
  const { refs, calls } = await page((method, params) => found(Number(params.url.split('/').pop())));
  const all = kit.extractComposerLinkChips(Array.from({ length: 20 }, (_, i) => `#${i + 1}`).join(' '), repo);
  const second = () => {};
  refs.show(all, ignore);
  refs.show(kit.extractComposerLinkChips(`${pull(1)} acme/DEMO#2`), second);
  await drain();
  refs.flush();
  assert.equal(calls.filter(c => c.method === 'git.issue').length, 20);
  assert.deepEqual(calls.map(c => c.url).filter(Boolean), all.map(r => r.url));
  assert.deepEqual(calls.at(-1), { method: 'git.watchReferences', urls: all.map(r => r.url) });
  refs.hide(ignore);
  refs.flush();
  await drain();
  assert.deepEqual(calls.at(-1).urls, [issue(1), issue(2)]);
  refs.show(all, ignore);
  await drain();
  refs.flush();
  assert.equal(calls.filter(c => c.url).length, 20);
  refs.dispose();
  await drain();
  assert.deepEqual(calls.at(-1), { method: 'git.watchReferences', urls: [] });
});

test('an issue can resolve to a draft PR, update to merged and release its watch', async () => {
  const pr = { ...repo, url: pull(2), number: 2, title: 'New PR', state: 'draft', head: 'fix', base: 'dev' };
  const { refs, calls } = await page(() => ({ kind: 'pull', pullRequest: pr }));
  const [ref] = kit.extractComposerLinkChips('#2', repo);
  refs.show([ref], ignore);
  await drain();
  refs.flush();
  assert.equal(refs.lookup(ref)?.pr?.state, 'draft');
  const event = { type: 'git.reference', url: issue(2),
    found: { kind: 'pull', pullRequest: { ...pr, state: 'merged' } } };
  refs.receive('elsewhere', event);
  assert.equal(refs.lookup(ref)?.state, 'draft');
  refs.receive('h', event);
  refs.flush();
  await drain();
  assert.equal(refs.lookup(ref)?.state, 'merged');
  assert.deepEqual(calls.at(-1).urls, []);
  refs.dispose();
});

test('a late answer cannot replace a newer event or reach the next session', async () => {
  const old = Promise.withResolvers();
  const first = await page(() => old.promise);
  const [ref] = kit.extractComposerLinkChips('#1', repo);
  let changed = 0;
  first.refs.show([ref], () => changed++);
  first.refs.flush();
  first.refs.receive('h', { type: 'git.reference', url: issue(1), found: found(1, 'completed') });
  assert.equal(first.refs.lookup(ref)?.state, 'completed');
  first.refs.flush();
  await drain();
  assert.deepEqual(first.calls.at(-1).urls, []);
  const next = await page(() => found(1));
  first.refs.dispose();
  next.refs.show([ref], ignore);
  old.resolve(found(1, 'not_planned'));
  await drain();
  assert.equal(changed, 1);
  assert.equal(first.refs.lookup(ref), undefined);
  assert.equal(next.refs.lookup(ref)?.state, 'open');
  next.refs.dispose();
});

test('a denied read, old host, mismatched result or unsafe address leaves a usable link', async () => {
  const { refs, calls } = await page((method, params) => {
    if (params.url === issue(1)) throw new Error('permission denied');
    if (params.url === issue(2)) return found(3);
    if (params.url === issue(3)) return { kind: 'issue', issue: { ...found(3).issue, url: 'https://evil.test' } };
    throw new Error('unknown method');
  });
  const links = kit.extractComposerLinkChips('#1 #2 #3 #4', repo);
  refs.show(links, ignore);
  await drain();
  refs.flush();
  assert.deepEqual(links.map(ref => refs.link(ref)), [issue(1), issue(2), issue(3), issue(4)]);
  assert.equal(calls.filter(c => c.url).length, 4);
  refs.dispose();
});

test('PR details, text and avatar use the host and only GitHub destinations', async () => {
  const { refs, calls } = await page((method, params) => method === 'git.avatarUrl'
    ? params.login === 'dev' ? 'https://avatars.githubusercontent.com/u/123?v=4' : 'https://avatars.githubusercontent.com.evil/u/1'
    : { ...found(8).issue, url: pull(8), state: 'closed', body: '<b>not HTML</b>' });
  const [ref] = kit.extractComposerLinkChips(pull(8));
  refs.show([ref], ignore);
  await drain();
  assert.deepEqual(calls[0], { method: 'git.pullRequest', url: pull(8) });
  assert.equal(refs.lookup(ref)?.body, '<b>not HTML</b>');
  assert.equal(refs.lookup(ref)?.author.login, 'dev');
  assert.equal(await refs.avatar('dev'), 'https://avatars.githubusercontent.com/u/123?v=4');
  assert.equal(await refs.avatar('other'), '');
  assert.equal(await refs.avatar('../bad'), '');
  assert.equal(calls.filter(c => c.method === 'git.avatarUrl').length, 2);
  refs.dispose();
});

function surfaces(external) {
  const parts = {
    ...kit, ...ui, ...inlineMath, ...load('theme/GitFilesStrings.ets'),
    scaledFont: size => size, MONO_FONT_FAMILY: 'mono', $r: () => '',
    themeProseFontFamily: () => '', themeCodeFontFamily: () => '',
    inlineMathStore: { ensureStorageInitialized() {} },
    instanceStore: { isUrlAllowed: () => true },
    askLinkConfirmation: url => external.push(url),
  };
  Object.assign(parts, load('components/GitHubReferenceChip.ets', parts));
  Object.assign(parts, load('components/GitSheets.ets', parts));
  return { ...parts, ...load('components/MarkdownText.ets', parts) };
}

test('only visible Markdown follows a number, taps open its live sheet and failures open the link', async () => {
  const external = [];
  const { MarkdownText, GitHubReferenceSheet } = surfaces(external);
  const { refs, calls } = await page((method, params) => {
    if (method === 'git.avatarUrl') return 'https://avatars.githubusercontent.com/u/1';
    if (params.url === issue(2)) throw new Error('private');
    return found(1);
  });
  const opened = [];
  refs.onOpen = url => opened.push(url);
  const message = open(MarkdownText, {
    blocks: kit.parseMarkdown('check #1 #2'), palette: {}, language: 'en', threadRefs: { github: refs },
  });
  assert.equal(calls.length, 0);
  all(message, 'Column')[0].onVisibleAreaChange[1](true);
  refs.setRepository(repo);
  textOn(message);
  await drain();
  assert.match(textOn(message), /Keep <b>literal<\/b> open/);
  refs.flush();
  controls(message).find(c => c.label === '#1').press();
  controls(message).find(c => c.label === '#2').press();
  assert.deepEqual(opened, [issue(1)]);
  assert.deepEqual(external, [issue(2)]);
  const sheet = open(GitHubReferenceSheet, { references: refs, url: opened[0], palette: {}, language: 'en' });
  await drain();
  assert.match(textOn(sheet), /Issue Acme\/demo#1.*Keep <b>literal<\/b>.*Dev dev/);
  assert.equal(all(sheet, 'Image').length, 1);
  refs.receive('h', { type: 'git.reference', url: issue(1), found: found(1, 'not_planned') });
  sheet.language = 'zh-CN';
  assert.match(textOn(sheet), /议题 Acme\/demo#1.*不计划处理/);
  assert.match(textOn(message), /Not planned/);
  assert.equal(calls.filter(c => c.method === 'git.issue').length, 2);
  sheet.aboutToDisappear();
  message.aboutToDisappear();
  refs.dispose();
});

test('closed and draft PRs render without interpreting author, title or body as actions', async () => {
  const external = [];
  const { GitHubReferenceSheet } = surfaces(external);
  const pr = { ...found(5).issue, url: pull(5), title: '[text](https://example.org)', state: 'draft',
    head: 'topic', base: 'dev', body: '[body](https://example.org)', author: { login: 'dev', name: '<img>' },
    checks: { state: 'pending', runs: [{ name: 'test', url: 'https://example.org', outcome: 'pending' }] } };
  const { refs } = await page(method => method === 'git.avatarUrl' ? null : pr);
  const sheet = open(GitHubReferenceSheet, { references: refs, url: pull(5), palette: {}, language: 'zh-CN' });
  await drain();
  refs.flush();
  assert.match(textOn(sheet), /\[text\].*topic → dev.*草稿.*<img> dev.*body/);
  controls(sheet).find(c => c.label.includes('test')).press();
  assert.deepEqual(external, []);
  refs.receive('h', { type: 'git.reference', url: pull(5),
    found: { kind: 'pull', pullRequest: { ...pr, state: 'closed', changedFiles: 1,
      checks: { state: 'passing', passed: 1, runs: [{ name: 'test', url: pull(5) + '/checks', outcome: 'passed' }] },
    } } });
  sheet.language = 'en';
  assert.match(textOn(sheet), /closed.*1 file/);
  controls(sheet).find(c => c.label.includes('test')).press();
  assert.deepEqual(external.splice(0), [pull(5) + '/checks']);
  controls(sheet).find(c => c.label === 'Open on GitHub').press();
  assert.deepEqual(external, [pull(5)]);
  sheet.aboutToDisappear();
  refs.dispose();
});

test('a new event wins against the original read on the same page, and backgrounding stops watches', async () => {
  const pending = Promise.withResolvers();
  const { refs, calls } = await page(() => pending.promise);
  const [ref] = kit.extractComposerLinkChips(issue(1));
  refs.show([ref], ignore);
  refs.flush();
  const newer = found(1);
  newer.issue.title = 'edited';
  refs.receive('h', { type: 'git.reference', url: issue(1), found: newer });
  pending.resolve(found(1));
  await drain();
  assert.equal(refs.lookup(ref)?.title, 'edited');
  refs.setActive(false);
  assert.deepEqual(calls.at(-1).urls, []);
  refs.setActive(true);
  await drain();
  assert.deepEqual(calls.at(-1).urls, [issue(1)]);
  refs.hide(ignore);
  refs.flush();
  await drain();
  assert.deepEqual(calls.at(-1).urls, []);
  refs.dispose();
});

test('switching the composer and directory drops the previous repository, host listener and pending reads', async () => {
  const { ThreadRefDirectory } = load('state/ThreadRefDirectory.ets', { ...kit, GitHubReferences });
  const { ComposerBar } = load('components/ComposerBar.ets', {
    ...kit, PendingActionTracker: class { dispose() {} },
  });
  const directory = new ThreadRefDirectory();
  const pending = Promise.withResolvers();
  const listeners = new Set();
  const store = {
    hosts: [], activeSessionId: 'h/a', inForeground: true, isHostConnected: () => true,
    gitHubReferenceWatch: () => new referenceState.GitHubReferenceWatch(store.requestHost),
    gitStatusFor: (host, path) => path === '/one' ? { github: repo } : {},
    onHostEvent: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    requestHost: (host, method) => method === 'git.issue' ? pending.promise : Promise.resolve(null),
  };
  directory.sync(store, 'h', 'en', store.activeSessionId, '/one');
  const composer = open(ComposerBar, { session: { id: 'h/a' }, draft: { text: '#1' }, threadRefs: directory });
  try {
    assert.equal(composer.chips[0]?.url, issue(1));
    const ref = composer.chips[0];
    let changes = 0;
    directory.github.show([ref], () => changes++);
    store.activeSessionId = 'h/b';
    directory.sync(store, 'h', 'en', store.activeSessionId, '/two');
    composer.session = { id: 'h/b' };
    composer.bindReferences();
    assert.equal(listeners.size, 1);
    assert.deepEqual(composer.chips, []);
    pending.resolve(found(1));
    await drain();
    assert.equal(changes, 0);
    assert.equal(directory.github.lookup(ref), undefined);
  } finally {
    composer.aboutToDisappear();
    directory.dispose();
  }
  assert.equal(listeners.size, 0);
});

function referenceApp() {
  const { store } = openApp(new Map(), { ...referenceState, buildGitProjectPathParams, parseGitRepoStatus });
  const host = { ...store.hosts[0], addresses: [], platform: 'darwin', route: 'direct' };
  const client = store.clients.get(host.id);
  store.savedHosts.set(host.id, host);
  client.setConnected = client.cancelCalls = client.cancelRequest = () => {};
  for (const name of ['refreshHostAgents', 'refreshDevices', 'refreshArtifacts', 'syncRelayPrefer',
    'readChangingLists', 'loadHostList', 'loadSession', 'reportSession', 'refreshBots', 'refreshSshServers',
    'refreshPendingDiscovery', 'refreshHostSettings', 'refreshHostRemoteStatus', 'refreshStarState',
    'reconcileHostUpdateOnConnect', 'scheduleNotificationSync']) store[name] = () => {};
  store.activeSessionId = 'h1/s';
  const { ThreadRefDirectory } = load('state/ThreadRefDirectory.ets', { ...kit, GitHubReferences });
  const directory = new ThreadRefDirectory();
  const sync = folder => directory.sync(store, host.id, 'en', store.activeSessionId, folder);
  let generation = 0;
  const reconnect = (resumed = true) => {
    store.connections.get(host.id).connectionGeneration = ++generation;
    store.connected(host, resumed, 'phone');
  };
  return { store, host, client, directory, sync, reconnect };
}

test('a resumed or replaced connection reads the panel remote again before resolving numbers', async (t) => {
  const { store, client, directory, sync, reconnect } = referenceApp();
  t.after(() => directory.dispose());
  const reads = [];
  client.call = async req => {
    if (req.method !== 'git.status') return {};
    const pending = Promise.withResolvers();
    reads.push({ pending, params: req.params });
    const result = await pending.promise;
    const update = client.wire.receive({ type: 'response', id: req.id, result });
    store.receiveUpdate('h1', update);
    return update;
  };
  const status = github => ({ projectPath: '/work', repo: { root: '/work' }, remote: { github } });
  const first = store.watchPanelGit('h1', '/work');
  reads[0].pending.resolve(status(repo));
  await first;
  sync('/work');
  const links = () => urls('#2', directory.github.repository);
  assert.deepEqual(links(), [issue(2)]);
  for (const resumed of [true, false]) {
    const before = reads.length;
    store.hosts = [{ ...store.hosts[0], signal: 'reconnecting' }];
    sync('/work');
    reconnect(resumed);
    sync('/work');
    assert.deepEqual(links(), []);
    assert.equal(reads.length, before + 1);
    assert.deepEqual(reads.at(-1).params, { projectPath: '/work', watcher: 'panel' });
    reads.at(-1).pending.resolve(status({ owner: 'New', repo: 'remote' }));
    await drain();
    sync('/work');
    assert.deepEqual(links(), ['https://github.com/New/remote/issues/2']);
    store.receiveUpdate('h1', client.wire.receive({ type: 'event', event: { type: 'git.changed', status: status(repo) } }));
    sync('/work');
    assert.deepEqual(links(), [issue(2)]);
  }
  store.unwatchPanelGit('h1', '/work');
  reconnect();
  assert.equal(reads.length, 3);
});

function panelConnection(t, store) {
  const calls = [];
  const client = new HostSessions('h1', 'Mac', async raw => {
    const request = JSON.parse(raw);
    if (request.method === 'git.issue') {
      client.receive({ type: 'response', id: request.id, result: found(2) });
    } else {
      calls.push(request);
    }
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  t.after(() => client.close());
  const respond = (request, github) => {
    const projectPath = request.params.projectPath;
    const result = { projectPath, repo: { root: projectPath }, remote: { name: 'origin', github } };
    client.receive({ type: 'response', id: request.id, result });
  };
  return { calls, respond };
}

test('a folder change moves the panel watch once and ignores a previous visit’s late status', async (t) => {
  const { store, directory } = referenceApp();
  t.after(() => directory.dispose());
  const { calls, respond } = panelConnection(t, store);
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', kit);
  let folder = '/one';
  const view = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    sessionId: 'h1/s', store, strings: { language: 'en' }, threadRefs: directory,
    watchedGitHost: '', watchedGitFolder: '', seenChangesKey: 'seen', resolvedFolder: () => folder,
  });
  store.gitStatusByKey = { 'h1\n/two': { github: repo } };
  view.syncThreadRefs();
  view.syncPanelWatch();
  folder = '/two';
  view.syncThreadRefs();
  view.syncThreadRefs();
  assert.deepEqual(urls('#2', directory.github.repository), []);
  assert.deepEqual(calls.map(c => [c.method, c.params.projectPath]), [
    ['git.status', '/one'], ['git.unwatch', '/one'], ['git.status', '/two'],
  ]);
  folder = '/one';
  view.syncThreadRefs();
  respond(calls.at(-1), { owner: 'Current', repo: 'repo' });
  await drain();
  respond(calls[0], repo);
  await drain();
  view.syncThreadRefs();
  assert.deepEqual(urls('#2', directory.github.repository), ['https://github.com/Current/repo/issues/2']);
  view.releasePanelWatch();
});

test('long pressing a session or Bot request updates lists without replacing live GitHub cards', async (t) => {
  const { store, directory, sync } = referenceApp();
  t.after(() => directory.dispose());
  store.requestHost = async (_, method) => method === 'git.issue' ? found(2) : null;
  sync('/work');
  const [ref] = kit.extractComposerLinkChips('#2', repo);
  const refs = directory.github;
  refs.show([ref], ignore);
  await drain();
  const { ThreadRefDetailsSheet } = load('components/ThreadRefViews.ets', kit);
  store.sessions = [{ hostId: 'h1', id: 'h1/other', title: 'Session' }];
  store.botRequests = [{ hostId: 'h1', id: 'job', title: 'Job' }];
  for (const [kind, id, label] of [['session', 'other', 'Session'], ['request', 'job', 'Job']]) {
    const sheet = open(ThreadRefDetailsSheet, { directory, store, target: { kind, id }, language: 'en' });
    assert.equal(sheet.title(), label);
    assert.equal(directory.github?.lookup(ref)?.title, 'Keep <b>literal</b>');
    assert.equal(directory.github, refs);
  }
});

for (const segment of ['.', '..', '%2e', '%2e%2e', '%2E.']) {
  test(`a GitHub path containing ${segment} stays an ordinary link`, () => {
    const href = issue(1) + '/' + segment + '/../../../z/y/issues/2';
    assert.equal(kit.parseGitHubReference(href)?.key, undefined);
    assert.deepEqual(urls(href, repo), []);
    assert.equal(kit.parseGitHubReference(issue(1) + '?path=/../')?.url, issue(1));
  });
}

for (const [url, suffix] of [[pull(1), '/files'], [issue(1), '#issuecomment-1'], [pull(1), '?w=1']]) {
  test(`opening a loaded reference preserves ${suffix} from the clicked link only`, async (t) => {
    const href = url + suffix;
    const external = [];
    const { MarkdownText, GitHubReferenceSheet } = surfaces(external);
    const { refs, calls } = await page(method => method === 'git.pullRequest'
      ? { ...found(1).issue, url, head: 'topic', base: 'dev' } : found(1));
    t.after(() => refs.dispose());
    const { SessionDetailPage } = load('pages/SessionDetailPage.ets', kit);
    const view = Object.assign(Object.create(SessionDetailPage.struct.prototype), { openSheet() {} });
    refs.onOpen = link => view.openGitHub(link);
    const message = open(MarkdownText, {
      blocks: kit.parseMarkdown(`[first](${url}?view=first) [target](${href})`),
      palette: {}, language: 'en', threadRefs: { github: refs },
    });
    t.after(() => message.aboutToDisappear());
    all(message, 'Column')[0].onVisibleAreaChange[1](true);
    textOn(message);
    await drain();
    assert.deepEqual(calls.filter(c => c.url).map(c => c.url), [url]);
    controls(message).find(c => c.label === 'target').press();
    const sheet = open(GitHubReferenceSheet, { references: refs, url: view.activePrUrl, palette: {}, language: 'en' });
    t.after(() => sheet.aboutToDisappear());
    controls(sheet).find(c => c.label === 'Open on GitHub').press();
    assert.deepEqual(external, [href]);
    assert.equal(calls.filter(c => c.url).length, 1);
    controls(message).find(c => c.label.includes('Acme/demo#1')).press();
    assert.equal(view.activePrUrl, url + '?view=first');
  });
}

test('Changes asks for confirmation on a GitLab merge request and its external CI run', () => {
  const external = [];
  const { FullPullRequestSheet } = surfaces(external);
  const url = 'https://gitlab.com/a/b/-/merge_requests/3';
  const check = 'https://ci.example.org/build/42';
  const pr = { ...found(3).issue, url, head: 'topic', base: 'dev',
    checks: { state: 'pending', runs: [{ name: 'build', url: check, outcome: 'pending' }] } };
  const sheet = open(FullPullRequestSheet, { pr, palette: {}, language: 'en' });
  controls(sheet).find(c => c.label === 'Open on GitHub')?.press();
  controls(sheet).find(c => c.label.includes('build')).press();
  assert.deepEqual(external, [url, check]);
});

test('a message PR keeps external CI out of link confirmation', async (t) => {
  const external = [];
  const { GitHubReferenceSheet } = surfaces(external);
  const { refs } = await page(() => ({ ...found(4).issue, url: pull(4), head: 'topic', base: 'dev',
    checks: { state: 'pending', runs: [{ name: 'build', url: 'https://ci.example.org/build/42', outcome: 'pending' }] } }));
  t.after(() => refs.dispose());
  const sheet = open(GitHubReferenceSheet, { references: refs, url: pull(4), palette: {}, language: 'en' });
  t.after(() => sheet.aboutToDisappear());
  await drain();
  controls(sheet).find(c => c.label.includes('build')).press();
  assert.deepEqual(external, []);
  controls(sheet).find(c => c.label === 'Open on GitHub').press();
  assert.deepEqual(external, [pull(4)]);
});

test('resuming the same port retries a failed empty watch even after page disposal', async () => {
  const { store, directory, sync, reconnect } = referenceApp();
  const attempts = [];
  let offline = false;
  store.requestHost = async (_, method, params) => {
    if (method === 'git.watchReferences') {
      attempts.push(params.urls);
      if (offline) throw new Error('offline');
    }
    return found(2);
  };
  sync('/work');
  const refs = directory.github;
  refs.show(kit.extractComposerLinkChips(issue(2)), ignore);
  await drain();
  refs.flush();
  await drain();
  offline = true;
  directory.dispose();
  await drain();
  assert.deepEqual(attempts, [[issue(2)], []]);
  offline = false;
  reconnect();
  await drain();
  reconnect();
  await drain();
  assert.deepEqual(attempts, [[issue(2)], [], []]);
});

test('a failed watch retries only the latest visible URLs on resume and on a fresh port', async (t) => {
  const { store, directory, sync, reconnect } = referenceApp();
  t.after(() => directory.dispose());
  const attempts = [];
  const pending = Promise.withResolvers();
  store.requestHost = async (_, method, params) => {
    if (method === 'git.watchReferences') {
      attempts.push(params.urls);
      if (attempts.length === 1) await pending.promise;
      if (attempts.length === 2) throw new Error('connection lost');
      return null;
    }
    return found(Number(params.url.split('/').pop()));
  };
  sync('/work');
  for (const n of [1, 2, 3]) {
    directory.github.show(kit.extractComposerLinkChips(issue(n)), ignore);
    await drain();
    directory.github.flush();
  }
  pending.resolve();
  await drain();
  reconnect();
  await drain();
  reconnect(false);
  await drain();
  assert.deepEqual(attempts, [[issue(1)], [issue(3)], [issue(3)], [issue(3)]]);
});

test('closing a page offline clears the resumed port and ignores a late acknowledgement', async () => {
  const { store, client, directory, sync, reconnect } = referenceApp();
  const attempts = [];
  const first = Promise.withResolvers();
  client.close = () => {};
  store.requestHost = async (_, method, params) => {
    if (method !== 'git.watchReferences') return found(2);
    attempts.push(params.urls);
    if (attempts.length === 1) await first.promise;
    return null;
  };
  sync('/work');
  directory.github.show(kit.extractComposerLinkChips(issue(2)), ignore);
  await drain();
  directory.github.flush();
  store.closeClient('h1');
  directory.dispose();
  assert.deepEqual(attempts, [[issue(2)]]);
  store.clients.set('h1', client);
  reconnect();
  await drain();
  first.resolve();
  await drain();
  reconnect();
  await drain();
  assert.deepEqual(attempts, [[issue(2)], []]);
});

function visibleGitNumber(t, directory) {
  const { MarkdownText } = surfaces([]);
  const message = open(MarkdownText, {
    blocks: kit.parseMarkdown('#2'), palette: {}, language: 'en', threadRefs: { github: directory.github },
  });
  t.after(() => message.aboutToDisappear());
  all(message, 'Column')[0].onVisibleAreaChange[1](true);
  return async () => {
    textOn(message);
    await drain();
    return textOn(message);
  };
}

for (const source of ['git.status', 'git.changed']) {
  test(`stale ${source} keeps counts but only a fresh remote turns #2 into a card`, async t => {
    const { store, client, directory, sync } = referenceApp();
    t.after(() => directory.dispose());
    store.requestHost = async (_, method) => method === 'git.issue' ? found(2) : null;
    const deliver = stale => {
      const status = { projectPath: '/work', repo: { root: '/work' }, changes: { staged: 2 }, remote: { github: repo }, stale };
      const update = client.wire.receive(source === 'git.status'
        ? { type: 'response', id: client.wire.gitStatus('/work').id, result: status }
        : { type: 'event', event: { type: 'git.changed', status } });
      store.receiveUpdate('h1', update);
      sync('/work');
      assert.equal(store.gitStatusFor('h1', '/work').changeCount, 2);
    };
    deliver(true);
    const render = visibleGitNumber(t, directory);
    assert.equal(await render(), '#2');
    assert.equal(directory.github.repository, undefined);
    deliver(false);
    assert.match(await render(), /Keep <b>literal<\/b> open/);
  });
}

test('manual Changes refresh resolves #2 in an already open session', async t => {
  const { store, directory, sync } = referenceApp();
  t.after(() => directory.dispose());
  const { calls, respond } = panelConnection(t, store);
  const first = store.watchPanelGit('h1', '/work');
  respond(calls[0], undefined);
  await first;
  sync('/work');
  const render = visibleGitNumber(t, directory);
  assert.equal(await render(), '#2');
  const refreshed = store.gitFullStatus('h1', '/work');
  assert.deepEqual(calls.at(-1).params, { projectPath: '/work' });
  respond(calls.at(-1), repo);
  assert.deepEqual((await refreshed).remote.github, repo);
  sync('/work');
  assert.match(await render(), /Keep <b>literal<\/b> open/);
});

test('resuming a panel keeps its change count while waiting for a new remote', async t => {
  const { store, client, directory, reconnect } = referenceApp();
  t.after(() => directory.dispose());
  await store.watchPanelGit('h1', '/work');
  const status = { projectPath: '/work', repo: { root: '/work' }, head: { branch: 'main', oid: 'abc' },
    changes: { staged: 2, unstaged: 1 }, remote: { github: repo } };
  store.receiveUpdate('h1', client.wire.receive({ type: 'event', event: { type: 'git.changed', status } }));
  const { github, ...before } = store.gitStatusFor('h1', '/work');
  assert.deepEqual(github, repo);
  assert.equal(before.changeCount, 3);
  reconnect(true);
  const waiting = store.gitStatusFor('h1', '/work');
  assert.equal(waiting?.changeCount, 3);
  assert.deepEqual(waiting, before);
});

test('Git watches keep an open card and leave the reference list alone on a host metadata update', async t => {
  const { store, host, directory, sync, reconnect } = referenceApp();
  t.after(() => directory.dispose());
  reconnect(false);
  const lists = [];
  store.requestHost = async (_, method, params) => {
    if (method === 'git.watchReferences') {
      lists.push(params.urls);
      throw new Error('unavailable');
    }
    return found(2);
  };
  await store.watchPanelGit('h1', '/work');
  store.receiveUpdate('h1', { gitStatus: { projectPath: '/work', github: repo } });
  sync('/work');
  const render = visibleGitNumber(t, directory);
  assert.match(await render(), /Keep <b>literal<\/b> open/);
  directory.github.flush();
  await drain();
  store.connected({ ...host, name: 'Updated' }, true, 'phone');
  sync('/work');
  assert.match(await render(), /Keep <b>literal<\/b> open/);
  assert.deepEqual(lists, [[issue(2)]]);
});

test('a network probe followed by a host rename keeps GitHub status and watches intact until a real welcome', async t => {
  const { store, host, directory, sync } = referenceApp();
  t.after(() => directory.dispose());
  const liveLink = store.connections.get(host.id);
  liveLink.connectionGeneration = 1;
  liveLink.welcomeGeneration = 1;
  store.connected(host, false, 'phone');

  const watchLists = [];
  store.requestHost = async (_, method, params) => {
    if (method === 'git.watchReferences') {
      watchLists.push(params.urls);
      return null;
    }
    return found(2);
  };
  await store.watchPanelGit('h1', '/work');
  store.receiveUpdate('h1', { gitStatus: { projectPath: '/work', github: repo } });
  sync('/work');
  const render = visibleGitNumber(t, directory);
  assert.match(await render(), /Keep <b>literal<\/b> open/);
  directory.github.flush();
  await drain();
  assert.deepEqual(watchLists, [[issue(2)]]);

  // Network switch path probe increments connectionGeneration without a new welcome.
  liveLink.connectionGeneration = 2;
  store.connected({ ...host, name: 'Renamed After Probe' }, true, 'phone');
  sync('/work');
  assert.deepEqual(store.gitStatusFor('h1', '/work')?.github, repo);
  assert.match(await render(), /Keep <b>literal<\/b> open/);
  directory.github.flush();
  await drain();
  assert.deepEqual(watchLists, [[issue(2)]]);

  // A genuine new welcome handshake advances welcomeGeneration and resets Git watches for re-sync.
  liveLink.connectionGeneration = 3;
  liveLink.welcomeGeneration = 2;
  store.connected({ ...host, name: 'Reconnected' }, true, 'phone');
  assert.equal(store.gitStatusFor('h1', '/work')?.github, undefined);
});

test('a PR sheet can retry a failed read immediately after reopening', async () => {
  const external = [];
  const { GitHubReferenceSheet } = surfaces(external);
  const pending = Promise.withResolvers();
  let count = 0;
  const { refs } = await page(method => method === 'git.avatarUrl' ? null : ++count === 1 ? pending.promise :
    { ...found(5).issue, url: pull(5), state: 'open', title: 'Recovered' });
  const show = () => open(GitHubReferenceSheet, { references: refs, url: pull(5), palette: {}, language: 'en' });
  const first = show();
  assert.match(textOn(first), /Loading details/);
  pending.reject(new Error('timeout'));
  await drain();
  assert.match(textOn(first), /Could not load details/);
  first.aboutToDisappear();
  const next = show();
  await drain();
  assert.equal(count, 1);
  controls(next).find(c => c.label === 'Open on GitHub').press();
  assert.deepEqual(external, [pull(5)]);
  const retry = controls(next).find(c => c.label === 'Retry');
  retry.press();
  retry.press();
  assert.match(textOn(next), /Loading details/);
  await drain();
  assert.equal(count, 2);
  assert.match(textOn(next), /Recovered/);
  next.aboutToDisappear();
  refs.dispose();
});

test('an offline PR sheet distinguishes hosts without detail support', async () => {
  const { HostCallError } = await import('../../../entry/src/main/ets/state/HostSessions.ts');
  const { GitHubReferenceSheet } = surfaces([]);
  const { refs } = await page(() => { throw new HostCallError('unknown_method', 'unsupported'); });
  refs.setActive(false);
  const sheet = open(GitHubReferenceSheet, { references: refs, url: pull(5), palette: {}, language: 'en' });
  assert.match(textOn(sheet), /Computer offline/);
  refs.setActive(true);
  await drain();
  assert.match(textOn(sheet), /does not support/);
  assert.match(textOn(sheet), /Open on GitHub/);
  sheet.aboutToDisappear();
  refs.dispose();
});
