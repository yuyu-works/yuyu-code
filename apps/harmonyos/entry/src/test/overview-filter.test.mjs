import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { activeReviewFilter } from '../../../yuyu_kit/src/main/ets/model/ReviewDesk.ts';

const source = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const page = source('pages/OverviewPage.ets');
const index = source('pages/Index.ets');

/** The text from `start` to the brace that closes the first one opened after it. */
function block(text, start) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `${start} is gone`);
  let depth = 0;
  for (let i = text.indexOf('{', from); i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  throw new Error(`${start} does not end`);
}

/** An object with the page's own methods, which run as they are written there. */
function withMethods(text, names, state, scope = {}) {
  const methods = names.map((name) => block(text, `private ${name}(`)).join('\n');
  const made = new Function(...Object.keys(scope),
    `${stripTypeScriptTypes(`class Page { ${methods} }`)}\nreturn new Page();`)(...Object.values(scope));
  return Object.assign(made, state);
}

const kinds = ['permission', 'plan', 'delivery', 'delivery', 'failure', 'failure'];
const review = kinds.map((category, i) => ({ key: `k${i}`, hostId: 'h1', category }));

/** Overview as Index draws it for `route`, on a phone. */
function overview(route, opened) {
  const passed = block(index, "OverviewPage({");
  const handler = (name) => new Function('route',
    `return ${stripTypeScriptTypes(`(${block(passed, `${name}: (`).slice(name.length + 2)})`)}`);
  return withMethods(page, ['filterInEffect', 'visibleReview', 'pickFilter', 'openReviewItem'], {
    review,
    isWide: false,
    selecting: false,
    selectedKey: '',
    reviewFilter: new Function('route', `return ${/reviewFilter: (.*),\n/.exec(passed)[1]}`)(route),
    onPickFilter: handler('onPickFilter')(route),
    onOpenDetail: (...args) => opened.push(args),
    selectFirstWhenWide() {},
  }, {
    activeReviewFilter,
    countReviewFilterBuckets: (items) => items,
    countMatching: (items, filter) => items.filter((item) => filter === 'all' || item.category === filter).length,
    filterReviewItems: (items, filter) => items.filter((item) => filter === 'all' || item.category === filter),
  });
}

test('the filter picked in Overview is still picked when the user comes back to it', () => {
  const route = { id: 'r1', kind: 'overview' };
  const first = overview(route, []);
  assert.equal(first.reviewFilter, 'all');
  first.pickFilter('delivery');

  const again = overview(route, []);
  assert.equal(again.filterInEffect(), 'delivery');
  assert.deepEqual(again.visibleReview().map((item) => item.key), ['k2', 'k3']);
  assert.equal(overview({ id: 'r2', kind: 'overview' }, []).reviewFilter, 'all');
});

test('the page of an item keeps to the filter it was opened from', () => {
  const opened = [];
  const list = overview({ id: 'r1', kind: 'overview' }, opened);
  list.pickFilter('delivery');
  list.openReviewItem(review[2]);
  assert.deepEqual(opened, [['k2', 'h1', 'delivery']]);

  const routes = [];
  const app = withMethods(index, ['openOverviewDetail'], {
    nextRouteId: () => 'r2',
    pushRoute: (route) => routes.push(route),
  });
  app.openOverviewDetail(...opened[0]);
  assert.equal(routes[0].overviewFilter, 'delivery');
  assert.match(index, /this\.openOverviewDetail\(rowId, hId, filter\)/);
  const detail = block(index.slice(index.indexOf("route.kind === 'overview_detail'")), 'OverviewDetailPage({');
  assert.match(detail, /filter: route\.overviewFilter \?\? 'all'/);
});

test('a filter that shows nothing any more is not handed on, as the item would not be found', () => {
  const opened = [];
  const list = overview({ id: 'r1', kind: 'overview' }, opened);
  list.pickFilter('delivery');
  list.review = review.filter((item) => item.category !== 'delivery');
  list.openReviewItem(review[0]);
  assert.deepEqual(opened, [['k0', 'h1', 'all']]);
});
