import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './ets-page.mjs';
import { ReplyCard } from '../main/ets/model/ReplyCard.ts';
import { parseCodeFence } from '../main/ets/model/MarkdownLinks.ts';
import { parseMarkdown } from '../main/ets/model/Markdown.ts';
import { extractMediaReferencesFromMarkdown } from '../main/ets/model/MediaReferences.ts';
import { ConversationRows } from '../main/ets/model/Conversation.ts';
import {
  buildConversationExportJson,
  buildConversationExportMarkdown,
  buildDelegateCarriedContext,
  findInLoadedEntries,
} from '../main/ets/model/SessionMenuModel.ts';
import { extractLastAgentMessage } from '../main/ets/model/OverviewInboxModel.ts';
import { summarizeSessionReply } from '../main/ets/model/SessionSanitizer.ts';

const samples = JSON.parse(
  readFileSync(new URL('./vectors/reply-cards.json', import.meta.url), 'utf8'),
);

test('reads each card as the desktop does, whole and while it is written (210 samples)', () => {
  assert.equal(samples.cards.length, 210);
  for (let i = 0; i < samples.cards.length; i++) {
    const card = samples.cards[i];
    const read = ReplyCard.parse(ReplyCard.nameOf(card.name), card.source, card.done);
    assert.equal(
      read.markdown(),
      card.plain,
      `card[${i}] ${card.name}, done=${card.done}:\n${card.source}`,
    );
  }
});

test('takes the cards out of a reply and leaves other fences alone (28 replies)', () => {
  assert.equal(samples.replies.length, 28);
  for (let i = 0; i < samples.replies.length; i++) {
    const reply = samples.replies[i];
    assert.equal(
      ReplyCard.plain(reply.markdown),
      reply.plain,
      `reply[${i}]:\n${reply.markdown}`,
    );
  }
});

test('parseCodeFence extracts card name only for ui fences', () => {
  assert.equal(parseCodeFence('ui chart').card, 'chart');
  assert.equal(parseCodeFence('UI someone/gantt').card, 'someone/gantt');
  assert.equal(parseCodeFence('ui').card, 'table');
  assert.equal(parseCodeFence('ts title="a.ts"').card, undefined);
  assert.equal(parseCodeFence('uikit').card, undefined);
});

test('parseMarkdown treats a ui block inside an outer code fence as code', () => {
  const md = [
    '````markdown',
    '```ui chart',
    'title: Nested',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    '```',
    '````',
  ].join('\n');
  const blocks = parseMarkdown(md);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, 'code');
  assert.equal(blocks[0].language, 'markdown');
  assert.ok(blocks[0].code?.includes('```ui chart'));
});

test('code cards keep union types before a trailing annotation table', () => {
  const source = "type Result =\n| 'ok'\n| 'fail'\nconst value: Result = 'ok'";
  for (const notes of ['', '\n| Mark | Note |\n|---|---|\n| 1 | Example |']) {
    const text = ['```ui code', 'lang: ts', '', source + notes, '```'].join('\n');
    const blocks = parseMarkdown(text);
    assert.equal(blocks[0].code, source);
    assert.ok(ReplyCard.plain(text).includes(source));
    if (notes) assert.equal(blocks[1].kind, 'list');
  }
});

test('parseMarkdown renders chart, code, draft, app, task-list, single-col, and unknown cards without ui source', () => {
  // Chart with settings and note
  const chartBlocks = parseMarkdown([
    '```ui chart',
    'title: Requests per day',
    'kind: bar',
    'unit: k',
    '| Day | Requests |',
    '|---|---|',
    '| Mon | 12 |',
    '| Tue | 18 |',
    'note: Last seven days',
    '```',
  ].join('\n'));
  assert.deepEqual(chartBlocks.map((b) => b.kind), ['paragraph', 'table', 'card_note']);
  assert.equal(chartBlocks[0].spans[0].text, 'Requests per day');
  assert.equal(chartBlocks[0].spans[0].style, 'strong');
  assert.equal(chartBlocks[1].rows?.length, 3);
  assert.equal(chartBlocks[2].spans[0].text, 'Last seven days');

  // App card shows title + card_on_computer (and no HTML source)
  const appBlocks = parseMarkdown([
    '```ui app',
    'title: Token bucket',
    '<button>Send</button>',
    '```',
  ].join('\n'));
  assert.deepEqual(appBlocks.map((b) => b.kind), ['paragraph', 'card_on_computer']);
  assert.equal(appBlocks[0].spans[0].text, 'Token bucket');

  // Code card shows title, file, highlighted code block, and numbered notes
  const codeBlocks = parseMarkdown([
    '```ui code',
    'title: Debounce',
    'file: src/debounce.ts',
    'lang: ts',
    '',
    'const x = 1',
    '| Mark | Note |',
    '|---|---|',
    '| 1 | Keeps timer |',
    '```',
  ].join('\n'));
  assert.deepEqual(codeBlocks.map((b) => b.kind), ['paragraph', 'paragraph', 'code', 'list']);
  assert.equal(codeBlocks[1].spans[0].text, 'src/debounce.ts');
  assert.equal(codeBlocks[2].language, 'ts');
  assert.equal(codeBlocks[2].code, 'const x = 1');

  // Code card with lang: ui does not recurse infinitely
  const uiCodeBlocks = parseMarkdown([
    '```ui code',
    'title: Card syntax',
    'lang: ui',
    '',
    'title: Example',
    '```',
  ].join('\n'));
  assert.deepEqual(uiCodeBlocks.map((b) => b.kind), ['paragraph', 'code']);
  assert.equal(uiCodeBlocks[1].language, 'ui');

  // Draft card shows To/Subject + body
  const draftBlocks = parseMarkdown([
    '```ui draft',
    'title: Customer note',
    'to: team@example.com',
    'cc: ops@example.com',
    'subject: Status update',
    '---',
    'Everything is back online.',
    '```',
  ].join('\n'));
  assert.deepEqual(draftBlocks.map((b) => b.kind), ['paragraph', 'paragraph', 'paragraph']);
  assert.ok(draftBlocks[1].spans[0].text.includes('To: team@example.com'));
  assert.ok(draftBlocks[1].spans[0].text.includes('Cc: ops@example.com'));
  assert.ok(draftBlocks[1].spans[0].text.includes('Subject: Status update'));

  // Task list card without table renders as done and open list items
  const todoBlocks = parseMarkdown([
    '```ui todo',
    'title: Release checklist',
    '- [x] Run checks',
    '- [ ] Publish',
    '```',
  ].join('\n'));
  assert.deepEqual(todoBlocks.map((b) => b.kind), ['paragraph', 'list', 'list']);
  assert.equal(todoBlocks[1].task, true);
  assert.equal(todoBlocks[2].task, false);

  // Unknown marketplace card renders identically as title + table
  const marketBlocks = parseMarkdown([
    '```ui someone/gantt',
    'title: Launch plan',
    'today: 12-25',
    '| Task | Status |',
    '|---|---|',
    '| Ship | done |',
    '```',
  ].join('\n'));
  assert.deepEqual(marketBlocks.map((b) => b.kind), ['paragraph', 'table']);
  assert.equal(marketBlocks[1].rows?.length, 2);

  // Single-column card table parses as table, not raw pipe paragraph
  const singleColBlocks = parseMarkdown([
    '```ui table',
    '| Way |',
    '|---|',
    '| Keep |',
    '| Move |',
    '```',
  ].join('\n'));
  assert.deepEqual(singleColBlocks.map((b) => b.kind), ['table']);
  assert.equal(singleColBlocks[0].rows?.length, 3);
});

test('streaming hides partial settings and rows, and ConversationRows settles when streaming stops', () => {
  const half = [
    '```ui chart',
    'title: Speed',
    'kind: ba',
  ].join('\n');
  const halfBlocks = parseMarkdown(half, { streaming: true });
  assert.deepEqual(halfBlocks.map((b) => b.kind), ['paragraph']);
  assert.equal(halfBlocks[0].spans[0].text, 'Speed');

  const partialRow = [
    '```ui chart',
    'title: Speed',
    '| Page | ms |',
    '|---|---|',
    '| Search | 180 |',
    '| Cart | 41',
  ].join('\n');
  const streamingBlocks = parseMarkdown(partialRow, { streaming: true });
  assert.equal(streamingBlocks.length, 2);
  assert.equal(streamingBlocks[1].kind, 'table');
  assert.equal(streamingBlocks[1].rows?.length, 2); // header + Search only

  // Unclosed fence when streaming stops must settle to done=true even if text is unchanged.
  const rows = new ConversationRows();
  const baseEntry = {
    id: 'a1',
    kind: 'assistant',
    createdAt: 1,
    text: partialRow,
    streaming: true,
  };
  const liveRows = rows.build([baseEntry], 'running');
  assert.equal(liveRows[0].markdown?.[1].rows?.length, 2);

  const settledEntry = { ...baseEntry, streaming: false };
  const settledRows = rows.build([settledEntry], 'idle');
  assert.equal(settledRows[0].markdown?.[1].rows?.length, 3); // header + Search + Cart
});

test('a pasted UI example stays readable in the user bubble while the assistant renders its card', () => {
  const body = 'title: Demo\n<button>Send</button>';
  const text = ['```ui app', body, '```'].join('\n');
  const rows = new ConversationRows().build([
    { id: 'u', kind: 'user', createdAt: 1, text },
    { id: 'a', kind: 'assistant', createdAt: 2, text },
  ]);
  assert.equal(rows[0].markdown[0].kind, 'code');
  assert.equal(rows[0].markdown[0].code, body);
  assert.deepEqual(rows[1].markdown.map(block => block.kind), ['paragraph', 'card_on_computer']);
  const gallery = ['```ui gallery', '| File | Caption |', '|---|---|', '| cat.png | Cat |', '```'].join('\n');
  const user = new ConversationRows().build([{ id: 'u2', kind: 'user', createdAt: 3, text: gallery }]);
  assert.equal(user[0].markdown[0].kind, 'card_gallery');
});

test('memory, workspace files and role previews show the source of a stored UI example', () => {
  const body = 'title: Demo\n<button>Save</button>';
  const text = ['```ui app', body, '```'].join('\n');
  const empty = () => '';
  const off = () => false;
  const rendered = [];
  const parts = {
    parseMarkdown, scaledFont: size => size, relativeTimeText: empty, byteSizeText: empty,
    botV2Strings: () => ({}), hostAdminStrings: () => ({}), isMemoryLayerExternal: off,
    MarkdownText: ({ blocks }) => rendered.push(blocks[0].code),
    HostMarkdownText: ({ blocks }) => rendered.push(blocks[0].code),
  };
  function preview(name, values) {
    const path = (name.endsWith('Page') ? 'pages/' : 'components/') + name + '.ets';
    const { struct } = load(path, parts)[name];
    return Object.assign(Object.create(struct.prototype), { store: {}, palette: {}, strings: {} }, values);
  }
  const memory = preview('BotMemoryView', {
    bot: {}, readingEntry: { description: '', body: text }, botLayerStatus: off, canEditEntry: off,
    canDeleteEntry: off, canMoveEntryToGlobal: off, validReadingExternalUrl: empty, hostOnline: off,
    editorOpen: true, editorPreview: true, draftTitle: 'Demo', draftDescription: '', draftBody: text, saveError: '',
  });
  memory.MemoryReaderOverlay();
  memory.MemoryEditorModal();
  preview('BotSpaceView', { previewEntry: {}, previewError: '', previewContent: { content: text } }).PreviewOverlay();
  preview('BotSettingsPage', { roleEditorOpen: true, lang: empty, online: off,
    currentRolePreviewMarkdown: () => text }).RoleEditorOverlay();
  preview('MemoryEntryPage', { pageTitle: empty, activeEntry: () => ({}), isReadOnlyView: () => true,
    bodyDraft: text, descDraft: '', errorText: '', validExternalUrl: empty, canDeleteCurrent: off,
    canMoveCurrentToGlobal: off }).build();
  assert.deepEqual(rendered, Array(5).fill(body));
});

test('the artifact reader and its preview keep UI examples as source', async () => {
  const { documentPaper } = await import('../main/ets/model/ArtifactPaper.ts');
  const { ArtifactDocumentViewer } = load('components/ArtifactNativeViewers.ets', {
    parseMarkdown, utf8Decode: bytes => new TextDecoder().decode(bytes),
  });
  const body = 'title: Demo\n<button>Send</button>';
  const text = ['```ui app', body, '```'].join('\n');
  const doc = Object.assign(Object.create(ArtifactDocumentViewer.struct.prototype), {
    art: { id: 'a', title: 'Demo' }, version: 1, initialPlace: '',
    store: { readArtifactFile: async () => new TextEncoder().encode(text) },
  });
  await doc.loadDoc();
  assert.equal(doc.blocks[0].code, body);
  assert.ok(documentPaper(text, false).includes('&lt;button&gt;Send&lt;/button&gt;'));
});

test('file and task documents keep ui examples as code, including valid card syntax', async () => {
  const { FilePreviewPage } = load('pages/FileEditorPage.ets', { parseMarkdown });
  const { TaskDocumentScreen } = load('pages/TaskDocumentScreen.ets', { parseMarkdown });
  const body = 'title: Demo\n<button>Save</button>';
  const text = ['```ui app', body, '```'].join('\n');
  const file = Object.assign(Object.create(FilePreviewPage.struct.prototype), { fileText: () => text });
  const task = Object.assign(Object.create(TaskDocumentScreen.struct.prototype), {
    store: { readArtifactDocumentMarkdown: async () => text }, version: 1,
    sameDocument: () => true, checkOwner() {}, refreshComments() {},
  });
  await task.loadAll();
  for (const blocks of [file.markdownBlocks(), task.blocks]) {
    assert.deepEqual(blocks.map(block => block.kind), ['code']);
    assert.equal(blocks[0].code, body);
  }
  assert.equal(task.blocks[0].sourceOffset, 0);
  assert.deepEqual(parseMarkdown(text).map(block => block.kind), ['paragraph', 'card_on_computer']);
});

test('finished ui fences without a readable card retain their source throughout a thread', () => {
  for (const [info, body] of [['ui', 'button: Save\nicon: floppy'], ['ui app', '<button>Save</button>']]) {
    const partial = ['```' + info, body].join('\n');
    const text = partial + '\n```';
    const entries = [{ id: 'a', kind: 'assistant', createdAt: 1, text }];
    assert.equal(parseMarkdown(partial, { streaming: true }).some(block => block.kind === 'code'), false);
    for (const source of [text, partial]) {
      const blocks = parseMarkdown(source);
      assert.deepEqual(blocks.map(block => block.kind), ['code']);
      assert.equal(blocks[0].code, body);
    }
    assert.equal(ReplyCard.plain('Before\n' + text + '\nAfter'), 'Before\n' + text + '\nAfter');
    assert.deepEqual(findInLoadedEntries(entries, 'Save'), ['a']);
    assert.ok(buildDelegateCarriedContext(entries).includes(body));
    assert.ok(buildConversationExportMarkdown('T', 'A', 'H', 'P', entries, 'en').content.includes(text));
    const json = buildConversationExportJson('s', 'T', 'A', 'H', 'P', entries, 1);
    assert.equal(JSON.parse(json.content).messages[0].text, text);
  }
});

test('copy, Markdown export, find, and previews strip ui fences and settings', () => {
  const replyText = [
    'Summary below.',
    '',
    '```ui chart',
    'title: Requests per day',
    'unit: k',
    'kind: bar',
    '| Day | Requests |',
    '|---|---|',
    '| Mon | 12 |',
    'note: Sampled hourly',
    '```',
  ].join('\n');

  const entries = [
    { id: 'u1', kind: 'user', createdAt: 1, text: 'Show traffic' },
    { id: 'a1', kind: 'assistant', createdAt: 2, text: replyText },
    { id: 't1', kind: 'turn_end', createdAt: 3, durationMs: 1200 },
  ];

  // Turn copy (replyMarkdown)
  const conv = new ConversationRows().build(entries, 'idle');
  const footer = conv.find((r) => r.entries[0]?.kind === 'turn_end');
  assert.ok(footer?.replyMarkdown?.includes('**Requests per day**'));
  assert.ok(footer?.replyMarkdown?.includes('| Mon | 12 |'));
  assert.ok(!footer?.replyMarkdown?.includes('```ui'));
  assert.ok(!footer?.replyMarkdown?.includes('unit: k'));

  // Markdown & JSON export
  const mdExport = buildConversationExportMarkdown('Traffic', 'Claude', 'Mac', 'App', entries, 'en');
  assert.ok(mdExport.content.includes('**Requests per day**'));
  assert.ok(!mdExport.content.includes('```ui'));
  assert.ok(!mdExport.content.includes('unit: k'));

  const jsonExport = buildConversationExportJson('s1', 'Traffic', 'Claude', 'Mac', 'App', entries, 100);
  // yuyu: JSON exports keep the original message, including card settings, for lossless reuse.
  assert.equal(JSON.parse(jsonExport.content).messages[1].text, replyText);

  // Carried context for delegation
  const carried = buildDelegateCarriedContext(entries);
  assert.ok(carried.includes('Requests per day'));
  assert.ok(!carried.includes('```ui'));

  // Find in session matches title/cells/note, not hidden fence or settings
  assert.deepEqual(findInLoadedEntries(entries, 'Requests per day'), ['a1']);
  assert.deepEqual(findInLoadedEntries(entries, 'Sampled hourly'), ['a1']);
  assert.deepEqual(findInLoadedEntries(entries, '```ui'), []);
  assert.deepEqual(findInLoadedEntries(entries, 'unit: k'), []);

  // Overview / summary previews never leak ```ui
  const cardOnly = [
    '```ui chart',
    'title: Requests per day',
    '| Day | Requests |',
    '|---|---|',
    '| Mon | 12 |',
    '```',
  ].join('\n');
  assert.equal(summarizeSessionReply(cardOnly), '**Requests per day**');
  const lastMsg = extractLastAgentMessage([{ id: 'a2', kind: 'assistant', createdAt: 4, text: cardOnly }]);
  assert.ok(lastMsg.includes('Requests per day'));
  assert.ok(!lastMsg.includes('```ui'));
});

test('visible card tables keep inline recommendations and chart events', () => {
  for (const [type, source, label] of [
    ['choice', '| Option | Why |\n|---|---|\n| Redirect (recommended) | Safe |', 'Redirect (recommended)'],
    ['choice', '| Option | Why |\n|---|---|\n| Redirect | 推荐：避免失效 |', '推荐：避免失效'],
    ['compare', '| Redis (recommended) | Cookie |\n|---|---|\n| yes | no |', 'Redis (recommended)'],
    ['chart', 'kind: line\n| Day | Visits |\n|---|---|\n| Tue (outage) | 0 |', 'Tue (outage)'],
  ]) {
    const blocks = parseMarkdown(['```ui ' + type, source, '```'].join('\n'));
    assert.ok(blocks.find(b => b.kind === 'table').rows.flat(2).some(span => span.text === label), label);
  }
});

test('reply card cells keep numbered filenames and decimal labels', () => {
  const body = '| File | Caption |\n|---|---|\n| 1.png | A |\n| 2.png | B |';
  assert.deepEqual(ReplyCard.parse('gallery', body, true).galleryItems().map(item => item.path), ['1.png', '2.png']);
  assert.ok(ReplyCard.parse('files', body, true).markdown().includes('2.png'));
  const chart = '| Time | Value |\n|---|---|\n| 1.5 | A |\n| 2.5 | B |';
  assert.ok(ReplyCard.parse('chart', chart, true).markdown().includes('1.5'));
  assert.ok(!ReplyCard.parse('choice', '| Choice |\n|---|\n| 1. A |\n| 2. B |', true).markdown().includes('1. A'));
});

test('ReplyCard.galleryItems extracts paths, captions, and details only for gallery cards', () => {
  const gallery = ReplyCard.parse('gallery', [
    'title: Sidebar comparison',
    '| File | Caption | Width | Theme |',
    '|---|---|---|---|',
    '| `/Users/alice/shots/sidebar-12797-light.png` | Light mode | 272px | Light |',
    '| ![Dark shot](<shots/my dark shot.png>) | Dark mode |  | Dark |',
    '| [Tablet](shots/tablet.png "Tablet shot") | Tablet view | 834 wide | |',
    '| `![Wrapped](shots/wrapped.png)` | Wrapped | | |',
    '| https://example.com/live.png | External preview | | |',
    '|   | Empty path skipped | | |',
    '| `` | Backtick-only skipped | | |',
    '| ![]( ) | Empty image dest skipped | | |',
    '| ![alt](<>) | Empty angle dest skipped | | |',
    '| C:\\shots\\win.png | Windows path | | |',
    'note: Captured on macOS',
  ].join('\n'), true);

  assert.deepEqual(gallery.galleryItems(), [
    { path: '/Users/alice/shots/sidebar-12797-light.png', caption: 'Light mode', detail: '272px · Light' },
    { path: 'shots/my dark shot.png', caption: 'Dark mode', detail: 'Dark' },
    { path: 'shots/tablet.png', caption: 'Tablet view', detail: '834 wide' },
    { path: 'shots/wrapped.png', caption: 'Wrapped', detail: '' },
    { path: 'https://example.com/live.png', caption: 'External preview', detail: '' },
    { path: 'C:\\shots\\win.png', caption: 'Windows path', detail: '' },
  ]);

  // Non-gallery cards always return an empty array
  const filesCard = ReplyCard.parse('files', '| File | Note |\n|---|---|\n| shots/a.png | A |', true);
  assert.deepEqual(filesCard.galleryItems(), []);
  const chartCard = ReplyCard.parse('chart', '| Day | Count |\n|---|---|\n| Mon | 10 |', true);
  assert.deepEqual(chartCard.galleryItems(), []);

  // Streaming omits the trailing partial row
  const streamingGallery = ReplyCard.parse('gallery', [
    'title: Streaming shots',
    '| File | Caption |',
    '|---|---|',
    '| shots/one.png | First |',
    '| shots/two.pn',
  ].join('\n'), false);
  assert.deepEqual(streamingGallery.galleryItems(), [
    { path: 'shots/one.png', caption: 'First', detail: '' },
  ]);
});

test('parseMarkdown emits card_gallery blocks for ui gallery and keeps empty done fallback', () => {
  const fullMd = [
    'Before.',
    '',
    '```ui gallery',
    'title: Home screens',
    '| File | Caption | Size |',
    '|---|---|---|',
    '| shots/desktop.png | Computer | 1280 wide |',
    '| `shots/phone.png` | Phone | 390 wide |',
    'note: Measured at 1x',
    '```',
    '',
    'After.',
  ].join('\n');

  const blocks = parseMarkdown(fullMd);
  assert.deepEqual(blocks.map((b) => b.kind), ['paragraph', 'card_gallery', 'paragraph']);
  const gallery = blocks[1];
  assert.equal(gallery.galleryTitle, 'Home screens');
  assert.equal(gallery.galleryNote, 'Measured at 1x');
  assert.equal(gallery.galleryDone, true);
  assert.deepEqual(gallery.galleryItems, [
    { path: 'shots/desktop.png', caption: 'Computer', detail: '1280 wide' },
    { path: 'shots/phone.png', caption: 'Phone', detail: '390 wide' },
  ]);
  assert.ok(gallery.renderKey && gallery.renderKey.includes(':card_gallery:'));

  // Streaming gallery with 0 complete rows still emits card_gallery with galleryDone=false
  const streamingEmpty = parseMarkdown([
    '```ui gallery',
    'title: Loading shots',
    '| File | Caption |',
    '|---|---|',
    '| shots/in-progre',
  ].join('\n'), { streaming: true });
  assert.equal(streamingEmpty.length, 1);
  assert.equal(streamingEmpty[0].kind, 'card_gallery');
  assert.equal(streamingEmpty[0].galleryTitle, 'Loading shots');
  assert.deepEqual(streamingEmpty[0].galleryItems, []);
  assert.equal(streamingEmpty[0].galleryDone, false);

  // Streaming gallery settles via ConversationRows when streaming ends
  const partialGallery = [
    '```ui gallery',
    'title: Shots',
    '| File | Caption |',
    '|---|---|',
    '| shots/a.png | A |',
    '| shots/b.png | B |',
  ].join('\n');
  const conv = new ConversationRows();
  const baseEntry = { id: 'g1', kind: 'assistant', createdAt: 1, text: partialGallery, streaming: true };
  const liveRows = conv.build([baseEntry], 'running');
  assert.equal(liveRows[0].markdown?.[0].kind, 'card_gallery');
  assert.equal(liveRows[0].markdown?.[0].galleryItems?.length, 1);
  assert.equal(liveRows[0].markdown?.[0].galleryDone, false);
  const liveKey = liveRows[0].markdown?.[0].renderKey;

  const settledRows = conv.build([{ ...baseEntry, streaming: false }], 'idle');
  assert.equal(settledRows[0].markdown?.[0].kind, 'card_gallery');
  assert.equal(settledRows[0].markdown?.[0].galleryItems?.length, 2);
  assert.equal(settledRows[0].markdown?.[0].galleryDone, true);
  assert.notEqual(settledRows[0].markdown?.[0].renderKey, liveKey);

  // Finished gallery with zero valid items falls back to plain markdown
  const emptyDone = parseMarkdown([
    '```ui gallery',
    'title: No images yet',
    'Nothing captured on this run.',
    '```',
  ].join('\n'));
  assert.deepEqual(emptyDone.map((b) => b.kind), ['paragraph', 'paragraph']);
  assert.equal(emptyDone[0].spans[0].text, 'No images yet');

  // Gallery inside a list item preserves listDepth
  const inList = parseMarkdown([
    '- Review screenshots:',
    '',
    '  ```ui gallery',
    '  | File | Caption |',
    '  |---|---|',
    '  | shots/item.png | Inside list |',
    '  ```',
  ].join('\n'));
  const listGallery = inList.find((b) => b.kind === 'card_gallery');
  assert.ok(listGallery);
  assert.equal(listGallery.listDepth, 1);

  // Nested ui gallery inside an outer code fence stays a code block
  const nested = parseMarkdown([
    '````markdown',
    '```ui gallery',
    '| File | Caption |',
    '|---|---|',
    '| shots/nested.png | Nested |',
    '```',
    '````',
  ].join('\n'));
  assert.deepEqual(nested.map((b) => b.kind), ['code']);
});

test('extractMediaReferencesFromMarkdown includes ui gallery local media in order and skips ordinary/nested fences', () => {
  const md = [
    'First mention `shots/second.png` in text.',
    '',
    '![Zero](shots/zero.png)',
    '',
    '```ts',
    '// ordinary fence must stay skipped',
    'const ignored = "![x](shots/ignored-code.png)";',
    '```',
    '',
    '````markdown',
    '```ui gallery',
    '| File | Caption |',
    '|---|---|',
    '| shots/nested-ignored.png | Nested inside markdown fence |',
    '```',
    '````',
    '',
    '```ui gallery',
    'title: Captured',
    '| File | Caption |',
    '|---|---|',
    '| `/Users/alice/shots/first.png` | First |',
    '| shots/second.png | Upgrades earlier text mention |',
    '| ![Three](<shots/third pic.webp>) | Spaced path |',
    '| https://example.com/remote.png | Ignored http |',
    '| http://example.com/remote2.jpg | Ignored http |',
    '```',
    '',
    '~~~ui gallery',
    '| File | Caption |',
    '|---|---|',
    '| [Fourth](file:///Users/alice/shots/fourth%20shot.png) | Tilde gallery |',
    '~~~',
    '',
    '![Last](shots/last.png)',
  ].join('\n');

  const refs = extractMediaReferencesFromMarkdown(md, '/Users/alice');
  assert.deepEqual(
    refs.map((r) => ({ path: r.path, origin: r.origin, mediaKind: r.mediaKind })),
    [
      { path: 'shots/second.png', origin: 'image', mediaKind: 'image' },
      { path: 'shots/zero.png', origin: 'image', mediaKind: 'image' },
      { path: '/Users/alice/shots/first.png', origin: 'image', mediaKind: 'image' },
      { path: 'shots/third pic.webp', origin: 'image', mediaKind: 'image' },
      { path: 'file:///Users/alice/shots/fourth%20shot.png', origin: 'image', mediaKind: 'image' },
      { path: 'shots/last.png', origin: 'image', mediaKind: 'image' },
    ],
  );

  // Unclosed ui gallery at EOF also extracts its completed rows
  const unclosed = [
    '```ui gallery',
    '| File | Caption |',
    '|---|---|',
    '| shots/eof.png | EOF shot |',
  ].join('\n');
  const eofRefs = extractMediaReferencesFromMarkdown(unclosed);
  assert.deepEqual(eofRefs, [{ path: 'shots/eof.png', origin: 'image', mediaKind: 'image' }]);
});
