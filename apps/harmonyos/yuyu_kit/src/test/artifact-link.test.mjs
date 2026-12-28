import test from 'node:test';
import assert from 'node:assert/strict';
import {
  artifactLinkHostStatus,
  classifyMarkdownLink,
  containsArtifactLink,
  formatArtifactPlace,
  markdownSpans,
  parseArtifactLink,
  parseArtifactPlace,
  parseCanvasDocument,
  parseExternalDeepLink,
  parseMarkdown,
  parseSlidesDeck,
  parseWorkbookDocument,
  resolveArtifactLinkOnHosts,
  resolveCanvasInitialTarget,
  resolveDocumentTargetBlockIndex,
  resolvePageInitialFile,
  resolveSheetInitialTarget,
  resolveSlideInitialIndex,
  unnamedArtifactId,
} from '../main/ets/index.ts';
import * as inlineMath from '../../../entry/src/main/ets/state/InlineMathCache.ts';
import * as kit from '../main/ets/index.ts';
import {
  artifactFrameLoadFailedText,
  artifactLinkNoticeText,
  artifactLinkSwitchedHostText,
  unnamedArtifactText,
} from '../../../entry/src/main/ets/yuyu/YuyuArtifactLinkText.ts';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { load, open, textOn } from './ets-page.mjs';

const ART_ID = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3';

test('parseArtifactLink parses bare IDs and all place shapes and round-trips formatArtifactPlace', () => {
  const bare = parseArtifactLink(`kettu://artifact/${ART_ID}`);
  assert.deepEqual(bare, { artifactId: ART_ID, place: null });

  const cases = [
    { path: 'page/home', expected: { kind: 'page', id: 'home' } },
    { path: 'frame/rewards', expected: { kind: 'frame', id: 'rewards' } },
    { path: 'frame/callback', expected: { kind: 'frame', id: 'callback' } },
    { path: 'file/pages/pricing%20v2.html', expected: { kind: 'file', path: 'pages/pricing v2.html' } },
    { path: 'section/overview', expected: { kind: 'section', slug: 'overview' } },
    { path: 'section/%E7%AC%AC%E4%B8%80%E7%AB%A0/2-hello', expected: { kind: 'section', slug: '第一章', paragraph: { number: 2, slug: 'hello' } } },
    { path: 'slide/3-metrics', expected: { kind: 'slide', slide: { number: 3, slug: 'metrics' } } },
    { path: 'range/Q1%20Sales/B2:D8', expected: { kind: 'range', sheet: 'Q1 Sales', range: 'B2:D8' } },
    { path: 'range/Sheet1/C5', expected: { kind: 'range', sheet: 'Sheet1', range: 'C5' } },
  ];

  for (const c of cases) {
    const parsed = parseArtifactLink(`kettu://artifact/${ART_ID}/${c.path}`);
    assert.ok(parsed, `should parse ${c.path}`);
    assert.equal(parsed.artifactId, ART_ID);
    assert.deepEqual(parsed.place, c.expected);
    const formatted = formatArtifactPlace(parsed.place);
    assert.equal(formatted, c.path);
    assert.deepEqual(parseArtifactPlace(formatted), c.expected);
  }
});

test('parseArtifactLink rejects unsafe paths, queries, fragments, and non-artifact routes', () => {
  const invalid = [
    `kettu://artifact/${ART_ID}/`,
    `kettu://artifact/${ART_ID}?foo=1`,
    `kettu://artifact/${ART_ID}#top`,
    `kettu://artifact/${ART_ID}/file/../secret.html`,
    `kettu://artifact/${ART_ID}/file/%2e%2e/secret.html`,
    `kettu://artifact/${ART_ID}/file//index.html`,
    `kettu://artifact/${ART_ID}/frame/a%2Fb`,
    `kettu://artifact/${ART_ID}/slide/0`,
    `kettu://artifact/${ART_ID}/section/intro/0`,
    `kettu://artifact/${ART_ID}/range/Sheet1/A0`,
    `kettu://artifact/${ART_ID}/range/Sheet1/A1:B2:C3`,
    `kettu://artifact/${ART_ID}/range/Sheet1/b2:c4`,
    `kettu://artifact/${ART_ID}/unknown/x`,
    'kettu://callback?code=123',
    'kettu://artifact/bad id',
  ];
  for (const url of invalid) {
    assert.equal(parseArtifactLink(url), null, `should reject ${url}`);
    assert.equal(classifyMarkdownLink(url).kind, 'unopened', `classifyMarkdownLink should keep ${url} unopened`);
  }
  assert.equal(parseArtifactLink(`kettu://session/${ART_ID}`), null);
  assert.equal(classifyMarkdownLink(`kettu://session/${ART_ID}`).kind, 'thread');
});

test('markdown parser links valid markdown, autolink, and bare artifact URLs while ignoring unsafe ones', () => {
  const md = `See [Points (18 frames)](kettu://artifact/${ART_ID}/frame/rewards) and bare kettu://artifact/${ART_ID}/slide/2-summary. Also <kettu://artifact/${ART_ID}/page/flow>.`;
  assert.equal(containsArtifactLink(md), true);
  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, 'paragraph');
  const links = blocks[0].spans.filter(s => s.style === 'link');
  assert.equal(links.length, 3);
  assert.deepEqual(links[0], {
    text: 'Points (18 frames)',
    style: 'link',
    url: `kettu://artifact/${ART_ID}/frame/rewards`,
    linkKind: 'artifact',
  });
  assert.deepEqual(links[1], {
    text: `kettu://artifact/${ART_ID}/slide/2-summary`,
    style: 'link',
    url: `kettu://artifact/${ART_ID}/slide/2-summary`,
    linkKind: 'artifact',
  });
  assert.deepEqual(links[2], {
    text: `kettu://artifact/${ART_ID}/page/flow`,
    style: 'link',
    url: `kettu://artifact/${ART_ID}/page/flow`,
    linkKind: 'artifact',
  });

  const unsafeSpans = markdownSpans(`Ignore [bad](kettu://artifact/${ART_ID}/file/../secret.html) and kettu://callback?code=1`);
  assert.equal(unsafeSpans.some(s => s.linkKind === 'artifact'), false);
  assert.equal(containsArtifactLink(`Only bad kettu://artifact/${ART_ID}/file/../secret.html`), false);
});

// Models are given links under the first scheme, and people copy them under the second.
for (const scheme of ['kettu', 'yuyu']) {
  const address = `${scheme}://artifact/${ART_ID}`;
  const frame = `${address}/frame/rewards`;

  test(`a ${scheme}:// link in a reply opens an artifact and nothing else`, () => {
    assert.deepEqual(classifyMarkdownLink(address), { kind: 'artifact', url: address });
    assert.deepEqual(parseArtifactLink(address), { artifactId: ART_ID, place: null });
    assert.deepEqual(parseArtifactLink(frame), { artifactId: ART_ID, place: { kind: 'frame', id: 'rewards' } });
    const others = [
      `${scheme}://artifact/`,
      `${scheme}://artifact/-bad`,
      `${address}?x=1`,
      `${address}/file/../secret.html`,
      `${address}/slide/0`,
      `${scheme}://pairing?d=1`,
      `${scheme}://provider/import?name=x`,
    ];
    for (const url of others) {
      assert.equal(parseArtifactLink(url), null, url);
      assert.equal(classifyMarkdownLink(url).kind, 'unopened', url);
    }
    assert.equal(parseArtifactLink(`${scheme}://session/${ART_ID}`), null);
    assert.equal(classifyMarkdownLink(`${scheme}://session/${ART_ID}`).kind, 'thread');
    const malformed = `见 ${address}/file/../secret.html 和 ${scheme}://artifact/-bad`;
    assert.equal(containsArtifactLink(malformed), false);
    assert.deepEqual(markdownSpans(malformed), [{ text: malformed, style: 'plain' }]);
  });

  test(`a ${scheme}:// address without a name links up to its end and asks for the title`, () => {
    const texts = [
      `看${frame}。`,
      `See ${frame}, then go on.`,
      `(${frame})`,
      `**${frame}**`,
      `<${frame}>`,
      `[${frame}](${frame})`,
    ];
    for (const text of texts) {
      assert.equal(containsArtifactLink(text), true, text);
      const links = parseMarkdown(text)[0].spans.filter(s => s.style === 'link');
      assert.deepEqual(links.map(s => [s.url, s.linkKind, unnamedArtifactId(s)]), [[frame, 'artifact', ART_ID]], text);
    }
  });

  test(`a ${scheme}:// link keeps the name it has, and code stays as it is`, () => {
    const named = parseMarkdown(`[报告 \\[v2\\]](${frame}) 好了`)[0].spans[0];
    assert.deepEqual(named, { text: '报告 [v2]', style: 'link', url: frame, linkKind: 'artifact' });
    assert.equal(unnamedArtifactId(named), '');
    assert.deepEqual(parseMarkdown(`\`${frame}\``)[0].spans, [{ text: frame, style: 'code' }]);
    const fence = parseMarkdown(['```', frame, '```'].join('\n'))[0];
    assert.equal(fence.kind, 'code');
    assert.equal(fence.code.trim(), frame);
  });
}

test('a link that is only an address says the title, which is read while the link is on screen', async () => {
  const { ArtifactTitles } = load('state/ArtifactTitles.ets', { unnamedArtifactText, AppStorage: { setOrCreate() {} } });
  const artifactTitles = new ArtifactTitles();
  const plain = () => '';
  const { MarkdownText } = load('components/MarkdownText.ets', {
    ...kit, artifactTitles, ...inlineMath, $r: plain, scaledFont: plain, themeCodeFontFamily: plain, themeProseFontFamily: plain,
    inlineMathStore: { ensureStorageInitialized() {} },
  });
  const app = openApp();
  app.store.attachArtifactTitles(artifactTitles);
  app.answers['artifacts.list'] = { artifacts: [{ id: ART_ID, title: '设计稿', hostId: 'h1' }] };
  const reads = () => app.calls.filter(call => call.method === 'artifacts.list').length;
  const settled = () => new Promise(resolve => setTimeout(resolve, 5));
  const reply = (text) => open(MarkdownText, { blocks: parseMarkdown(text), palette: {}, language: 'zh-CN' });

  const named = reply(`[报告](yuyu://artifact/${ART_ID})`);
  await settled();
  assert.match(textOn(named), /报告/);
  assert.equal(reads(), 0);

  const page = reply(`看 kettu://artifact/${ART_ID}/frame/rewards 和 yuyu://artifact/gone。`);
  assert.match(textOn(page), /看\s+产物\s+和\s+产物\s+。/);
  await settled();
  assert.match(textOn(page), /看\s+设计稿\s+和\s+产物\s+。/);
  // The live artifacts and the deleted ones, which are read again only after a change.
  assert.equal(reads(), 2);
  page.aboutToDisappear();
  reply(`<kettu://artifact/${ART_ID}>`);
  await settled();
  assert.equal(reads(), 2);
  app.store.receiveUpdate('h1', { artifactsChanged: true });
  await settled();
  assert.equal(reads(), 4);
});

test('parseExternalDeepLink recognizes valid kettu://artifact links and rejects malformed ones', () => {
  const valid = parseExternalDeepLink(`kettu://artifact/${ART_ID}/frame/rewards`);
  assert.deepEqual(valid, {
    kind: 'artifact',
    rawUri: `kettu://artifact/${ART_ID}/frame/rewards`,
    artifactId: ART_ID,
    artifactPlace: 'frame/rewards',
  });
  assert.equal(parseExternalDeepLink(`kettu://artifact/${ART_ID}/file/../secret.html`), null);
});

test('an artifact link from outside opens under the schemes of the app, and a malformed one is passed on', () => {
  for (const scheme of ['yuyu', 'YUYU', 'com.anzhiyu.yuyucode.harmonyos']) {
    assert.deepEqual(parseExternalDeepLink(`${scheme}://artifact/${ART_ID}/frame/rewards`), {
      kind: 'artifact',
      rawUri: `kettu://artifact/${ART_ID}/frame/rewards`,
      artifactId: ART_ID,
      artifactPlace: 'frame/rewards',
    });
  }
  for (const path of ['', '/', `/${ART_ID}/file/../secret.html`, `/${ART_ID}?x=1`]) {
    const link = parseExternalDeepLink(`yuyu://artifact${path}`);
    assert.equal(link.kind, 'artifact');
    assert.equal(parseArtifactLink(link.rawUri), null);
  }
  const notified = 'com.anzhiyu.yuyucode.harmonyos://artifact?hostId=desk&artifactId=report';
  assert.deepEqual(parseExternalDeepLink(notified), {
    kind: 'artifact', artifactId: 'report', hostId: 'desk', rawUri: notified,
  });
});

test('resolveCanvasInitialTarget finds linked frames across sheets and distinguishes blank vs live frames', () => {
  const doc = parseCanvasDocument(JSON.stringify({
    v: 1,
    canvases: [
      { id: 'c1', name: 'Overview' },
      { id: 'c2', name: 'Rewards' },
    ],
    pages: [
      { id: 'intro', canvas: 'c1', title: 'Intro', file: 'pages/intro.html', x: 0, y: 0, width: 390, height: 844 },
      { id: 'rewards', canvas: 'c2', title: 'Rewards', file: 'pages/rewards.html', x: 100, y: 0, width: 390, height: 844 },
      { id: 'todo', canvas: 'c2', title: 'Todo', file: 'pages/missing.html', x: 600, y: 0, width: 390, height: 844 },
    ],
    notes: [],
  }), ['pages/intro.html', 'pages/rewards.html']);
  assert.ok(doc);

  const liveFrame = resolveCanvasInitialTarget(doc, parseArtifactPlace('frame/rewards'));
  assert.deepEqual(liveFrame, { sheetId: 'c2', frameIndex: 0, focus: true, fitWholeSheet: false });

  const blankFrame = resolveCanvasInitialTarget(doc, parseArtifactPlace('frame/todo'));
  assert.deepEqual(blankFrame, { sheetId: 'c2', frameIndex: 1, focus: false, fitWholeSheet: false });

  const sheetOnly = resolveCanvasInitialTarget(doc, parseArtifactPlace('page/c2'));
  assert.deepEqual(sheetOnly, { sheetId: 'c2', frameIndex: 0, focus: false, fitWholeSheet: true });

  const missing = resolveCanvasInitialTarget(doc, parseArtifactPlace('frame/nonexistent'));
  assert.equal(missing, null);
});

test('resolveDocumentTargetBlockIndex disambiguates repeated headings and tracks moved paragraphs', () => {
  const blocks = parseMarkdown([
    '# Report',
    '',
    '## Points',
    '',
    'Alpha summary paragraph.',
    '',
    'Beta rewards paragraph.',
    '',
    '## Points',
    '',
    'Second section intro.',
  ].join('\n'));

  assert.equal(resolveDocumentTargetBlockIndex(blocks, parseArtifactPlace('section/points')), 1);
  assert.equal(resolveDocumentTargetBlockIndex(blocks, parseArtifactPlace('section/points-1')), 4);
  // Paragraph 1 moved to index 2 ("Beta rewards paragraph."), lead-words slug still locates it.
  assert.equal(resolveDocumentTargetBlockIndex(blocks, parseArtifactPlace('section/points/1-beta-rewards-paragraph')), 3);
  // Fallback to 1-based paragraph number when slug misses.
  assert.equal(resolveDocumentTargetBlockIndex(blocks, parseArtifactPlace('section/points/2-missing')), 3);
});

test('resolveSlideInitialIndex matches moved slides by title slug and handles blank slides with title element', () => {
  const deck = parseSlidesDeck(JSON.stringify({
    v: 1,
    title: 'Q4 Deck',
    theme: 'light',
    slides: [
      { layout: 'title', title: 'Welcome' },
      { layout: 'blank', elements: [{ type: 'text', role: 'title', text: 'Revenue Growth', x: 0, y: 0, w: 100, h: 20 }] },
      { layout: 'bullets', title: 'Roadmap', bullets: ['Ship'] },
    ],
  }));
  assert.ok(deck);
  assert.equal(resolveSlideInitialIndex(deck, parseArtifactPlace('slide/3-revenue-growth')), 1);
  assert.equal(resolveSlideInitialIndex(deck, parseArtifactPlace('slide/3')), 2);
  assert.equal(resolveSlideInitialIndex(deck, parseArtifactPlace('slide/99')), 0);
});

test('resolveSheetInitialTarget and resolvePageInitialFile resolve targets safely', () => {
  const wb = parseWorkbookDocument(JSON.stringify({
    v: 1,
    sheets: [
      { name: 'Summary', cells: { A1: { v: 'Total' } } },
      { name: 'Q1 Sales', cells: { B2: { v: 42 } } },
    ],
  }));
  assert.ok(wb);
  assert.deepEqual(resolveSheetInitialTarget(wb, parseArtifactPlace('range/q1%20sales/B2:C4')), {
    sheetIndex: 1,
    row: 1,
    col: 1,
    address: 'B2',
    cellKey: '1,1',
  });

  const files = [{ path: 'index.html' }, { path: 'pages/detail.html' }];
  assert.equal(resolvePageInitialFile(files, parseArtifactPlace('file/pages/detail.html')), 'pages/detail.html');
  assert.equal(resolvePageInitialFile(files, parseArtifactPlace('file/pages/missing.html')), 'index.html');
});

const LINK = `kettu://artifact/${ART_ID}/frame/rewards`;

/** Time that passes only once everything else has settled, so that waiting ten seconds takes none. */
function virtualClock() {
  let now = 0;
  const timers = [];
  const clock = {
    now: () => now,
    at: (time, run) => { timers.push({ time, run }); },
    sleep: ms => new Promise(resolve => clock.at(now + ms, resolve)),
    async settle(promise) {
      let settled = false;
      const done = promise.finally(() => { settled = true; });
      for (;;) {
        await new Promise(setImmediate);
        if (settled) return done;
        timers.sort((a, b) => a.time - b.time);
        const next = timers.shift();
        assert.ok(next, 'nothing left to wait for');
        now = Math.max(now, next.time);
        next.run();
      }
    },
  };
  return clock;
}

/** A paired computer that counts how often it is asked. It answers after `answersIn` ms, or never when null. */
function computer(name, status, { has = false, inTrash = false, answersIn = 0, fails = false } = {}) {
  return {
    id: name.toLowerCase(), name, status, has, answersIn, fails, asked: 0,
    handle(clock) {
      return {
        id: this.id,
        name,
        status: this.status,
        findArtifact: async id => {
          assert.equal(id, ART_ID);
          this.asked += 1;
          if (this.answersIn === null) return new Promise(() => {});
          if (this.answersIn > 0) await clock.sleep(this.answersIn);
          if (this.fails) throw new Error('offline');
          return this.has
            ? { status: 'found', artifact: { id: ART_ID, title: 'Points', hostId: this.id, hostName: name }, inTrash }
            : { status: 'missing' };
        },
      };
    },
  };
}

/** Follows a link among `computers`, and says what came of it, when, and how often it said that it is waiting. */
async function follow(clock, computers, search = {}, url = LINK) {
  const seen = { waits: [] };
  seen.result = await clock.settle(resolveArtifactLinkOnHosts(url, {
    hosts: () => computers.map(each => each.handle(clock)),
    onWait: () => seen.waits.push(clock.now()),
    clock,
    ...search,
  }));
  seen.at = clock.now();
  return seen;
}

test('an artifact on a connected computer opens at once, whatever the others do', async () => {
  const clock = virtualClock();
  const computers = [
    computer('Desk', 'connecting'), computer('Studio', 'connected', { has: true }), computer('Attic', 'offline'),
  ];
  const seen = await follow(clock, computers);
  assert.deepEqual([seen.result.kind, seen.result.hostId, seen.at, seen.waits], ['open', 'studio', 0, []]);
  assert.equal(seen.result.placePath, 'frame/rewards');
  assert.equal(seen.result.switchedHost, false);
  assert.deepEqual(computers.map(each => each.asked), [0, 1, 0]);
});

test('a link waits for a computer that is still connecting and opens once it is there', async () => {
  const clock = virtualClock();
  const desk = computer('Desk', 'connecting', { has: true });
  clock.at(3000, () => { desk.status = 'connected'; });
  const seen = await follow(clock, [desk]);
  assert.deepEqual([seen.result.kind, seen.result.hostId], ['open', 'desk']);
  assert.ok(seen.at >= 3000 && seen.at <= 3100, `opened at ${seen.at} ms`);
  assert.deepEqual(seen.waits, [0]);
  assert.equal(desk.asked, 1);
});

test('a link waits on when the first try fails and the next one is about to start', async () => {
  const clock = virtualClock();
  const desk = computer('Desk', 'connecting', { has: true });
  const missed = timeToDial => artifactLinkHostStatus({ signal: 'unreachable', timeToDial, isRestarting: false });
  clock.at(1000, () => { desk.status = missed(1000); });
  clock.at(2000, () => { desk.status = missed(0); });
  clock.at(4000, () => { desk.status = 'connected'; });
  const seen = await follow(clock, [desk], { onlyHostId: 'desk' });
  assert.equal(seen.result.hostId, 'desk');
  assert.ok(seen.at >= 4000 && seen.at <= 4100, `opened at ${seen.at} ms`);
});

test('each computer is asked as it connects, and one that has answered is not asked again', async () => {
  const clock = virtualClock();
  const [desk, studio, attic] = [
    computer('Desk', 'connected'), computer('Studio', 'connecting'), computer('Attic', 'connecting', { has: true }),
  ];
  clock.at(2000, () => { studio.status = 'connected'; });
  clock.at(4000, () => { attic.status = 'connected'; });
  const seen = await follow(clock, [desk, studio, attic]);
  assert.equal(seen.result.hostId, 'attic');
  assert.ok(seen.at >= 4000 && seen.at <= 4100, `opened at ${seen.at} ms`);
  assert.deepEqual([desk, studio, attic].map(each => each.asked), [1, 1, 1]);
});

test("a link tapped on a computer's page waits for that computer alone", async () => {
  const clock = virtualClock();
  const [desk, studio] = [computer('Desk', 'connected', { has: true }), computer('Studio', 'connecting', { has: true })];
  clock.at(2000, () => { studio.status = 'connected'; });
  const seen = await follow(clock, [desk, studio], { onlyHostId: 'studio' });
  assert.equal(seen.result.hostId, 'studio');
  assert.equal(seen.result.switchedHost, false);
  assert.equal(desk.asked, 0);

  // Neither does it fall back on another one that has the artifact.
  const away = await follow(virtualClock(), [desk, computer('Studio', 'offline')], { onlyHostId: 'studio' });
  assert.deepEqual([away.result.noticeCode, away.result.hostName, away.at], ['host_offline', 'Studio', 0]);
  assert.equal(desk.asked, 0);
  const gone = await follow(virtualClock(), [desk], { onlyHostId: 'studio' });
  assert.equal(gone.result.noticeCode, 'no_host');
});

test('a computer still connecting after 10 seconds has not answered, which is neither offline nor deleted', async () => {
  const one = await follow(virtualClock(), [computer('Desk', 'connecting', { has: true }), computer('Studio', 'connected')]);
  assert.deepEqual([one.result.kind, one.result.noticeCode, one.result.hostName], ['notice', 'host_unanswered', 'Desk']);
  assert.deepEqual([one.at, one.waits], [10000, [0]]);

  const scoped = await follow(virtualClock(), [computer('Desk', 'connecting')], { onlyHostId: 'desk' });
  assert.deepEqual([scoped.result.noticeCode, scoped.at], ['host_unanswered', 10000]);

  const two = await follow(virtualClock(), [computer('Desk', 'connecting'), computer('Studio', 'connecting')]);
  assert.deepEqual([two.result.noticeCode, two.at], ['some_unanswered', 10000]);
});

test('a connected computer that does not answer holds up no other one, and is not said to lack the artifact', async () => {
  const clock = virtualClock();
  const [desk, studio] = [
    computer('Desk', 'connected', { answersIn: null }), computer('Studio', 'connected', { has: true, answersIn: 200 }),
  ];
  const found = await follow(clock, [desk, studio], { firstHostId: 'desk' });
  assert.equal(found.result.hostId, 'studio');
  assert.equal(found.result.switchedHost, true);
  assert.ok(found.at <= 1500, `opened at ${found.at} ms`);

  const silent = await follow(virtualClock(), [computer('Desk', 'connected', { answersIn: null })], { onlyHostId: 'desk' });
  assert.deepEqual([silent.result.noticeCode, silent.result.hostName, silent.at], ['host_unanswered', 'Desk', 10000]);

  const failed = await follow(virtualClock(), [computer('Desk', 'connected', { fails: true })], { onlyHostId: 'desk' });
  assert.deepEqual([failed.result.noticeCode, failed.at, failed.waits], ['host_unanswered', 0, []]);
});

test('a computer that dropped while it was asked is asked again once it is back', async () => {
  const clock = virtualClock();
  const desk = computer('Desk', 'connected', { has: true, answersIn: null });
  clock.at(1000, () => { desk.status = 'connecting'; });
  clock.at(5000, () => { desk.status = 'connected'; desk.answersIn = 0; });
  const seen = await follow(clock, [desk]);
  assert.equal(seen.result.hostId, 'desk');
  assert.ok(seen.at >= 5000 && seen.at <= 5100, `opened at ${seen.at} ms`);
  assert.equal(desk.asked, 2);
});

test('a waiting link can be cancelled, and then opens nothing', async () => {
  const clock = virtualClock();
  const desk = computer('Desk', 'connecting', { has: true });
  let isCancelled = false;
  clock.at(2000, () => { isCancelled = true; });
  clock.at(2050, () => { desk.status = 'connected'; });
  const seen = await follow(clock, [desk], { isCancelled: () => isCancelled });
  assert.deepEqual(seen.result, { kind: 'cancelled' });
  assert.ok(seen.at <= 2100, `ended at ${seen.at} ms`);
  assert.equal(desk.asked, 0);

  // Also while a computer that has the artifact is about to say so.
  const late = virtualClock();
  let isLateCancelled = false;
  late.at(300, () => { isLateCancelled = true; });
  const answering = await follow(late, [computer('Desk', 'connected', { has: true, answersIn: 350 })], {
    isCancelled: () => isLateCancelled,
  });
  assert.deepEqual(answering.result, { kind: 'cancelled' });
});

test('only a computer known to be away is called offline, as soon as that is known', async () => {
  const now = await follow(virtualClock(), [computer('Desk', 'offline')], { onlyHostId: 'desk' });
  assert.deepEqual([now.result.noticeCode, now.result.hostName, now.at, now.waits], ['host_offline', 'Desk', 0, []]);

  const clock = virtualClock();
  const desk = computer('Desk', 'connecting');
  clock.at(4000, () => { desk.status = 'offline'; });
  const later = await follow(clock, [desk], { onlyHostId: 'desk' });
  assert.equal(later.result.noticeCode, 'host_offline');
  assert.ok(later.at >= 4000 && later.at <= 4100, `said at ${later.at} ms`);

  // The last try did not reach it, which does not say that it is away.
  const missed = await follow(virtualClock(), [computer('Desk', 'unreached')], { onlyHostId: 'desk' });
  assert.deepEqual([missed.result.noticeCode, missed.at], ['host_unanswered', 0]);

  // A link that brings the app to the front may come before the computers are dialed again.
  const all = await follow(virtualClock(), [computer('Desk', 'offline'), computer('Studio', 'offline')]);
  assert.deepEqual([all.result.noticeCode, all.at], ['all_offline', 2500]);
  const back = virtualClock();
  const studio = computer('Studio', 'offline', { has: true });
  back.at(500, () => { studio.status = 'connecting'; });
  back.at(6000, () => { studio.status = 'connected'; });
  assert.equal((await follow(back, [studio])).result.hostId, 'studio');
});

test('an artifact is called missing only when each computer that can have it said so', async () => {
  const missing = async (computers, search) => (await follow(virtualClock(), computers, search)).result;
  const one = await missing([computer('Desk', 'connected')], { onlyHostId: 'desk' });
  assert.deepEqual([one.noticeCode, one.hostName], ['not_found_on_host', 'Desk']);
  assert.equal((await missing([computer('Desk', 'connected'), computer('Studio', 'connected')])).noticeCode, 'not_found');
  assert.equal(
    (await missing([computer('Desk', 'connected'), computer('Studio', 'offline')])).noticeCode, 'not_found_some_offline');
  assert.equal(
    (await missing([computer('Desk', 'connected'), computer('Studio', 'unreached')])).noticeCode, 'host_unanswered');
});

test('the first computer to ask is asked alone, and another one that has the artifact is named', async () => {
  const [desk, studio] = [computer('Desk', 'connected', { has: true }), computer('Studio', 'connected', { has: true, inTrash: true })];
  const first = await follow(virtualClock(), [desk, studio], { firstHostId: 'studio' });
  assert.deepEqual([first.result.hostId, first.result.switchedHost, first.result.inTrash], ['studio', false, true]);
  assert.equal(desk.asked, 0);

  studio.has = false;
  const other = await follow(virtualClock(), [desk, studio], { firstHostId: 'studio' });
  assert.deepEqual([other.result.hostId, other.result.hostName, other.result.switchedHost], ['desk', 'Desk', true]);
  assert.equal(artifactLinkSwitchedHostText('Linux Box', 'en'), 'Opened artifact from Linux Box');
  assert.equal(artifactLinkSwitchedHostText('Linux Box', 'zh-CN'), '已从 Linux Box 打开产物');
});

test('a link that starts the app waits for the paired computers to be read', async () => {
  const clock = virtualClock();
  const desk = computer('Desk', 'connecting', { has: true });
  let computers = null;
  clock.at(300, () => { computers = [desk]; });
  clock.at(1500, () => { desk.status = 'connected'; });
  const seen = await clock.settle(resolveArtifactLinkOnHosts(LINK, {
    hosts: () => computers === null ? null : computers.map(each => each.handle(clock)), clock,
  }));
  assert.equal(seen.hostId, 'desk');
  // Only a list that was read can be empty.
  assert.equal((await follow(virtualClock(), [])).result.noticeCode, 'no_computers');
});

test('a computer is offline for a link only when a relay said so or when it turned this device away', () => {
  const status = (signal, more = {}) => artifactLinkHostStatus({
    signal, timeToDial: null, isRestarting: false, ...more,
  });
  assert.equal(status('connected'), 'connected');
  assert.equal(status('connecting'), 'connecting');
  assert.equal(status('reconnecting'), 'connecting');
  assert.equal(status('offline'), 'offline');
  assert.equal(status('unreachable'), 'unreached');
  for (const reason of ['removed', 'other_account', 'update_host']) {
    assert.equal(status('unreachable', { reason }), 'offline');
  }
  // It may be back by itself, and a relay that takes no more connections says nothing of the computer.
  for (const reason of ['stopping', 'remote_off', 'unavailable', 'too_many', 'unauthorized', 'timeout']) {
    assert.equal(status('unreachable', { reason }), 'unreached');
  }
  // The app came back or changed its network: the signal still tells how the last try ended.
  assert.equal(status('offline', { timeToDial: 0 }), 'connecting');
  assert.equal(status('unreachable', { timeToDial: 0 }), 'connecting');
  // It is tried again while a link still waits.
  assert.equal(status('unreachable', { timeToDial: 8000 }), 'connecting');
  assert.equal(status('unreachable', { timeToDial: 16000 }), 'unreached');
  assert.equal(status('offline', { timeToDial: 1000 }), 'offline');
  assert.equal(status('unreachable', { timeToDial: 1000, reason: 'removed' }), 'offline');
  assert.equal(status('unreachable', { isRestarting: true }), 'connecting');
});

test('a malformed link is said to be one at once, without a look at the computers', async () => {
  for (const url of [`kettu://artifact/${ART_ID}/file/../secret.html`, 'kettu://artifact/', 'yuyu://artifact/%20']) {
    const seen = await follow(virtualClock(), [], { hosts: () => assert.fail('looked at the computers') }, url);
    assert.deepEqual([seen.result, seen.at, seen.waits], [{ kind: 'notice', noticeCode: 'invalid' }, 0, []]);
  }
});

test('notices name the computer in both languages', () => {
  assert.equal(artifactLinkNoticeText('host_unanswered', 'Studio Mac', 'en'),
    "Can't open this artifact yet. Studio Mac hasn't answered.");
  assert.equal(artifactLinkNoticeText('host_unanswered', 'Studio Mac', 'zh-CN'), '暂时打不开这个产物，Studio Mac 还没有回应。');
  assert.equal(artifactLinkNoticeText('host_offline', 'Studio Mac', 'en'),
    'Studio Mac is offline. Connect to open this artifact.');
  assert.equal(artifactLinkNoticeText('host_offline', 'Studio Mac', 'zh-CN'), 'Studio Mac 已离线，连接后才能打开此产物。');
  assert.equal(artifactFrameLoadFailedText('en').toLowerCase().includes('kettu'), false);
});
