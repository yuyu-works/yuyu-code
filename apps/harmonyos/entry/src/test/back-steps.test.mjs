import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const { BackSteps } = await import('../main/ets/state/BackSteps.ts');
const { settingsBack, settingsForward } = await import('../main/ets/state/SettingsTrail.ts');

/** The app around the steps: pages by the number they were opened with. */
function app() {
  const steps = new BackSteps();
  const pages = [];
  const log = [];
  return {
    steps,
    log,
    push(name) { pages.push({ name, id: steps.tick() }); },
    step(name, over = false) {
      const id = steps.open(() => { log.push(name); steps.close(id); }, over);
      return id;
    },
    back() {
      if (steps.back(pages.at(-1)?.id)) return;
      if (pages.length > 0) log.push(pages.pop().name);
      else if (!steps.back()) log.push('leave');
    },
  };
}

test('what opened last closes first: the dialog, the page inside, the page', () => {
  const a = app();
  a.push('settings');
  a.step('one computer');
  a.step('dialog', true);
  for (let i = 0; i < 4; i++) a.back();
  assert.deepEqual(a.log, ['dialog', 'one computer', 'settings', 'leave']);
});

test('a page opened over a page inside another closes first', () => {
  const a = app();
  a.push('library');
  a.step('recently deleted');
  a.push('viewer');
  a.back();
  assert.deepEqual(a.log, ['viewer']);
  a.back();
  assert.deepEqual(a.log, ['viewer', 'recently deleted']);
});

test('a sheet over the app closes before a page that opened under it', () => {
  const a = app();
  a.step('pairing', true);
  a.push('session');
  a.back();
  a.back();
  assert.deepEqual(a.log, ['pairing', 'session']);
});

test('a step inside a dialog goes before the dialog', () => {
  const a = app();
  a.push('session');
  a.step('panels', true);
  a.step('panels: files');
  a.back();
  a.back();
  a.back();
  assert.deepEqual(a.log, ['panels: files', 'panels', 'session']);
});

test('a page inside a tab waits until its tab shows again', () => {
  const a = app();
  a.steps.tab = 1;
  a.step('recently deleted');
  a.steps.tab = 0;
  a.back();
  assert.deepEqual(a.log, ['leave']);
  a.steps.tab = 1;
  a.back();
  assert.deepEqual(a.log, ['leave', 'recently deleted']);
});

test('one that closed by itself is no step any more', () => {
  const a = app();
  const id = a.step('dialog', true);
  a.steps.close(id);
  a.back();
  assert.deepEqual(a.log, ['leave']);
});

test('a page of You goes back to where it was opened from', () => {
  // You, then App icon from its own row.
  let trail = settingsForward([], 'none');
  assert.deepEqual(settingsBack(trail, false), { page: 'none', trail: [] });
  // You, Appearance, App icon.
  trail = settingsForward(settingsForward([], 'none'), 'appearance');
  assert.deepEqual(settingsBack(trail, false), { page: 'appearance', trail: ['none'] });
  // Opened from search: back to search.
  assert.equal(settingsBack([], false), undefined);
});

test('beside the list of You, back from one of its pages leaves You', () => {
  assert.equal(settingsBack(['none'], true), undefined);
  assert.deepEqual(settingsBack(['none', 'appearance'], true), { page: 'appearance', trail: ['none'] });
});

test('a sheet drawn over a page closes before the page, and stays while another page is over it', () => {
  const a = app();
  a.push('bot');
  a.step('bot arrow');
  a.step('task details');
  a.push('session');
  a.back();
  assert.deepEqual(a.log, ['session']);
  a.back();
  a.back();
  assert.deepEqual(a.log, ['session', 'task details', 'bot arrow']);
});

test('every dimmed layer a tap closes is a Scrim, so the system back closes it too', () => {
  const root = new URL('../main/ets/', import.meta.url);
  const byHand = [];
  for (const file of readdirSync(root, { recursive: true })) {
    // The shell closes its own layers in `onBackPress`.
    if (!file.endsWith('.ets') || file === 'pages/Index.ets') continue;
    const source = readFileSync(new URL(file, root), 'utf8');
    if (/\.backgroundColor\((?:'#55000000'|this\.palette\.scrim)\)\s*\.onClick\(/.test(source)) byHand.push(file);
  }
  assert.deepEqual(byHand, []);
});
