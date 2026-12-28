import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const { BackSteps } = await import('../main/ets/state/BackSteps.ts');
const settingsTrail = await import('../main/ets/state/SettingsTrail.ts');
const { settingsBack, settingsForward } = settingsTrail;
const titleBarLayout = await import('../main/ets/state/PageTitleBarLayout.ts').catch(() => null);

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

test('wide Settings split keeps Settings sidebar active when opening a computer and switches cleanly', () => {
  assert.equal(typeof settingsTrail.settingsRouteIndex, 'function');
  assert.equal(typeof settingsTrail.replaceAfterSettingsRoute, 'function');
  assert.equal(typeof settingsTrail.truncateToSettingsRoute, 'function');
  assert.equal(typeof settingsTrail.closeFromSettingsRoute, 'function');

  let stack = [{ id: 1, kind: 'settings' }];
  assert.equal(settingsTrail.settingsRouteIndex(stack), 0);

  // Opening a computer from Settings sidebar pushes on top of settings while keeping settings in stack.
  stack = settingsTrail.replaceAfterSettingsRoute(stack, { id: 2, kind: 'host_view', hostId: 'h1' });
  assert.deepEqual(stack.map((r) => `${r.kind}:${r.hostId ?? ''}`), ['settings:', 'host_view:h1']);
  assert.equal(settingsTrail.settingsRouteIndex(stack), 0);

  // Drilling deeper into the computer keeps settings beneath it.
  stack = stack.concat([{ id: 3, kind: 'host_general', hostId: 'h1' }]);
  assert.equal(settingsTrail.settingsRouteIndex(stack), 0);

  // Tapping another computer in the Settings sidebar replaces everything above settings.
  stack = settingsTrail.replaceAfterSettingsRoute(stack, { id: 4, kind: 'host_view', hostId: 'h2' });
  assert.deepEqual(stack.map((r) => `${r.kind}:${r.hostId ?? ''}`), ['settings:', 'host_view:h2']);

  // Tapping a You sub-page in the Settings sidebar truncates back to settings so detail shows it.
  stack = settingsTrail.truncateToSettingsRoute(stack);
  assert.deepEqual(stack.map((r) => r.kind), ['settings']);

  // Tapping Back on the Settings sidebar closes settings and everything opened from it.
  stack = settingsTrail.replaceAfterSettingsRoute(stack, { id: 5, kind: 'host_view', hostId: 'h2' });
  assert.deepEqual(settingsTrail.closeFromSettingsRoute(stack), []);
});

test('PageTitleBar reserves responsive HdsNavigation button margins across phone, medium, and wide panes', () => {
  assert.ok(titleBarLayout !== null, 'PageTitleBarLayout.ts must exist');
  const { computePageTitleBarInsets } = titleBarLayout;

  // Wide tablet pane (like 998vp detail column): HdsNavigation uses 32vp outer margin + 40vp back button = 72vp.
  const wideTwo = computePageTitleBarInsets(998, true, 2);
  assert.equal(wideTwo.edge, 32);
  assert.equal(wideTwo.leftAligned, true);
  assert.ok(wideTwo.left >= 32 + 40 + 12, `wide left ${wideTwo.left} must clear 72vp back button`);
  assert.ok(wideTwo.right >= 32 + 40 + 8 + 40 + 12, `wide right ${wideTwo.right} must clear 2 trailing buttons`);

  const wideThree = computePageTitleBarInsets(998, true, 3);
  assert.ok(wideThree.right >= 32 + 40 * 3 + 8 * 2 + 12, `wide 3-button right ${wideThree.right}`);

  // Medium foldable pane (600..<840vp): 24vp outer margin + 40vp button = 64vp.
  const medTwo = computePageTitleBarInsets(700, true, 2);
  assert.equal(medTwo.edge, 24);
  assert.ok(medTwo.left >= 24 + 40 + 12);
  assert.ok(medTwo.right >= 24 + 40 + 8 + 40 + 12);

  // Compact phone pane (<600vp): 16vp outer margin + 40vp button = 56vp.
  const phoneTwo = computePageTitleBarInsets(390, true, 2);
  assert.equal(phoneTwo.edge, 16);
  assert.ok(phoneTwo.left >= 16 + 40 + 12);
  assert.ok(phoneTwo.right >= 16 + 40 + 8 + 40 + 12);

  // Centered title with 0 or 1 trailing actions stays symmetric and clears the back button on wide screens.
  const wideZero = computePageTitleBarInsets(998, true, 0);
  assert.equal(wideZero.leftAligned, false);
  assert.equal(wideZero.left, wideZero.right);
  assert.ok(wideZero.left >= 32 + 40 + 12);
});

test('a page retains local overlays only while visible, including over a tab', () => {
  const steps = new BackSteps();
  const log = [];
  const open = title => {
    const id = steps.open(() => { steps.close(id); log.push(title); }, false, true);
  };
  open('tab');
  const a = steps.tick();
  steps.page = a;
  assert.equal(steps.covered, false);
  const b = steps.tick();
  steps.page = b;
  open('b');
  assert.equal(steps.covered, true);
  steps.page = a;
  assert.equal(steps.covered, false);
  assert.equal(steps.back(a, true), false);
  const workbench = steps.tick();
  open('workbench');
  assert.equal(steps.back(workbench), true);
  assert.deepEqual(log, ['workbench']);
  steps.page = b;
  assert.equal(steps.back(b), true);
  steps.page = undefined;
  assert.equal(steps.back(), true);
  assert.deepEqual(log, ['workbench', 'b', 'tab']);
});
