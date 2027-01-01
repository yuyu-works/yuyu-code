import { SettingsScroll } from '../../../entry/src/main/ets/state/SettingsScroll.ts';
// ArkUI attributes that compile and do nothing, or not what they seem to, found on screen (#408).

import test from 'node:test';
import { devicePreviewText } from '../../../entry/src/main/ets/yuyu/YuyuDeviceText.ts';
import { terminalPageText } from '../../../entry/src/main/ets/yuyu/YuyuProjectToolsText.ts';
import { hostFilesCopy } from '../../../entry/src/main/ets/yuyu/YuyuHostFilesText.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { blankComments, closing, split } from './host-contract.mjs';
import { all, controls, load, open, sheetsIn, textOn } from './ets-page.mjs';
import * as kit from '../main/ets/index.ts';
import { yuyuUiCopy } from '../../../entry/src/main/ets/yuyu/YuyuUiCopy.ts';

const ets = new URL('../../../entry/src/main/ets/', import.meta.url);
const files = readdirSync(ets, { recursive: true }).filter((name) => name.endsWith('.ets'))
  .map((name) => name.replaceAll('\\', '/')).sort();

/** Each component of a kind with its attributes, in the order they are set. */
function* components(source, kind) {
  const code = blankComments(source);
  for (const found of code.matchAll(new RegExp(`(?<![.\\w])${kind}\\(`, 'g'))) {
    let at = closing(code, found.index + found[0].length - 1) + 1;
    const args = code.slice(found.index + found[0].length, at - 1);
    const content = at + /^\s*/.exec(code.slice(at))[0].length;
    if (code[content] === '{') at = closing(code, content) + 1;
    const set = [];
    for (let next; (next = /^\s*\.(\w+)\(/.exec(code.slice(at)));) {
      const open = at + next[0].length - 1;
      at = closing(code, open) + 1;
      set.push([next[1], code.slice(open + 1, at - 1)]);
    }
    yield { line: code.slice(0, found.index).split('\n').length, args, inside: code.slice(content, at), set };
  }
}

test('fields with a placeholder set its color for the app theme', () => {
  // These settings forms are being updated separately. Keep checking new fields in other pages.
  const pending = new Set(['pages/HostGeneralSettingsPage.ets', 'pages/HostReportPage.ets']);
  const missing = [];
  for (const name of files) {
    if (pending.has(name)) continue;
    const source = readFileSync(new URL(name, ets), 'utf8');
    for (const { line, args, set } of components(source, '(?:TextInput|TextArea|Search)\\s*')) {
      if (/\bplaceholder\s*:/.test(args) && !set.some(([key]) => key === 'placeholderColor')) {
        missing.push(`${name}:${line}`);
      }
    }
  }
  assert.equal(missing.length, 0, 'Missing placeholderColor\n' + missing.join('\n'));
});

/** The lines of the Buttons whose corners are square: a Button's `border` resets the radius set before it. */
const squared = (source) => [...components(source, 'Button')].filter(({ set }) => {
  const names = set.map(([name]) => name);
  return names.includes('borderRadius') && names.indexOf('borderRadius') < names.lastIndexOf('border');
}).map(({ line }) => line);

test('no Button sets its corner radius before its border, which would draw it square', () => {
  assert.deepEqual(squared(`
    Button('a').borderRadius(9).border({ width: 1 });
    Button() { Row().borderRadius(9).border({ width: 1 }); }.border({ width: 1 }).borderRadius(9);
    Button({ type: ButtonType.Normal }) { Text('b') }
      .borderRadius(9) // round
      .onClick(() => { this.press(); })
      .border({ width: 1 });
  `), [2, 4]);

  const found = files.flatMap((name) => squared(readFileSync(new URL(name, ets), 'utf8')).map((line) => `${name}:${line}`));
  assert.deepEqual(found, [], 'set borderRadius after border');
});

test('the title of a Bot\'s chat gives way to what stands beside it', () => {
  const page = readFileSync(new URL('pages/BotChatPage.ets', ets), 'utf8');
  // The innermost row of the title. Without a width it grows with the title, under the button on the right.
  const row = [...components(page, 'Row')].filter(({ inside }) => inside.includes('this.currentChatDisplayTitle()')).at(-1);
  assert.deepEqual(row.set.find(([name]) => name === 'width'), ['width', "'100%'"]);
});

test('a short Inbox starts at the top', () => {
  const page = readFileSync(new URL('yuyu/parity/YuyuNeedPage.ets', ets), 'utf8');
  const lists = [...components(page, 'Scroll')].filter(({ inside }) => inside.includes('this.title()'));
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].set.find(([name]) => name === 'align'), ['align', 'Alignment.Top']);
});

test('the Overview and Inbox segments share the width and can grow for large text', () => {
  const page = readFileSync(new URL('yuyu/parity/YuyuOverviewShell.ets', ets), 'utf8');
  assert.match(page, /this\.Segment\(false\)/);
  assert.match(page, /this\.Segment\(true\)/);
  assert.match(page, /private inboxLabel\(\): string \{\s*const title = this\.strings\.ovModeInbox;/);
  assert.match(page, /return title \+ [^;]*words\.waiting : words\.unread/);
  const labels = [...components(page, 'Text')].filter(({ args }) => args === 'inbox ? this.inboxLabel() : this.strings.navOverview');
  assert.equal(labels.length, 1);
  const settings = new Map(labels[0].set);
  assert.equal(settings.get('layoutWeight'), '1');
  assert.match(settings.get('constraintSize'), /minHeight:\s*BarSize\.button/);
  assert.equal(settings.has('height'), false);
  assert.equal(settings.has('maxLines'), false);
  assert.equal(settings.get('accessibilitySelected'), 'this.inbox === inbox');
});

test('the inbox source action can wrap beside the pager at large text sizes', () => {
  const page = readFileSync(new URL('yuyu/parity/YuyuInboxDetailPage.ets', ets), 'utf8');
  const label = [...components(page, 'Text')].find(({ args }) => args.includes('this.openSourceLabel('));
  const settings = new Map(label.set);
  assert.equal(settings.has('maxLines'), false);
  assert.equal(settings.has('textOverflow'), false);
  const header = [...components(page, 'Flex')].find(({ inside }) => inside.includes('this.SourceActions()'));
  assert.match(header.args, /wrap:\s*FlexWrap.Wrap/);
});

test('sheets beside an active composer stop voice capture before opening', () => {
  const hosts = new Set([
    'components/WorktreeSetupCard.ets', 'components/HomeBotsStrip.ets',
    'pages/SurfacesPage.ets', 'pages/DeviceViewerPage.ets', 'pages/BrowserLivePage.ets',
  ]);
  const sheets = sheetsIn().filter(({ file }) => hosts.has(file));
  const missing = sheets.filter(({ options }) => !/onWillAppear:\s*\(\): void => backSteps\.notifyCover\(\)/.test(options));
  assert.deepEqual(missing.map(({ file, content }) => file + ':' + content), []);
});

test('HostViewPage icon picker sheet uses two-way binding and clears iconPickerProject only after closing', () => {
  const sheet = sheetsIn().find(({ file, content }) => file === 'pages/HostViewPage.ets' && content === 'IconPickerModal');
  assert.ok(sheet, 'IconPickerModal bindSheet must exist');
  assert.match(sheet.options, /\.bindSheet\(\$\$this\.showIconPicker,\s*this\.IconPickerModal\b/);
  assert.match(sheet.options, /onDisappear:/);

  let pickerProps = null;
  const parts = {
    ...kit,
    SettingsScroll, devicePreviewText, hostFilesCopy, terminalPageText, yuyuUiCopy,
    $r: (k) => k,
    MONO_FONT_FAMILY: 'mono',
    BOTTOM_INSET_KEY: 'bottom',
    showAppToast: () => {},
    scaledFont: (size) => size,
    emptyRelaySnapshot: () => ({ rows: [], updatedAt: 0 }),
    RELAY_REGION_STATE_KEY: 'relay',
    relayRegions: () => [],
    hostRenamedText: () => '',
    rpcFailureWords: () => '',
    desktopStrings: () => ({ title: 'Desktop' }),
    platformDisplayName: () => 'macOS',
    ProjectIconPickerSheet: (props) => { pickerProps = props; },
    ...load('theme/HostAdminStrings.ets'),
    ...load('theme/ProvidersThemesStrings.ets'),
    ...load('theme/RelayComboStrings.ets'),
    projectStrings: () => ({ customizeIcon: 'Customize icon' }),
  };
  const { HostViewPage } = load('pages/HostViewPage.ets', parts);

  const project = { path: '/repo/alpha', name: 'Alpha', isRepository: true };
  const store = {
    hostAdminRevision: 0,
    providersRevision: 0,
    textSizeIndex: 2,
    sessions: [],
    hostById: () => ({ id: 'mac', name: 'Studio Mac', platform: 'darwin', version: '0.2.0', ownRelayUrls: [] }),
    hostOnline: () => true,
    isHostConnected: () => true,
    hostSignal: () => 'connected',
    hostProjectsByHost: { mac: [project] },
    hostRichAgentsByHost: {},
    hostLoadByHost: {},
    hostDiagnosticsByHost: {},
    hostUpdateTrackersByHost: {},
    hostProvidersByHost: {},
    loadHostAdminCore: async () => {},
    probeHostFiles: async () => true,
    isHostLoadSupported: () => false,
    startWatchingHostLoad: () => {},
    stopWatchingHostLoad: () => {},
    hostActiveRoute: () => undefined,
    hostRelayPreference: () => 'auto',
    isDirectOnlyUnreachableHost: () => false,
    isPhoneDevice: () => true,
    hostDirectAddress: () => undefined,
    hostOwnRelayUrl: () => undefined,
    hostOfficialRelayRegion: () => undefined,
    isHostRemoteDesktopSupported: () => false,
    hostHasRecording: () => false,
    hostDebugPorts: () => [],
    savedHostRelay: () => undefined,
  };

  const page = open(HostViewPage, {
    store,
    hostId: 'mac',
    palette: {},
    isDark: false,
    strings: { language: 'en' },
  });

  assert.ok(textOn(page).includes('Terminal'));
  const findIconSheet = () =>
    all(page, 'Column').find((set) => set.bindSheet && set.bindSheet[1] === page.IconPickerModal)?.bindSheet;
  const openForAlpha = () => {
    pickerProps = null;
    controls(page).find((c) => c.label.includes('Alpha')).press();
    textOn(page);
    assert.equal(page.showIconPicker, true);
    assert.equal(page.iconPickerProject?.path, '/repo/alpha');
    assert.equal(pickerProps?.projectPath, '/repo/alpha');
  };

  // Path 1: saved (keeps content during closing animation until onDisappear)
  openForAlpha();
  pickerProps.onSaved();
  pickerProps.onDismiss();
  assert.equal(page.showIconPicker, false);
  assert.equal(page.iconPickerProject?.path, '/repo/alpha');
  findIconSheet()[2].onDisappear();
  assert.equal(page.iconPickerProject, null);

  // Path 2: cancelled
  openForAlpha();
  pickerProps.onDismiss();
  assert.equal(page.showIconPicker, false);
  assert.equal(page.iconPickerProject?.path, '/repo/alpha');
  findIconSheet()[2].onDisappear();
  assert.equal(page.iconPickerProject, null);

  // Path 3: swiped down / system close button
  openForAlpha();
  page.showIconPicker = false;
  findIconSheet()[2].onDisappear();
  assert.equal(page.showIconPicker, false);
  assert.equal(page.iconPickerProject, null);

  assert.ok(textOn(page).includes('Files'));
  page.strings = { language: 'zh-CN' };
  assert.ok(textOn(page).includes('文件'));
});

// Ignore method bodies and callback parameters. In a function type the arrow is not an initializer.
function uninitializedFields(source) {
  const code = blankComments(source);
  const found = [];
  for (const match of code.matchAll(/^[ \t]*(?:export\s+)?struct\s+(\w+)\s*\{/gm)) {
    const start = match.index + match[0].length;
    const body = code.slice(start, closing(code, start - 1));
    const fields = body.replace(/(@\w+(?:\([^)]*\))?)\s*\n\s*/g, '$1 ');
    for (const field of split(fields, ';\n')) {
      const name = /^(?:(?:private|public|protected|readonly|static)\s+)*([\w$]+)\s*:/.exec(field);
      if (name && !/=(?!>)/.test(field)) found.push(match[1] + '.' + name[1]);
    }
  }
  return found;
}

test('plain ArkUI struct fields have initializers or explicit optional or definite assignment markers', () => {
  assert.deepEqual(uninitializedFields(`
    struct Example {
      @Require
      rpc: Caller;
      private count: number;
      onClose: () => void;
      title?: string;
      value!: number;
      private save: (
        done: boolean
      ) => void = () => {};
      private text(): string { return 'value'; }
      build() { Widget({ title: 'example' }) }
    }
  `), ['Example.count', 'Example.onClose']);

  const found = [];
  for (const root of [ets, new URL('../main/ets/', import.meta.url)]) {
    for (const name of readdirSync(root, { recursive: true })) {
      if (!name.endsWith('.ets')) continue;
      for (const field of uninitializedFields(readFileSync(new URL(name, root), 'utf8'))) {
        found.push(name + ' ' + field);
      }
    }
  }
  assert.deepEqual(found, []);
});
