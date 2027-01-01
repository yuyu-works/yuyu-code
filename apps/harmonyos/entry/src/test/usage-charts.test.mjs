import assert from 'node:assert/strict';
import test from 'node:test';

import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as format from '../main/ets/components/UsageFormat.ts';
import * as stats from '../main/ets/components/UsageStats.ts';

const { UsageBarChart } = load('components/UsageCharts.ets', { ...format, ...stats });
const { scaledFont } = load('theme/Typography.ets');

function labels(width, language, size, timeOfDay, hours = 24) {
  const marks = [];
  const height = 146;
  // Exercise the real drawing calls with normal and enlarged glyph advances.
  const context = {
    width, height, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {},
    measureText(text) {
      return { width: Array.from(text, c => c === ' ' || c === ':' ? 3 : 7).reduce((a, b) => a + b, 0) * scaledFont(1, size) };
    },
    fillText(text, x, y, maxWidth = Infinity) {
      if (y !== height) {
        assert.match(this.font, /Outfit-SemiBold/);
        assert.equal(this.letterSpacing, -0.015 * scaledFont(11, size) + 'vp');
        return;
      }
      assert.equal(this.font, '11vp sans-serif');
      assert.equal(this.letterSpacing, '0vp');
      const span = Math.min(this.measureText(text).width, maxWidth);
      const left = x - (this.textAlign === 'center' ? span / 2 : this.textAlign === 'right' ? span : 0);
      marks.push({ text, left, right: left + span });
    },
  };
  const bars = Array.from({ length: hours }, (_, hour) => ({
    from: new Date(2026, 1, 10, hour).getTime(), byAgent: new Map(),
  }));
  const chart = open(UsageBarChart, { context, ready: true, axisSize: scaledFont(11, size), bars, unit: 'hour', timeOfDay, language, palette: {} });
  chart.redraw();
  return marks;
}

for (const language of ['en', 'zh-CN']) {
  for (const size of [2, 6]) {
    test(`hour ticks fit the plot with a gap in ${language} at size ${size}`, () => {
      for (const timeOfDay of [false, true]) {
        for (const width of [182, 260, 308, 600]) {
          const marks = labels(width, language, size, timeOfDay);
          assert.ok(marks.length >= 2 && marks.length <= 4);
          if (width >= 308) assert.equal(marks.length, 4);
          assert.match(marks[0].text, language === 'en' ? /^12(:00)? AM$/ : /^0:00$/);
          assert.match(marks.at(-1).text, language === 'en' ? /^6(:00)? PM$/ : /^18:00$/);
          for (const [i, mark] of marks.entries()) {
            assert.ok(mark.left >= 45 && mark.right <= width - 5);
            if (i) assert.ok(mark.left - marks[i - 1].right >= 5, JSON.stringify(marks));
          }
        }
      }
      const edge = labels(260, language, size, false, 19);
      assert.ok(edge.at(-1).right <= 255);
      assert.match(edge.at(-1).text, language === 'en' ? /^6(:00)? PM$/ : /^18:00$/);
    });
  }
}

test('a selected day and the chart axis use currency symbols resolved for the whole range', async () => {
  const types = await import('../main/ets/state/UsageTypes.ts');
  const { UsageCalendar } = await import('../main/ets/state/UsageCalendar.ts');
  const { UsageDashboard } = load('components/UsageDashboard.ets', { ...types, ...format, ...stats });
  const calendar = new UsageCalendar(1, 'Local');
  const from = new Date(2026, 1, 10).getTime();
  const range = { from, to: calendar.add(4, from) };
  const days = ['CNY', 'JPY', 'CAD', 'USD'].map((currency, day) => ({
    day, agentId: 'a', parts: { ...types.emptyParts(), input: 1, cost: 2,
      currencies: [{ currency, cost: 12.5, cacheSaved: 0 }] },
  }));
  const page = { calendar, starts: calendar.dayStarts(range), today: from, range, scope: 'computer', hours: null,
    summary: { agents: ['a'], days, clock: [], projects: [], models: [] } };
  const board = open(UsageDashboard, { page, language: 'en', metric: 'cost', palette: {} });
  for (const [index, sign] of ['CN¥', 'JP¥', 'CA$', 'US$'].entries()) {
    board.selected = board.trend.bars[index].from;
    assert.ok(board.pickedLabel().includes(sign + '12.50'), board.pickedLabel());
  }
  assert.equal(board.amount(2), 'US$2.00');
  assert.equal(format.UsageFormat.axisValue(2, 'cost', 'en', board.dollarSign()), 'US$2');
  assert.equal(format.UsageFormat.usd(2), '$2.00');
  board.page = { ...page, summary: { ...page.summary, days: days.slice(3) } };
  board.refresh();
  assert.equal(board.amount(2), '$2.00');
});

test('a disk total shows only the overview until a complete reading supplies the details', () => {
  const { UsageDashboard } = load('components/UsageDashboard.ets', {
    ...format, ...stats, scaledFont, projectStrings: () => ({ readingDots: 'Reading…' }),
  });
  const sections = ['overview', 'trendCard', 'breakdown', 'timeOfDay', 'activityCard'];
  for (const provisional of [true, false]) {
    const board = new UsageDashboard.struct();
    board.page = { provisional, dailyOnly: provisional };
    board.palette = {};
    board.clockValues = provisional ? [] : Array(24).fill(0);
    const shown = [];
    for (const name of sections) board[name] = () => { shown.push(name); };
    textOn(board);
    assert.deepEqual(shown, provisional ? ['overview'] : sections);
    if (!provisional) {
      delete board.trendCard;
      board.loading = true;
      board.rangeLabel = 'Today';
      board.agentOrder = ['a'];
      board.clockValues = [];
      shown.length = 0;
      const pending = textOn(board);
      assert.ok(pending.includes('Reading…') && pending.includes('By hour · Today'));
      assert.deepEqual(shown, ['overview', 'breakdown', 'activityCard']);
      board.loading = false;
      assert.ok(textOn(board).includes('By day · Today'));
    }
  }
});
