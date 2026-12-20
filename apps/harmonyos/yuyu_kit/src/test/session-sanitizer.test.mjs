import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConversationRows,
  markdownSpans,
  parseMarkdown,
  sanitizeSessionMarkdown,
  sanitizeSessionText,
  stripBotContextPreamble,
  summarizeSessionReply,
} from '../main/ets/index.ts';
import { OptimisticSend } from '../../../entry/src/main/ets/state/OptimisticSend.ts';

const OPEN = '\uE200';
const CLOSE = '\uE201';
const SEP = '\uE202';

function token(kind, ...parts) {
  return OPEN + kind + (parts.length > 0 ? SEP + parts.join(SEP) : '') + CLOSE;
}

function spansText(spans) {
  return spans.map(span => span.text).join('');
}

test('removes closed OpenAI/Codex PUA citation markers without damaging surrounding prose or punctuation', () => {
  assert.equal(
    sanitizeSessionText(`HarmonyOS API 23 supports this ${token('cite', 'turn2view0')}.`),
    'HarmonyOS API 23 supports this.',
  );
  assert.equal(
    sanitizeSessionText(`中文结论${token('cite', 'turn0search1', 'turn2view0')}，补充说明 ${token('filecite', 'turn0file0')}。`),
    '中文结论，补充说明。',
  );
  assert.equal(
    sanitizeSessionText(`Word1 ${token('cite', 'turn0view0')} word2`),
    'Word1 word2',
  );
  assert.equal(
    sanitizeSessionText(`Word1${token('cite', 'turn0view0')} word2`),
    'Word1 word2',
  );
  assert.equal(
    sanitizeSessionText(
      `All tags ${token('navlist', 'Docs', 'turn0news0')}${token('oaicite', '{"number":1}')} ` +
      `${token('i', 'turn0image0')} ${token('image', 'turn0image1')} ` +
      `${token('image_group', '{"query":"fox"}')} ${OPEN}turn2view0${CLOSE}!`,
    ),
    'All tags!',
  );
});

test('extracts display names from PUA entity markers while preserving surrounding spaces and markdown', () => {
  assert.equal(
    sanitizeSessionText(`Built by ${token('entity', '["company","OpenAI","ai company"]')} in San Francisco.`),
    'Built by OpenAI in San Francisco.',
  );
  assert.equal(
    sanitizeSessionText(`Led by ${token('entity', '["people","Sam Altman",0]')} ${token('cite', 'turn0view0')}.`),
    'Led by Sam Altman.',
  );
  assert.equal(
    sanitizeSessionText(`Listen to ${token('entity', '["song","Hello [Remix]"]')}`),
    'Listen to Hello [Remix]',
  );
  assert.equal(
    sanitizeSessionText(`Read ${token('entity', '["book","The \\"Clean\\" Guide"]')} today.`),
    'Read The "Clean" Guide today.',
  );
  assert.equal(
    sanitizeSessionText(`City: ${token('entity', '["city","北京","中国首都"]')}`),
    'City: 北京',
  );
  assert.equal(
    sanitizeSessionText(`Single: ${token('entity', '["Kettu"]')}, fallback: ${OPEN}entity${SEP}company${SEP}KettuAI${CLOSE}`),
    'Single: Kettu, fallback: KettuAI',
  );
  const boldEntity = markdownSpans(`**${token('entity', '["company","OpenAI"]')}** released updates ${token('cite', 'turn1view0')}`);
  assert.deepEqual(boldEntity, [
    { text: 'OpenAI', style: 'strong' },
    { text: ' released updates', style: 'plain' },
  ]);
});

test('hides unclosed streaming PUA citation and entity fragments without flashing raw tokens', () => {
  const citationSteps = [
    `Result ${OPEN}`,
    `Result ${OPEN}c`,
    `Result ${OPEN}ci`,
    `Result ${OPEN}cite`,
    `Result ${OPEN}cite${SEP}`,
    `Result ${OPEN}cite${SEP}turn2vi`,
    `Result ${OPEN}filecite${SEP}turn0f`,
    `Result ${OPEN}nav`,
    `Result ${OPEN}oai`,
    `Result ${OPEN}image_`,
    `Result ${OPEN}turn2vi`,
    `Result ${token('cite', 'turn0search0')}${OPEN}cite${SEP}turn1vi`,
    `Result ${token('cite', 'turn0search0')} ${OPEN}cite${SEP}turn1vi`,
  ];
  for (const step of citationSteps) {
    assert.equal(sanitizeSessionText(step), 'Result', `expected clean text for ${JSON.stringify(step)}`);
  }

  const entitySteps = [
    `Use ${OPEN}e`,
    `Use ${OPEN}ent`,
    `Use ${OPEN}entity`,
    `Use ${OPEN}entity${SEP}["company","Open`,
  ];
  for (const step of entitySteps) {
    assert.equal(sanitizeSessionText(step), 'Use ', `expected preserved space before entity for ${JSON.stringify(step)}`);
  }

  // Simulate live streaming updates through ConversationRows.
  const rows = new ConversationRows();
  const streamed = rows.build([{ id: 'r1', kind: 'assistant', text: `Answer ${OPEN}cite${SEP}turn2vi`, createdAt: 1 }]);
  assert.equal(spansText(streamed[0].markdown[0].spans), 'Answer');
  const finished = rows.build([{ id: 'r1', kind: 'assistant', text: `Answer ${token('cite', 'turn2view0')}.`, createdAt: 1 }]);
  assert.equal(spansText(finished[0].markdown[0].spans), 'Answer.');
});

test('preserves fenced code blocks, inline code, ASCII escapes, and unrelated PUA glyphs untouched', () => {
  const rawCitation = token('cite', 'turn2view0');
  const md = [
    `Inline \`${rawCitation}\` and double \`\`${rawCitation}\`\` stay verbatim ${rawCitation}.`,
    '',
    '```ts',
    `const marker = '${rawCitation}';`,
    '```',
    '',
    '~~~txt',
    `${OPEN}cite${SEP}turn0unclosed`,
    '~~~',
    '',
    'ASCII escape \\uE200cite\\uE202turn2view0\\uE201 stays intact.',
    '',
    `Unrelated PUA: ${OPEN} folder, \uE000math, \uF001icon, ${OPEN}turnip${CLOSE}.`,
  ].join('\n');

  const blocks = parseMarkdown(md);
  assert.deepEqual(blocks.map(block => block.kind), ['paragraph', 'code', 'code', 'paragraph', 'paragraph']);

  // Inline code spans retain literal PUA characters, while outer citation is removed.
  const codeSpans = blocks[0].spans.filter(span => span.style === 'code').map(span => span.text);
  assert.deepEqual(codeSpans, [rawCitation, rawCitation]);
  assert.equal(blocks[0].spans[blocks[0].spans.length - 1].text, ' stay verbatim.');

  // Multi-backtick inline code containing an inner backtick is also preserved by sanitizeSessionText.
  assert.equal(
    sanitizeSessionText(`Double \`\`code with \` and ${rawCitation}\`\` tail ${rawCitation}.`),
    `Double \`\`code with \` and ${rawCitation}\`\` tail.`,
  );

  // Fenced code blocks (``` and ~~~) retain literal PUA characters verbatim.
  assert.equal(blocks[1].code, `const marker = '${rawCitation}';`);
  assert.equal(blocks[2].code, `${OPEN}cite${SEP}turn0unclosed`);

  // ASCII escape and unrelated PUA glyphs are untouched.
  assert.equal(spansText(blocks[3].spans), 'ASCII escape \\uE200cite\\uE202turn2view0\\uE201 stays intact.');
  assert.equal(
    spansText(blocks[4].spans),
    `Unrelated PUA: ${OPEN} folder, \uE000math, \uF001icon, ${OPEN}turnip${CLOSE}.`,
  );

  // Unfinished streaming inline code protects trailing PUA sequence.
  assert.equal(
    sanitizeSessionText(`Raw string is \`${OPEN}cite${SEP}turn0`),
    `Raw string is \`${OPEN}cite${SEP}turn0`,
  );
});

test('handles citations across headings, lists, quotes, tables, and drops citation-only paragraphs', () => {
  const md = [
    `## Overview ${token('cite', 'turn0view0')}`,
    '',
    token('cite', 'turn0view0'),
    '',
    `- Point one ${token('cite', 'turn0search1')}`,
    `- ${OPEN}entity${SEP}["company","Open`,
    '',
    `> Quoted claim ${token('cite', 'turn1view0')}`,
    '',
    '| Key | Source |',
    '| --- | --- |',
    `| API | Docs ${token('navlist', 'A | B', 'turn0news0')} |`,
    '',
    'Line one.',
    token('cite', 'turn2view0'),
    `Line two ${OPEN}cite${SEP}turn3`,
  ].join('\n');

  const blocks = parseMarkdown(md);
  // Note: the second list item is NOT the last line of the document, so unclosed entity stays until last line;
  // check streaming list item when it IS the last line separately below.
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'list', 'list', 'quote', 'table', 'paragraph']);
  assert.equal(spansText(blocks[0].spans), 'Overview');
  assert.equal(spansText(blocks[1].spans), 'Point one');
  assert.equal(spansText(blocks[3].spans), 'Quoted claim');
  assert.equal(blocks[4].rows[1].length, 2);
  assert.equal(spansText(blocks[4].rows[1][1]), 'Docs');
  assert.equal(spansText(blocks[5].spans), 'Line one.\nLine two');

  // Streaming list item / heading starting with \uE200 must keep its block kind rather than flashing "-" or "##".
  const streamingList = parseMarkdown(`- ${OPEN}`);
  assert.equal(streamingList.length, 1);
  assert.equal(streamingList[0].kind, 'list');
  assert.equal(spansText(streamingList[0].spans), '');

  const streamingEntityList = parseMarkdown(`- ${OPEN}entity${SEP}["company","Open`);
  assert.equal(streamingEntityList.length, 1);
  assert.equal(streamingEntityList[0].kind, 'list');
  assert.equal(spansText(streamingEntityList[0].spans), '');

  // Paragraph of citations alone produces no blocks.
  assert.deepEqual(parseMarkdown(`${token('cite', 'turn0view0')}\n\n${token('filecite', 'turn0file0')}`), []);
});

test('formats Codex file-citation directives outside code while preserving code and normal text', () => {
  assert.equal(
    sanitizeSessionText(
      'See :codex-file-citation{path="db/schema.sql" line_range_start=12 line_range_end=20} ' +
      'and :codex-file-citation{path="reports/2026 财报.xlsx" line_range_start=3}.',
    ),
    'See schema.sql:12-20 and 2026 财报.xlsx:3.',
  );
  // Code spans keep raw directive untouched; missing path stays untouched.
  assert.equal(
    sanitizeSessionText('Raw `:codex-file-citation{path="a.ts"}` and :codex-file-citation{line_range_start=1}.'),
    'Raw `:codex-file-citation{path="a.ts"}` and :codex-file-citation{line_range_start=1}.',
  );
});

test('summarizeSessionReply cleans Overview previews without dropping prose or leaking citations', () => {
  assert.equal(
    summarizeSessionReply(`<strong>Ready</strong> for API 23 ${token('cite', 'turn2view0')}\nDetails`),
    'Ready for API 23',
  );
  assert.equal(
    summarizeSessionReply(`${token('cite', 'turn0view0')}\n${token('entity', '["company","OpenAI"]')} updated docs`),
    'OpenAI updated docs',
  );
  assert.equal(summarizeSessionReply(`${OPEN}cite${SEP}turn2vi`), '');
  assert.equal(
    sanitizeSessionMarkdown(`Checking Array<string> ${token('cite', 'turn0view0')}`),
    'Checking Array<string>',
  );
});

test('stripBotContextPreamble matches iOS BotContextPreamble semantics without affecting body text', () => {
  const preamble = '<kettu-bot-context>\nYou are Kettu Bot "Dev" (@dev, id=bot_1).\n</kettu-bot-context>';
  assert.equal(stripBotContextPreamble(`${preamble}\n\nShip build 21`), 'Ship build 21');
  assert.equal(
    stripBotContextPreamble(
      '<kettu-bot-context>\r\nBot role\r\n</kettu-bot-context>\r\n   \r\n\t\r\n  indented first line\r\nsecond line',
    ),
    '  indented first line\r\nsecond line',
  );
  assert.equal(
    stripBotContextPreamble('<kettu-bot-context>\nfirst\n</kettu-bot-context>\n\n<kettu-bot-context>\nsecond\n</kettu-bot-context>\n\nActual message'),
    'Actual message',
  );
  assert.equal(stripBotContextPreamble(`${preamble}\n\n`), '');
  assert.equal(stripBotContextPreamble(preamble), '');

  // Ordinary messages, mid-body tags, unclosed tags, and inline tags stay untouched.
  const midBody = `Inspect this:\n${preamble}\nthanks`;
  assert.equal(stripBotContextPreamble(midBody), midBody);
  const unclosed = '<kettu-bot-context>\nNo closing tag\nhello';
  assert.equal(stripBotContextPreamble(unclosed), unclosed);
  const inlineOpen = '<kettu-bot-context> is a tag\n</kettu-bot-context>\nhello';
  assert.equal(stripBotContextPreamble(inlineOpen), inlineOpen);
  const inlineClose = '<kettu-bot-context>\nbody\n</kettu-bot-context> inline text';
  assert.equal(stripBotContextPreamble(inlineClose), inlineClose);

  // ConversationRows strips leading preamble on user bubbles.
  const rows = new ConversationRows();
  const built = rows.build([{ id: 'u1', kind: 'user', text: `${preamble}\n\nShip build 21`, createdAt: 1 }]);
  assert.equal(spansText(built[0].markdown[0].spans), 'Ship build 21');

  // OptimisticSend matches legacy host echo carrying a leading bot context preamble.
  const sends = new OptimisticSend();
  sends.append([], 'local', 'Ship build 21', false, 1000);
  const echo = {
    id: 'echo',
    kind: 'user',
    content: [{ type: 'text', text: `${preamble}\r\n\r\nShip build 21` }],
    device: { id: 'phone' },
    at: 1001,
  };
  sends.reconcile([echo], 'phone', new Set(['echo']));
  assert.equal(sends.waiting, false);
  assert.equal(sends.renderId(echo), 'local');
});
