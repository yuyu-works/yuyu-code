import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
} from '../main/ets/index.ts';
import {
  artifactFrameLoadFailedText,
  artifactLinkNoticeText,
  artifactLinkSwitchedHostText,
} from '../../../entry/src/main/ets/yuyu/YuyuArtifactLinkText.ts';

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
    `kettu://session/${ART_ID}`,
    'kettu://callback?code=123',
    'kettu://artifact/bad id',
  ];
  for (const url of invalid) {
    assert.equal(parseArtifactLink(url), null, `should reject ${url}`);
    assert.equal(classifyMarkdownLink(url).kind, 'unopened', `classifyMarkdownLink should keep ${url} unopened`);
  }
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

test('resolveArtifactLinkOnHosts scopes to message host and reports offline, missing, or probe error cleanly', async () => {
  const makeArt = (hostId, hostName) => ({
    id: ART_ID,
    title: 'Points',
    hostId,
    hostName,
    kind: 'canvas',
    version: 3,
    project: '/app',
    sessionId: 's1',
    writing: false,
    updatedAt: 1000,
  });

  const hostAOffline = {
    id: 'h-a',
    name: 'Studio Mac',
    isOnline: false,
    findArtifact: async () => ({ status: 'missing' }),
  };
  const hostBOnlineWithArt = {
    id: 'h-b',
    name: 'Linux Box',
    isOnline: true,
    findArtifact: async () => ({ status: 'found', artifact: makeArt('h-b', 'Linux Box'), inTrash: false }),
  };

  // Message on offline host A must NOT open same-ID artifact from online host B.
  const offlineRes = await resolveArtifactLinkOnHosts(
    `kettu://artifact/${ART_ID}/frame/rewards`,
    [hostAOffline, hostBOnlineWithArt],
    'h-a',
    null,
  );
  assert.deepEqual(offlineRes, {
    kind: 'notice',
    noticeCode: 'host_offline',
    hostName: 'Studio Mac',
  });
  assert.equal(
    artifactLinkNoticeText(offlineRes.noticeCode, offlineRes.hostName, 'en'),
    'Studio Mac is offline. Connect to open this artifact.',
  );
  assert.equal(
    artifactLinkNoticeText(offlineRes.noticeCode, offlineRes.hostName, 'zh-CN'),
    'Studio Mac 已离线，连接后才能打开此产物。',
  );

  // Probe failure on online host reports could_not_open rather than false not_found_on_host.
  const hostBError = {
    id: 'h-b',
    name: 'Linux Box',
    isOnline: true,
    findArtifact: async () => ({ status: 'error' }),
  };
  const errorRes = await resolveArtifactLinkOnHosts(
    `kettu://artifact/${ART_ID}/frame/rewards`,
    [hostBError],
    'h-b',
    null,
  );
  assert.deepEqual(errorRes, {
    kind: 'notice',
    noticeCode: 'could_not_open',
    hostName: 'Linux Box',
  });

  // Missing on online source host reports not_found_on_host.
  const hostBMissing = {
    id: 'h-b',
    name: 'Linux Box',
    isOnline: true,
    findArtifact: async () => ({ status: 'missing' }),
  };
  const missingRes = await resolveArtifactLinkOnHosts(
    `kettu://artifact/${ART_ID}`,
    [hostBMissing],
    'h-b',
    null,
  );
  assert.deepEqual(missingRes, {
    kind: 'notice',
    noticeCode: 'not_found_on_host',
    hostName: 'Linux Box',
  });

  // Unscoped link falls back to another online computer and flags switchedHost.
  const hostAOnlineMissing = {
    id: 'h-a',
    name: 'Studio Mac',
    isOnline: true,
    findArtifact: async () => ({ status: 'missing' }),
  };
  const hostBOnlineTrash = {
    id: 'h-b',
    name: 'Linux Box',
    isOnline: true,
    findArtifact: async () => ({ status: 'found', artifact: makeArt('h-b', 'Linux Box'), inTrash: true }),
  };
  const fallbackRes = await resolveArtifactLinkOnHosts(
    `kettu://artifact/${ART_ID}/frame/rewards`,
    [hostAOnlineMissing, hostBOnlineTrash],
    null,
    'h-a',
  );
  assert.equal(fallbackRes.kind, 'open');
  assert.equal(fallbackRes.artifact.hostId, 'h-b');
  assert.equal(fallbackRes.placePath, 'frame/rewards');
  assert.equal(fallbackRes.inTrash, true);
  assert.equal(fallbackRes.switchedHost, true);
  assert.equal(artifactLinkSwitchedHostText('Linux Box', 'en'), 'Opened artifact from Linux Box');
  assert.equal(artifactLinkSwitchedHostText('Linux Box', 'zh-CN'), '已从 Linux Box 打开产物');
  assert.equal(artifactFrameLoadFailedText('en').toLowerCase().includes('kettu'), false);
});
