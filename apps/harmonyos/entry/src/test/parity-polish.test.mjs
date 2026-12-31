// Keep these checks scoped to the new pages and the shared controls they use.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';

const root = new URL('../main/ets/', import.meta.url);
const shared = ['GlassParts', 'Drawer', 'PopMenu'];
const pages = [
  'ShellPage', 'ShellTabs', 'ArchiveBar', 'BotAboutPage', 'BotChatHeader', 'ComputersPage',
  'LibraryPage', 'NeedPage', 'NewSessionPage', 'ProjectPage', 'RoutinesPage', 'SearchPage',
  'OverviewShell', 'OverviewView', 'OverviewDetailPage', 'SessionHeader', 'YouPage',
];
const sources = Object.fromEntries([...shared, ...pages].map(name => {
  const prefix = shared.includes(name) ? 'components/' : 'yuyu/parity/Yuyu';
  return [name, blankComments(readFileSync(new URL(prefix + name + '.ets', root), 'utf8'))];
}));

// Walk over the builder body, keeping only the attributes on this node, not those on its children.
function* components([name, code]) {
  for (const match of code.matchAll(/(?<![.\w])([A-Z]\w*)\(/g)) {
    const start = match.index + match[0].length;
    let at = closing(code, start - 1) + 1;
    const args = code.slice(start, at - 1);
    const body = at + /^\s*/.exec(code.slice(at))[0].length;
    if (code[body] === '{') at = closing(code, body) + 1;
    const children = code.slice(body, at);
    const attrs = new Map();
    for (let next; (next = /^\s*\.(\w+)\(/.exec(code.slice(at)));) {
      const open = at + next[0].length - 1;
      at = closing(code, open) + 1;
      attrs.set(next[1], code.slice(open + 1, at - 1));
    }
    const line = code.slice(0, match.index).split('\n').length;
    yield { name, kind: match[1], args, attrs, children, where: name + ':' + line + ' ' + match[1] };
  }
}
const nodes = Object.entries(sources).flatMap(entry => [...components(entry)]);
const projectList = [...components(['ProjectListPage',
  blankComments(readFileSync(new URL('yuyu/parity/YuyuProjectListPage.ets', root), 'utf8'))])];
const clickable = nodes.filter(({ attrs }) => attrs.has('onClick') && attrs.get('accessibilityLevel') !== "'no'");

test('text rows grow at large sizes and bar titles can shrink before taking a second line', () => {
  for (const { kind, attrs, children, where } of nodes) {
    if (['Text', 'TextInput', 'Search', 'Button'].includes(kind) ||
        (['Row', 'Flex', 'Column'].includes(kind) && children.includes('Text('))) {
      assert.doesNotMatch(attrs.get('height') ?? '', /^(?:\d|BarSize|MenuSize|HomeSize|POP_)/, where);
    }
  }
  // The shared project list owns the page heading. This page still builds the worktree drawer.
  assert.match(sources.ProjectPage, /DrawerBar\(\{ title: projectStrings\([^)]*\)\.worktreesTitle/);
  const title = projectList.find(node => node.kind === 'Text' && node.args === 'this.title()');
  assert.match(title.attrs.get('maxFontSize') ?? '', /scaledFont\(16, this.textSizeIndex\)/);
  assert.ok(title.attrs.has('minFontSize'));
  assert.match(title.attrs.get('heightAdaptivePolicy') ?? '', /MIN_FONT_SIZE_FIRST/);
  assert.ok(Number(title.attrs.get('maxLines')) >= 2);
  for (const name of ['Drawer', 'ArchiveBar', 'BotChatHeader', 'ComputersPage', 'LibraryPage', 'NeedPage',
    'NewSessionPage', 'RoutinesPage', 'SessionHeader', 'YouPage']) {
    const titles = nodes.filter(node => node.name === name && node.attrs.has('maxFontSize'));
    assert.ok(titles.length > 0, name);
    for (const { attrs, where } of titles) {
      assert.ok(attrs.has('minFontSize'), where);
      assert.match(attrs.get('heightAdaptivePolicy') ?? '', /MIN_FONT_SIZE_FIRST/, where);
      assert.ok(Number(attrs.get('maxLines')) >= 2, where);
    }
  }
});

test('long English labels can wrap and single-line secondary text uses an ellipsis', () => {
  for (const { name, kind, attrs, where } of nodes) {
    if (kind !== 'Text') continue;
    if (attrs.get('maxLines') === '1') {
      assert.match(attrs.get('textOverflow') ?? '', /TextOverflow\.Ellipsis/, where);
      assert.ok(!['GlassParts', 'PopMenu'].includes(name), where);
    }
    assert.notEqual(attrs.get('wordBreak'), 'WordBreak.BREAK_ALL', where);
  }
  for (const name of ['BotAboutPage', 'ComputersPage', 'LibraryPage', 'NewSessionPage']) {
    assert.match(sources[name], /wrap:\s*FlexWrap\.Wrap/, name);
  }
  assert.match(sources.LibraryPage, /Text\(art\.hostName\)[^;]+wordBreak\(WordBreak\.BREAK_WORD\)/);
  const chipRail = nodes.find(node => node.name === 'ComputersPage' && node.kind === 'Scroll' &&
    node.attrs.get('id')?.includes('computer-chips'));
  assert.match(chipRail?.attrs.get('align') ?? '', /Alignment\.Start/);
  assert.match(chipRail?.attrs.get('scrollable') ?? '', /ScrollDirection\.Horizontal/);
  const panels = nodes.find(node => node.name === 'BotAboutPage' && node.kind === 'Flex' &&
    node.children.includes('this.profile.panels'));
  assert.match(panels?.args ?? '', /alignItems:\s*ItemAlign\.Stretch/);
  const state = nodes.find(node => node.name === 'ProjectPage' && node.args.startsWith('treeState('));
  assert.match(state?.attrs.get('constraintSize') ?? '', /maxWidth:\s*'\d+%'/);
  assert.equal(state.attrs.get('wordBreak'), 'WordBreak.BREAK_WORD');
  const tools = projectList.find(node => node.kind === 'Flex' && node.children.includes('ForEach(this.panels'));
  assert.match(tools?.args ?? '', /wrap:\s*FlexWrap\.Wrap/);
  assert.match(tools.children, /wordBreak\(WordBreak\.BREAK_WORD\)/);
  assert.match(sources.PopMenu, /\.onSizeChange\([^}]*this\.fitContent\(next\.height\)/);
  assert.match(sources.NewSessionPage, /Scroll\(this\.tray\)[^]*\.scrollable\(ScrollDirection\.Horizontal\)/);
});

test('controls have button roles and readable names, grouped separately from decorative icons', () => {
  for (const { kind, attrs, children, where } of clickable) {
    if (kind === 'Button') continue;
    assert.match(attrs.get('accessibilityRole') ?? '', /AccessibilityRoleType\.BUTTON/, where);
    if (kind !== 'Text' && !attrs.has('accessibilityText')) {
      assert.equal(attrs.get('accessibilityGroup'), 'true', where);
      assert.match(children, /\bText\(/, where);
    }
  }
  for (const { kind, args, attrs, where } of nodes) {
    if (['GlassButton', 'GlassGroupIcon'].includes(kind)) assert.match(args, /\blabel\s*[:,]/, where);
    if (['Image', 'YuyuIcon', 'AccountAvatar', 'AgentBubble'].includes(kind)) {
      assert.match(attrs.get('accessibilityLevel') ?? '', /^'no(?:-hide-descendants)?'$/, where);
    }
  }
});

test('selection, expansion, unread and activity are announced with the row', () => {
  for (const name of ['ComputersPage', 'NeedPage', 'OverviewShell', 'OverviewView', 'RoutinesPage', 'SearchPage',
    'ShellTabs', 'YouPage', 'PopMenu']) {
    assert.match(sources[name], /\.accessibilitySelected\(/, name);
  }
  const chooser = nodes.find(node => node.name === 'BotChatHeader' && node.attrs.has('bindPopup'));
  assert.ok(chooser?.attrs.has('onClick') && chooser.attrs.has('accessibilityText'));
  assert.match(sources.NewSessionPage, /spokenState: this\.showRecent/);
  assert.match(sources.GlassParts, /\.accessibilityDescription\(this\.spokenState\)/);
  assert.match(sources.LibraryPage, /\.accessibilityDescription\([^;]*Expanded/);
  assert.match(sources.OverviewView, /\.accessibilityDescription\([^;]*homeDoubleTapExpand[^;]*homeDoubleTapCollapse/);
  const inbox = clickable.find(node => node.name === 'NeedPage' && node.attrs.get('onClick').includes('this.onOpen(row)'));
  assert.equal(inbox?.attrs.get('accessibilitySelected'), 'this.selected(row)');
  assert.equal(inbox.attrs.get('accessibilityText'), 'this.spoken(row)');
  const spoken = sources.NeedPage.match(/private spoken\(row: NeedReview\): string \{([^]*?)\n  \}/)?.[1] ?? '';
  for (const field of ['title', 'detail', 'status', 'unread']) assert.ok(spoken.includes('row.' + field), field);
  // Work moved out of the inbox. Its spoken row must include the displayed status and activity.
  const work = clickable.find(node => node.name === 'OverviewView' && node.attrs.get('onClick').includes('this.open(item)'));
  assert.match(work?.attrs.get('accessibilitySelected') ?? '', /this\.selected\.includes\(item\.id\)/);
  assert.equal(work.attrs.get('accessibilityText'), 'this.spoken(item)');
  const summary = sources.OverviewView.match(/private spoken\(item: OverviewWorkItem\): string \{([^]*?)\n  \}/)?.[1] ?? '';
  for (const part of ['item.title', 'this.subtitle(item)', 'overviewStatus(item, this.w())', 'item.activity']) {
    assert.ok(summary.includes(part), part);
  }
  assert.match(sources.OverviewView, /private subtitle\([^]*?item\.unread \? this\.w\(\)\.unread/);
  const statuses = blankComments(readFileSync(new URL('yuyu/parity/YuyuOverviewStore.ets', root), 'utf8'));
  assert.match(statuses, /function overviewStatus\([^]*?OverviewBucket\.running\) return w\.running;[^]*?OverviewBucket\.stopped\)[^]*?return w\.stopped;/);
  assert.match(sources.RoutinesPage, /\.accessibilityText\([^;]*this\.status\(row\)[^;]*\.unread/);
  assert.match(sources.NewSessionPage, /\.accessibilityText\([^;]*row\.unread/);
});

test('touch targets have at least 40 vp of room', () => {
  for (const { kind, args, where } of nodes) {
    if (kind === 'GlassButton') assert.doesNotMatch(args, /buttonSize:\s*[123]?\d\b/, where);
  }
  for (const { kind, attrs, where } of clickable) {
    for (const dimension of ['height', 'width']) {
      const size = attrs.get(dimension);
      if (size && Number.isFinite(Number(size))) assert.ok(Number(size) >= 40, where);
    }
    const constraints = attrs.get('constraintSize') ?? '';
    if (kind === 'MenuItem') assert.match(constraints, /minWidth:\s*BarSize\.button/, where);
    assert.doesNotMatch(constraints, /min(?:Width|Height):\s*[123]?\d\b/, where);
    assert.ok(attrs.has('height') || /minHeight:/.test(constraints), where);
  }
});

test('dark surfaces, text, dividers and hints follow the palette', () => {
  for (const [name, code] of Object.entries(sources)) {
    assert.doesNotMatch(code, /['"]#[a-f\d]{3,8}['"]|Color\.(?:White|Black)\b/i, name);
    assert.doesNotMatch(code, /\.(?:fontColor|placeholderColor)\([^)]*\.faint\b/, name);
  }
});

test('status labels have no leading coloured dots', () => {
  for (const { name, kind, attrs, where } of nodes) {
    // The tab bar has a notification mark on the corner of an icon, without a text label.
    if (name === 'ShellTabs') continue;
    assert.notEqual(kind, 'Circle', where);
    const width = Number(attrs.get('width'));
    if (width > 0 && width <= 16 && width === Number(attrs.get('height'))) {
      assert.ok(!attrs.has('backgroundColor') || !attrs.has('borderRadius'), where);
    }
  }
});

test('reduced motion skips drawer springs and keeps the menu fade', () => {
  assert.match(sources.Drawer, /if \(this\.reduced\(\)\)[^}]*return;[^}]*\}\s*this\.getUIContext\(\)\.animateTo/);
  assert.match(sources.Drawer, /\.scale\([^?]*!this\.reduced\(\)/);
  assert.match(sources.PopMenu, /popFrame\(start, opening, ms, reduced\)/);
  assert.doesNotMatch(sources.PopMenu, /if \(reduced\)\s*\{\s*finish\(\)/);
  for (const name of ['Drawer', 'PopMenu']) assert.match(sources[name], /EdgeEffect\.None : EdgeEffect\.Spring/);
  assert.doesNotMatch(sources.GlassParts, /\.scale\(|\.animation\(/);
  assert.match(sources.YouPage, /reduceMotion \? 0 : Motion\.bar/);
});

test('search and rename stay at the top with a keyboard action to finish', () => {
  for (const [page, kind, action] of [['SearchPage', 'Search', 'Search'], ['SessionHeader', 'TextInput', 'Done']]) {
    const field = nodes.find(node => node.name === page && node.kind === kind);
    assert.ok(field, page);
    for (const key of ['placeholderColor', 'defaultFocus', 'onSubmit', 'accessibilityText']) {
      assert.ok(field.attrs.has(key), page + ' ' + key);
    }
    assert.equal(field.attrs.get('enterKeyType'), 'EnterKeyType.' + action, page);
    assert.match(field.attrs.get('constraintSize') ?? '', /minHeight:/, page);
    assert.doesNotMatch(sources[page], /SafeAreaType\.KEYBOARD/, page);
  }
  assert.match(sources.SearchPage, /Scroll\(\)[^]*\.layoutWeight\(1\)/);
  assert.match(sources.Drawer, /Scroll\(\)\s*\{\s*Column\(\)\s*\{\s*this\.content\(\)/);
});

// The ArkUI compiler leaves two-way menu bindings as unresolved identifiers.
const parityDir = 'yuyu/parity/';
const pageFiles = [
  ...readdirSync(new URL(parityDir, root), { recursive: true })
    .filter(file => file.endsWith('.ets')).map(file => parityDir + file),
  'pages/HomeSessionsTab.ets', 'pages/ProjectPage.ets', 'pages/NewSessionPage.ets',
  'components/ChangesPage.ets', 'components/RequestSheet.ets', 'components/SessionPanelSheets.ets',
  'state/AppStore.ets', 'pages/Index.ets', 'pages/SessionDetailPage.ets', 'form/SessionWidget.ets',
];
const pageCode = pageFiles.map(file => [file, blankComments(readFileSync(new URL(file, root), 'utf8'))]);

test('menus and popups use only supported visibility bindings', () => {
  const errors = [];
  for (const [file, code] of pageCode) {
    for (const match of code.matchAll(/\.bind(?:Menu|Popup|ContextMenu)\s*\(/g)) {
      const start = match.index + match[0].length;
      const args = code.slice(start, closing(code, start - 1));
      if (args.includes('$$')) errors.push(file + ' ' + args.split(',')[0]);
    }
  }
  assert.deepEqual(errors, []);
});

test('dismissing a programmatic menu resets the trigger so it can open again', () => {
  for (const [field, target] of [
    ['displayOpen'], ['cardMenu', 'cardNode'], ['menuOpen', 'menuRow'], ['reorderOpen', 'reorder'],
  ]) {
    const name = '.bindMenu(this.' + field + ',';
    const code = pageCode.find(([, source]) => source.includes(name))?.[1];
    assert.ok(code, field);
    const open = code.indexOf(name) + '.bindMenu'.length;
    const args = code.slice(open, closing(code, open));
    const close = args.slice(args.indexOf('onDisappear:'));
    assert.ok(close.includes('this.' + field + ' = false'), field);
    if (target) assert.ok(close.includes('this.' + target + ' = null'), target);
  }
});

// ArkUI drops accessors on component structs, even though the page fixture supports them.
test('component structs use methods instead of accessors', () => {
  const errors = [];
  for (const [file, code] of pageCode) {
    for (const match of code.matchAll(/\bstruct\s+\w+\s*\{/g)) {
      const open = match.index + match[0].length - 1;
      const body = code.slice(open, closing(code, open));
      for (const field of body.matchAll(/\b(?:get|set)\s+\w+\s*\(/g)) errors.push(file + ' ' + field[0]);
    }
  }
  assert.deepEqual(errors, []);
});
