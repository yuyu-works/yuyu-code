// Cases ported from Kettu's `src/shared/thread-refs.test.ts`, then how a reply's Markdown carries them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { all, load } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';

const {
  encodeBase64Url, isBareThreadRefLabel, markdownSpans, ownHostIdOf, parseInlineThreadRef, parseMarkdown, parseThreadRefLink, placeThreadRefs,
  requestRefMark, sessionRefMark, ThreadRefIndex,
} = kit;

const SESSION = '4f0d6c2e-6a1b-4c55-9a7e-0f3b8f2d9c11';
const OTHER = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
const REQUEST = 'req-fb4e94798588';
const HOST = '0123456789abcdef0123456789abcdef';
const HERE = 'here';

const session = (changes = {}) => {
  const hostId = changes.hostId ?? HERE;
  return { id: `${hostId}/${SESSION}`, hostId, status: 'ready', attention: 'none', pendingRequestCount: 0, ...changes };
};
const request = (changes = {}) =>
  ({ id: REQUEST, hostId: HERE, status: 'queued', updatedAt: 1, ...changes });
const index = (sessions, requests) => {
  const out = new ThreadRefIndex();
  out.setSessions([sessions]);
  out.setRequests(requests);
  return out;
};

test('a link names a session or a request, alone or with its computer', () => {
  assert.deepEqual(parseThreadRefLink(`kettu://session/${SESSION}`), { kind: 'session', id: SESSION });
  assert.deepEqual(parseThreadRefLink(`kettu://request/${HOST}/${REQUEST}`),
    { kind: 'request', id: REQUEST, hostId: HOST });
});

test('any other form of link is refused', () => {
  for (const href of [
    'kettu://session/',
    `kettu://session//${SESSION}`,
    `kettu://session/${HOST}/${SESSION}/more`,
    'kettu://session/../settings',
    'kettu://session/%2e%2e',
    `kettu://session/${SESSION}?prompt=run`,
    `kettu://session/${SESSION}#x`,
    'kettu://request/req-fb4e9479',
    'kettu://request/req-FB4E94798588',
    `kettu://project/${SESSION}`,
    `https://session/${SESSION}`,
  ]) {
    assert.equal(parseThreadRefLink(href), null, href);
  }
});

test('inline code is a reference only for a record that is listed', () => {
  const listed = index([session()], [request()]);
  const promoted = (code) => {
    const target = parseInlineThreadRef(code);
    return target && listed.find(target, HERE);
  };
  assert.equal(promoted(SESSION)?.session?.id, `${HERE}/${SESSION}`);
  assert.equal(promoted(SESSION.toUpperCase())?.session?.id, `${HERE}/${SESSION}`);
  assert.equal(promoted(REQUEST)?.request?.id, REQUEST);
  assert.equal(promoted(OTHER), null);
  assert.equal(promoted('req-000000000000'), null);
  for (const code of ['c55724297a', 'c557242', 'fb4e94798588', 'constructor', `see ${REQUEST}`,
    `${REQUEST}\n${SESSION}`]) {
    assert.equal(parseInlineThreadRef(code), null, code);
  }
});

test('a session off the list is known by the request it worked on', () => {
  const target = parseThreadRefLink(`kettu://session/${SESSION}`);
  const work = request({ sessionId: SESSION, status: 'delivered' });
  assert.deepEqual(index([], [work]).find(target, HERE), { hostId: HERE, session: undefined, request: work });
  // The live attempt goes before the ones it replaced.
  const old = request({ id: 'req-000000000001', sessionId: SESSION, updatedAt: 9, supersededBy: REQUEST });
  assert.equal(index([], [work, old]).find(target, HERE).request, work);
});

test('a link that names a computer is held to it, and one that names none starts at its own', () => {
  const named = parseThreadRefLink(`kettu://session/${HOST}/${SESSION}`);
  assert.equal(index([session({ hostId: HOST })], []).find(named, HERE)?.hostId, HOST);
  assert.equal(index([session()], []).find(named, HERE), null);
  const bare = parseThreadRefLink(`kettu://session/${SESSION}`);
  assert.equal(index([session({ hostId: HOST }), session()], []).find(bare, HERE)?.hostId, HERE);
  // A request is known by the computer that keeps it and by the one its work runs on.
  const work = request({ targetHostId: HOST });
  assert.equal(index([], [work]).find(parseThreadRefLink(`kettu://request/${HOST}/${REQUEST}`), HERE)?.hostId, HOST);
  assert.equal(index([], [work]).find(parseThreadRefLink(`kettu://request/${HERE}/${REQUEST}`), HERE)?.hostId, HOST);
  assert.equal(index([], [work]).find(parseThreadRefLink(`kettu://request/other/${REQUEST}`), HERE), null);
});

test('a link may name a computer by the id it has for itself', async () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => i);
  const app = encodeBase64Url(key);
  const own = createHash('sha256').update(key).digest('hex').slice(0, 32);
  assert.equal(await ownHostIdOf(app), own);
  assert.equal(await ownHostIdOf('demo-mac'), null);

  const there = session({ hostId: app });
  const listed = (requests, sessions = [there, session()]) => {
    const out = index(sessions, requests);
    out.setHostIds(new Map([[own, app]]));
    return out;
  };
  const named = (name) => parseThreadRefLink(`kettu://session/${name}/${SESSION}`);
  assert.equal(listed([]).find(named(own), HERE)?.session, there);
  assert.equal(listed([]).find(named(app), HERE)?.session, there);
  assert.equal(listed([]).find(named(HOST), HERE), null);
  // Work that another computer keeps names the one it runs on the same way.
  const work = request({ targetHostId: own, sessionId: SESSION });
  for (const name of [own, app, HERE]) {
    assert.deepEqual(listed([work]).find(parseThreadRefLink(`kettu://request/${name}/${REQUEST}`), HERE),
      { hostId: app, session: there, request: work }, name);
  }
  assert.equal(listed([work], []).find(named(own), HERE)?.request, work);
});

test('only a label that is an id, a link or empty gives way to the live title', () => {
  const target = parseThreadRefLink(`kettu://request/${REQUEST}`);
  for (const label of ['', ' ', REQUEST, SESSION, `kettu://request/${REQUEST}`]) {
    assert.equal(isBareThreadRefLabel(label, target), true, label);
  }
  assert.equal(isBareThreadRefLabel('the review I started', target), false);
});

test('each request status has its mark', () => {
  for (const [status, mark] of [
    ['queued', 'queued'], ['waiting_host', 'queued'], ['received', 'running'], ['running', 'running'],
    ['waiting_user', 'waiting'], ['approval_timeout', 'waiting'], ['delivered', 'done'], ['failed', 'failed'],
    ['cancelled', 'idle'], ['expired', 'idle'],
  ]) {
    assert.equal(requestRefMark(request({ status })), mark, status);
  }
  const delivered = (delivery) =>
    requestRefMark(request({ status: 'delivered', delivery: { summary: '', checks: [], reportedAt: 1, ...delivery } }));
  const merge = (state) => [{ kind: 'pr', state: 'done' }, { kind: 'merge', state }];
  assert.equal(delivered({ steps: [] }), 'waiting');
  assert.equal(delivered({ steps: [], choice: 'merge' }), 'done');
  assert.equal(delivered({ steps: [], empty: true }), 'done');
  assert.equal(delivered({ steps: merge('failed') }), 'waiting');
  assert.equal(delivered({ steps: merge('todo') }), 'done');
  assert.equal(delivered({ steps: merge('todo'), stoppedAt: 2 }), 'waiting');
  assert.equal(delivered({ steps: merge('todo'), stoppedAt: 2, held: true }), 'done');
  assert.equal(delivered({ steps: merge('todo'), stoppedAt: 2, passedAt: 3 }), 'done');
  assert.equal(delivered({ steps: merge('failed'), passedInChat: true }), 'done');
  assert.equal(delivered({ steps: [], passedInChat: true }), 'done');
  assert.equal(delivered({ steps: merge('failed'), stoppedAt: 2, triaging: true }), 'done');
  assert.equal(delivered({ steps: merge('done'), stoppedAt: 2 }), 'done');
});

test('each session status has its mark, read from the summary a host sends', () => {
  const live = new LiveSessions(HERE, 'Here');
  const mark = (changes) => sessionRefMark(live.mapSummary({
    id: SESSION, agentId: 'claude-code', projectPath: '/p', title: 't', status: 'ready', attention: 'none',
    permissionCount: 0, updatedAt: 1, ...changes,
  }));
  for (const [changes, expected] of [
    [{}, 'idle'],
    [{ status: 'closed', attention: 'unread' }, 'idle'],
    [{ status: 'starting' }, 'running'],
    [{ status: 'running' }, 'running'],
    [{ status: 'running', phase: 'waiting_background' }, 'background'],
    [{ status: 'running', phase: 'waiting_background', stillRunning: null }, 'idle'],
    [{ stillRunning: { commands: 1, subagents: 0 } }, 'background'],
    [{ stillRunning: { commands: 0, subagents: 0 } }, 'idle'],
    [{ interrupted: { reason: 'restart' } }, 'interrupted'],
    [{ interrupted: null }, 'idle'],
    [{ status: 'running', permissionCount: 1 }, 'waiting'],
    [{ status: 'awaiting_permission' }, 'waiting'],
    [{ status: 'auth_required' }, 'waiting'],
    [{ status: 'failed' }, 'failed'],
    [{ attention: 'error' }, 'failed'],
  ]) {
    assert.equal(mark(changes), expected, JSON.stringify(changes));
  }
});

const view = { mark: 'running', spoken: 'Running', title: 'Live title', dim: false };
const lookup = {
  view: (target) => target.id === SESSION || target.id === REQUEST
    ? (target.hostId === HOST ? { ...view, hostName: 'Studio' } : view) : null,
  notListed: () => 'not listed',
};
const shown = (markdown) => placeThreadRefs(markdownSpans(markdown), lookup)
  .map(span => span.threadRef?.role === 'mark' ? '[*]' : span.text).join('');

test('references take the place of links and ids in a reply', () => {
  assert.equal(shown(`See [](kettu://session/${SESSION}).`), 'See [*]Live title.');
  assert.equal(shown(`See [\`${SESSION}\`](kettu://session/${SESSION}).`), 'See [*]Live title.');
  assert.equal(shown(`See <kettu://session/${SESSION}>.`), 'See [*]Live title.');
  assert.equal(shown(`See [the **first** pass](kettu://session/${HOST}/${SESSION}).`),
    'See [*]the first pass · Studio.');
  assert.equal(shown(`Queued as \`${REQUEST}\`.`), 'Queued as [*]Live title.');
});

test('other links, unknown ids, hashes and fenced code stay as they were', () => {
  const untouched = [
    `\`${OTHER}\` and \`c55724297a\` and \`req-000000000000\``,
    `[words](kettu://session/${SESSION}?prompt=run)`,
    '[bad](javascript:alert(1)) [web](https://kettu.sh)',
    `kettu://session/${SESSION}`,
  ];
  for (const markdown of untouched) {
    assert.deepEqual(placeThreadRefs(markdownSpans(markdown), lookup), markdownSpans(markdown), markdown);
  }
  assert.equal(parseMarkdown(`\`\`\`\n${SESSION}\n\`\`\``)[0].code, SESSION);
  assert.equal(shown(`[my words](kettu://session/${OTHER})`), 'my words · not listed');
  // Outside a thread a link is its words alone.
  assert.deepEqual(placeThreadRefs(markdownSpans(`[my words](kettu://session/${SESSION})`)),
    [{ text: 'my words', style: 'plain' }]);
});

test('running marks follow rendered UTF-16 offsets and live status in replies and sent messages', () => {
  const { MarkdownText } = load('components/MarkdownText.ets', kit);
  const page = new MarkdownText.struct();
  let mark = 'running';
  page.threadRefs = {
    github: {},
    view: target => ({ ...view, mark: target.id === REQUEST ? 'background' : mark }),
  };
  const spans = markdownSpans(
    `😀\`x\`[go](https://example.org)[A **B**](kettu://session/${SESSION})\`${REQUEST}\` \`${SESSION}\``,
  );
  const positions = () => page.refRanges(spans, 16, false, false)
    .filter(range => range.mark === 'running').map(range => range.start);
  // A surrogate pair, padded code, then a symbol and a narrow space before the link.
  const first = '😀 x '.length + 2 + ' go'.length;
  const second = first + '*A B*Live title '.length;
  for (const user of [false, true]) {
    page.user = user;
    mark = 'running';
    assert.deepEqual(positions(), [first, second]);
    mark = 'done';
    assert.deepEqual(positions(), []);
  }
});

test('a mark moves when inline math changes from padded text to an image or an error', () => {
  const { MarkdownText } = load('components/MarkdownText.ets', kit);
  const page = new MarkdownText.struct();
  page.threadRefs = lookup;
  const spans = [{ style: 'code', inlineMath: true, text: 'a+b' }, ...markdownSpans(`\`${SESSION}\``)];
  const range = () => page.refRanges(spans, 16, false, false)[0];
  page.inlineMathPixelMap = () => undefined;
  page.inlineMathIsParseError = () => false;
  assert.equal(range().start, 5);
  page.inlineMathPixelMap = () => ({});
  assert.equal(range().start, 1);
  page.inlineMathPixelMap = () => undefined;
  page.inlineMathIsParseError = () => true;
  assert.equal(range().start, 3);
  assert.equal(range().end, 3 + '*Live title'.length);
});

test('reflow measures only running placeholders and drops obsolete positions', () => {
  const text = { RectWidthStyle: { TIGHT: 0 }, RectHeightStyle: { TIGHT: 0 } };
  const { RunningThreadRefs } = load('components/RunningThreadRefs.ets', { text, LIGHT_PALETTE: { fox: 'orange' } });
  const measured = [];
  let rect = { left: 80, bottom: 60 };
  const layout = {
    getRectsForRange(range) {
      measured.push(range);
      return [{ rect }];
    },
  };
  const ranges = [{ start: 0, end: 4, mark: 'background' }, { start: 5, end: 16, mark: 'running' }];
  const layer = Object.assign(new RunningThreadRefs.struct(), {
    press: { controller: { getLayoutManager: () => layout }, ranges: () => ranges },
    sizeFp: 10,
    getUIContext: () => ({ px2vp: px => px / 2, fp2px: fp => fp * 3 }),
    content() {},
  });
  const reflow = () => all(layer, 'Stack')[0].onSizeChange[0]();
  reflow();
  assert.deepEqual(measured, [{ start: 5, end: 6 }]);
  assert.deepEqual(layer.marks, [{ x: 40, y: 15 }]);
  // None ignores the wrapper but still lets its canvas intercept the link underneath.
  assert.deepEqual(all(layer, 'TurnDots')[0].hitTestBehavior, ['HitTestMode.BLOCK_DESCENDANTS']);
  rect = { left: 0, bottom: 120 };
  layer.sizeFp = 12;
  reflow();
  assert.deepEqual(layer.marks, [{ x: 0, y: 42 }]);
  ranges[1].mark = 'done';
  reflow();
  assert.deepEqual(layer.marks, []);
});

test('layout without a bound text controller leaves no running marks', () => {
  const { RunningThreadRefs } = load('components/RunningThreadRefs.ets', { LIGHT_PALETTE: { fox: 'orange' } });
  const layer = new RunningThreadRefs.struct();
  all(layer, 'Stack')[0].onSizeChange[0]();
  assert.deepEqual(layer.marks, []);
});
