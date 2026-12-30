import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as choiceMenu from '../main/ets/state/ChoiceMenuModel.ts';
import { blankComments, closing, split } from '../../../yuyu_kit/src/test/host-contract.mjs';

// An inline arrow bypasses ArkUI's builder transform. Ignore nested callbacks
// such as a menu item's action or a popup's onStateChange.
function hasArrowBuilder(binding, args) {
  const arrow = /^(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*(?::\s*[\w.<>[\]]+\s*)?=>/;
  return split(args, ',').some(part => {
    if (arrow.test(part)) return true;
    if (binding !== 'bindPopup' || !part.startsWith('{')) return false;
    return split(part.slice(1, -1), ',').some(field =>
      /^builder\s*:/.test(field) && arrow.test(field.replace(/^builder\s*:\s*/, '')));
  });
}

function codeOnly(source) {
  return blankComments(source).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gs,
    text => text.replace(/[^\n]/g, ' '));
}

test('BuildProfile.DEBUG is never compared with a boolean literal', () => {
  // Hvigor gives DEBUG a literal type. Comparing it with the opposite value fails compilation.
  const flag = String.raw`\bBuildProfile\s*\.\s*DEBUG\b`;
  const literal = String.raw`\b(?:true|false)\b`;
  const operator = String.raw`[\s)]*[!=]==?[\s(]*`;
  const comparison = new RegExp(`${flag}${operator}${literal}|${literal}${operator}${flag}`, 'g');
  const found = [];
  for (const module of ['entry', 'yuyu_kit']) {
    const root = new URL(`../../../${module}/src/main/`, import.meta.url);
    for (const name of readdirSync(root, { recursive: true }).sort()) {
      if (!/\.e?ts$/.test(name)) continue;
      const source = readFileSync(new URL(name, root), 'utf8');
      if (!source.includes('BuildProfile')) continue;
      for (const match of codeOnly(source).matchAll(comparison)) {
        const line = source.slice(0, match.index).split('\n').length;
        found.push(`${module}/src/main/${name}:${line} ${match[0]}`);
      }
    }
  }
  assert.deepEqual(found, []);
});

// The ArkUI compiler drops struct accessors and leaves $$ unresolved in these bindings.
// Both work in the Node page harness.
function unsupported(source) {
  const code = codeOnly(source);
  const found = [];
  const line = index => code.slice(0, index).split('\n').length;
  for (const match of code.matchAll(/\bstruct\s+([\w$]+)\s*\{/g)) {
    const start = match.index + match[0].length;
    const body = code.slice(start, closing(code, start - 1));
    for (const field of body.matchAll(/\b(get|set)\s+([\w$]+)\s*\(/g)) {
      found.push(`${line(start + field.index)} ${field[1]} ${match[1]}.${field[2]}`);
    }
  }
  for (const match of code.matchAll(/\b(bindMenu|bindPopup|bindContextMenu)\s*\(/g)) {
    const start = match.index + match[0].length;
    const args = code.slice(start, closing(code, start - 1));
    if (args.includes('$$')) found.push(`${line(match.index)} $$ in ${match[1]}`);
    if (hasArrowBuilder(match[1], args)) {
      found.push(`${line(match.index)} arrow builder in ${match[1]}`);
    }
  }
  return found;
}

test('ArkUI structs use methods and menu and popup bindings use supported builders', () => {
  assert.deepEqual(unsupported(`class Model { get value() { return 0; } }
    struct View {
      private get value() { return 1; }
      set value(next: number) {}
      build() {
        Text('$$').bindSheet($$this.open, this.Content)
          .bindMenu(/* $$ */ this.menu()).bindPopup(
            $$this.show, { message: 'hello' })
          .bindContextMenu(this.options(), $$this.trigger)
          .bindMenu($$this.menuOpen, this.Menu)
      }
    }`), ['3 get View.value', '4 set View.value', '7 $$ in bindPopup',
    '9 $$ in bindContextMenu', '10 $$ in bindMenu']);

  assert.deepEqual(unsupported(`
    Text().bindMenu((): void => { this.Options(item); })
      .bindContextMenu(this.open, /* menu */ () => this.Options(item), ResponseType.LongPress)
      .bindPopup(this.open, { builder: () => this.Content(), onStateChange: () => {} })
      .bindMenu(this.Options(item), { onAppear: () => this.log() })
      .bindMenu([{ value: 'Open', action: () => this.open() }])
      .bindPopup(this.open, { builder: this.Content, onStateChange: (event) => {} })
      .swipeAction({ end: { builder: () => this.Options(item) } })`), [
    '2 arrow builder in bindMenu', '3 arrow builder in bindContextMenu', '4 arrow builder in bindPopup',
  ]);

  const root = new URL('../../../', import.meta.url);
  const found = [];
  for (const name of readdirSync(root, { recursive: true }).sort()) {
    if (!name.endsWith('.ets')) continue;
    const source = readFileSync(new URL(name, root), 'utf8');
    for (const issue of unsupported(source)) found.push(`${name}:${issue}`);
  }
  assert.deepEqual(found, []);
});

test('an artifact card only binds a long press when its actions are available', () => {
  const { ArtifactsTabView } = load('pages/ArtifactsTabView.ets', {
    PersistentStorage: { persistProp() {} }, scaledFont: size => size, agentMarkMedia: () => undefined,
  });
  const host = { id: 'work', connection: 'connected' };
  const page = Object.assign(new ArtifactsTabView.struct(), {
    store: { hosts: [host], findSession() {}, isHostCloudEnabled: () => false },
    palette: {}, strings: { language: 'en' }, time: () => '',
    build() { this.Card({ hostId: host.id, title: 'Notes', kind: 'document' }); },
  });
  const menus = () => all(page, 'Stack').filter(node => node.bindContextMenu);
  assert.equal(typeof menus()[0].bindContextMenu[0], 'function');
  page.selecting = true;
  assert.equal(menus().length, 0);
  page.selecting = false;
  host.connection = 'offline';
  assert.equal(menus().length, 0);
});

test('a bot limit menu reopens with current values and preserves other limits changed while open', () => {
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...load('components/ChoiceMenu.ets', choiceMenu),
    scaledFont: size => size, botV2Strings: () => ({ unlimitedLabel: 'Unlimited' }),
  });
  let bot = { id: 'a', hostId: 'h', limits: { maxConcurrent: 1, maxDaily: 3 } };
  const saved = [];
  const page = Object.assign(new BotSettingsPage.struct(), {
    palette: {}, store: {}, lang: () => 'en', bot: () => bot, online: () => true,
    queueBotPatch: (_key, build) => saved.push(build(bot)),
    build() { this.LimitOptionRow('concurrent', 'Limit', ''); },
  });
  page.build = all(page, 'Row').find(row => row.bindMenu).bindMenu[0];
  const selected = () => all(page, 'MenuItem').map(item => item.accessibilityText[0]).filter(text => text.endsWith(', selected'));
  assert.deepEqual(selected(), ['1 session, selected']);
  bot = { ...bot, limits: { ...bot.limits, maxConcurrent: 2 } };
  assert.deepEqual(selected(), ['2 sessions, selected']);
  const menu = controls(page);
  bot = { ...bot, limits: { ...bot.limits, maxDaily: 7 } };
  menu.find(item => item.label === '3 sessions').press();
  assert.deepEqual(saved[0].limits, { maxConcurrent: 3 });
  assert.equal({ ...bot.limits, ...saved[0].limits }.maxDaily, 7);
  bot = { ...bot, id: 'b' };
  menu.find(item => item.label === '4 sessions').press();
  assert.equal(saved.length, 1);
});

test('an open resource menu cannot restore a grant removed on the computer', async () => {
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit, ...load('components/ChoiceMenu.ets', choiceMenu),
    botV2Strings: () => ({ removeAction: 'Remove' }), grantLevelTitle: level => level,
  });
  const folder = { kind: 'folder', path: '/work', level: 'read' };
  const shown = { id: 'a', hostId: 'h', grants: [folder, { ...folder, path: '/other' }] };
  let live = shown;
  const saved = [];
  const page = Object.assign(new BotSettingsPage.struct(), {
    bot: () => live, online: () => true, lang: () => 'en',
    queueBotPatch: (_key, build) => saved.push(build(live)),
    build() { this.GrantLevelMenu(this.bot(), kit.botGrantId(folder)); },
  });
  const menu = controls(page);
  live = { ...shown, grants: [folder] };
  menu.find(item => item.label === 'write').press();
  menu.find(item => item.label === 'Remove').press();
  assert.deepEqual(saved, []);
  controls(page).find(item => item.label === 'Remove').press();
  assert.deepEqual(saved, [{ grants: [] }]);
});

test('successive Bot limit selections send only the chosen field, including unlimited', async () => {
  const { encodeBotChanges } = await import('../main/ets/state/BotProtocol.ts');
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets');
  const bot = { id: 'a', hostId: 'h', limits: {
    maxConcurrent: 1, maxDaily: 12, timeLimitMinutes: 20, maxUnattendedRounds: 4,
  } };
  const writes = [];
  const page = Object.assign(new BotSettingsPage.struct(), {
    bot: () => bot, online: () => true,
    queueBotPatch: (_key, build) => writes.push(encodeBotChanges(build(bot)).limits),
  });
  page.setLimit('concurrent', 3);
  page.setLimit('daily', 5);
  page.setLimit('time', null);
  page.setLimit('rounds', 2);
  assert.deepEqual(writes, [
    { maxConcurrent: 3 }, { maxDaily: 5 }, { timeLimitMinutes: null }, { maxUnattendedRounds: 2 },
  ]);
});


test('BotSettingsPage warns and keeps the identity sheet open when clearing an existing handle', async () => {
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const newBotText = await import('../main/ets/yuyu/YuyuNewBotText.ts');
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit,
    ...newBotText,
    scaledFont: size => size,
    botStrings: () => ({ namePlaceholder: 'Name', oneLineRolePlaceholder: 'Role' }),
    botV2Strings: () => ({ editIdentityTitle: 'Edit identity', cancel: 'Cancel', save: 'Save', savedToast: 'Saved' }),
  });
  let bot = { id: 'a', hostId: 'h', name: 'Helper', handle: 'helper', description: 'Original' };
  let lang = 'en';
  const sent = [];
  const page = Object.assign(new BotSettingsPage.struct(), {
    hostId: 'h',
    botId: 'a',
    palette: {},
    store: {
      textSizeIndex: 2,
      reduceMotion: false,
      updateBot: async (...args) => { sent.push(args); },
      showToast: () => {},
    },
    bot: () => bot,
    online: () => true,
    lang: () => lang,
    build() { this.IdentityEditorModal(); },
  });

  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  page.handleDraft = '';

  assert.ok(textOn(page).includes(newBotText.botHandleCannotBeClearedText('en')));
  assert.equal(controls(page).some(item => item.label === 'Save'), false);
  lang = 'zh-CN';
  assert.ok(textOn(page).includes(newBotText.botHandleCannotBeClearedText('zh-CN')));

  await page.saveIdentity();
  assert.equal(page.identitySheetOpen, true);
  assert.equal(sent.length, 0);

  // Entering a replacement handle clears the warning and allows saving.
  lang = 'en';
  page.handleDraft = 'helper_two';
  assert.equal(textOn(page).includes(newBotText.botHandleCannotBeClearedText('en')), false);
  assert.equal(controls(page).some(item => item.label === 'Save'), true);
  await page.saveIdentity();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][2], { handle: 'helper_two' });
  assert.equal(page.identitySheetOpen, false);

  // A Bot without an existing handle shows no warning when handleDraft stays empty.
  bot = { id: 'a', hostId: 'h', name: 'Helper', handle: '', description: '' };
  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  assert.equal(textOn(page).includes(newBotText.botHandleCannotBeClearedText('en')), false);
  assert.equal(controls(page).some(item => item.label === 'Save'), true);
});
