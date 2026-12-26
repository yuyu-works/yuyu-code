// What is added to an artifact page goes after its doctype, and a page that starts with thousands of
// comments is prepared at once (#298).
import test from 'node:test';
import assert from 'node:assert/strict';
import { doctypeEnd, prepareArtifactHtml, prepareCanvasFrameHtml } from '../main/ets/model/ArtifactModels.ts';

const NOTES = '<!-- a note -->\n'.repeat(5_000);
const page = (html) => prepareArtifactHtml(html, '', 'index.html', 'm', false, false);
const frame = (html) => prepareCanvasFrameHtml(html, 800, false, true);

test('a doctype counts only after spaces and comments', () => {
  for (const before of ['', '\uFEFF \n', '<!-- a -->', '<!-- > <p> -- -->\n<!----> ']) {
    const start = `${before}<!DOCTYPE html>`;
    assert.equal(doctypeEnd(`${start}<p>a</p>`), start.length, start);
  }
  for (const html of ['', ' ', '<p>', '<p>a</p><!doctype html>', '<!doctype html', '<!doctypes>', '<!-- <!doctype html>',
    // The comment ends at its first `-->`, and text is no part of a page's start.
    '<!-- a --> b --><!doctype html>']) {
    assert.equal(doctypeEnd(html), 0, html);
  }
});

test('thousands of comments before a page are read at once, for the page and for the frame of a canvas', () => {
  for (const prepare of [page, frame]) {
    const started = performance.now();
    const [added] = prepare('<!doctype html>|').slice('<!doctype html>'.length).split('|');
    assert.ok(added.includes('Content-Security-Policy'));
    assert.ok(prepare(`${NOTES}<!doctype html><p>Hi</p>`).includes(`${NOTES}<!doctype html><`));
    assert.equal(prepare(`${NOTES}<div>Hi</div>`).endsWith(prepare === page ? '<div data-kettu-src="m:80000">Hi</div>' : `${NOTES}<div>Hi</div>`), true);
    assert.ok(prepare(`${NOTES}<!-- open`).endsWith(`${NOTES}<!-- open`));
    assert.ok(performance.now() - started < 1_000);
  }
});
