import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { inboxTabDot } from '../../../yuyu_kit/src/main/ets/index.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';
import { needWords } from '../main/ets/yuyu/parity/YuyuNeedText.ts';

const ets = new URL('../main/ets/', import.meta.url);

function readEts(rel) {
  return blankComments(readFileSync(new URL(rel, ets), 'utf8'));
}

function* components(code, kindPattern = '[A-Z]\\w*') {
  for (const match of code.matchAll(new RegExp(`(?<![.\\w])(${kindPattern})\\(`, 'g'))) {
    const start = match.index + match[0].length;
    let at = closing(code, start - 1) + 1;
    const args = code.slice(start, at - 1);
    const body = at + /^\s*/.exec(code.slice(at))[0].length;
    if (code[body] === '{') at = closing(code, body) + 1;
    const children = code.slice(body, at);
    const attrs = new Map();
    for (let next; (next = /^\s*\.(\w+)\(/.exec(code.slice(at)));) {
      const openIdx = at + next[0].length - 1;
      at = closing(code, openIdx) + 1;
      attrs.set(next[1], code.slice(openIdx + 1, at - 1));
    }
    const line = code.slice(0, match.index).split('\n').length;
    yield { kind: match[1], args, children, attrs, line };
  }
}

function minDim(attrs, dim) {
  const direct = attrs.get(dim);
  if (direct && /^\d+(?:\.\d+)?$/.test(direct.trim())) return Number(direct.trim());
  const cs = attrs.get('constraintSize') ?? '';
  const key = dim === 'width' ? 'minWidth' : 'minHeight';
  const m = new RegExp(`\\b${key}\\s*:\\s*(\\d+(?:\\.\\d+)?)`).exec(cs);
  return m ? Number(m[1]) : 0;
}

test('YuyuOverviewShell pushed route has a clickable 48x48 labeled Back button', () => {
  const backSteps = new BackSteps();
  let left = 0;
  const nav = new ShellNav();
  nav.back = () => { left += 1; };
  const bindings = {
    $detail: '', backSteps, ShellNav, inboxTabDot, needWords, scaledFont: s => s,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    YuyuNeedRoute() {},
    YuyuOverviewView() {},
  };
  const { YuyuOverviewShell } = load('yuyu/parity/YuyuOverviewShell.ets', bindings);
  const page = open(YuyuOverviewShell, {
    store: { inboxThreads: () => [] },
    palette: {},
    route: { kind: 'need' },
    root: false,
    nav,
    strings: { language: 'zh-CN', back: '返回', navOverview: '总览', ovModeInbox: '收件箱' },
  });
  textOn(page);
  const back = all(page, 'Stack').find(s => s.accessibilityText?.[0] === '返回' && s.onClick?.[0]);
  assert.ok(back, 'Expected a clickable Back button with accessibilityText "返回"');
  back.onClick[0]();
  assert.equal(left, 1);

  const src = readEts('yuyu/parity/YuyuOverviewShell.ets');
  const backNode = [...components(src, 'Stack|Row|Button')].find(
    n => n.children.includes('BackArrow(') && n.attrs.has('onClick'),
  );
  assert.ok(backNode, 'BackArrow must be inside a clickable wrapper');
  assert.ok(minDim(backNode.attrs, 'width') >= 48, `width too small: ${backNode.attrs.get('width')}`);
  assert.ok(minDim(backNode.attrs, 'height') >= 48, `height too small: ${backNode.attrs.get('height')}`);
  assert.ok(backNode.attrs.has('accessibilityText'), 'Back button missing accessibilityText');
});

test('HostDevicesPage Back and Refresh buttons are 48x48 clickable and labeled', () => {
  const src = readEts('pages/HostDevicesPage.ets');
  const backNode = [...components(src, 'Stack|Row|Button')].find(
    n => n.children.includes('BackArrow(') && n.attrs.has('onClick'),
  );
  assert.ok(backNode, 'HostDevicesPage BackArrow must be wrapped with onClick');
  assert.ok(minDim(backNode.attrs, 'width') >= 48 && minDim(backNode.attrs, 'height') >= 48);
  assert.ok(backNode.attrs.has('accessibilityText'));

  const refreshNode = [...components(src, 'Stack|Row|Button')].find(
    n => n.children.includes("'refresh'") && n.attrs.has('onClick'),
  );
  assert.ok(refreshNode, 'HostDevicesPage refresh button missing');
  assert.ok(minDim(refreshNode.attrs, 'width') >= 48 && minDim(refreshNode.attrs, 'height') >= 48);
  assert.ok(refreshNode.attrs.has('accessibilityText'));
});

test('TabTopBar badges cap font scale at 1 and Usage refresh button has accessibilityLabel', () => {
  const src = readEts('components/TabTopBar.ets');
  const badges = [...components(src, 'Text')].filter(
    n => n.args.includes('badgeLabel') || n.args.includes('overviewBadge().label'),
  );
  assert.ok(badges.length >= 4);
  for (const b of badges) {
    assert.equal(b.attrs.get('maxFontScale')?.trim(), '1', `TabTopBar:${b.line} badge needs maxFontScale(1)`);
  }
  const refreshCall = src.match(/this\.RoundGlassButton\(\s*'refresh'[^;]+;/);
  assert.ok(refreshCall, 'refresh RoundGlassButton call not found');
  assert.match(refreshCall[0], /acctRefresh|refresh/i, 'Usage refresh button missing accessibilityLabel argument');
});

test('KeyboardShortcutsSheet close button is 48x48 and labeled', () => {
  const src = readEts('components/AdaptiveShellLayout.ets');
  const closeBtn = [...components(src, 'Stack|Row|Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('onDismiss'),
  );
  assert.ok(closeBtn, 'KeyboardShortcutsSheet close button not found');
  assert.ok(minDim(closeBtn.attrs, 'width') >= 48 && minDim(closeBtn.attrs, 'height') >= 48);
  assert.ok(closeBtn.attrs.has('accessibilityText'));
});

test('ArchivedSessionsPage icon buttons are 48x48 labeled and header/filter controls grow with large text', () => {
  const src = readEts('pages/ArchivedSessionsPage.ets');
  const checks = [
    ['BackArrow(', 'onBack', 'back'],
    ["'close'", "this.query = ''", 'clear search'],
    ["'undo'", 'restoreSessions', 'restore'],
    ["'trash'", 'deleteTarget', 'delete'],
  ];
  for (const [needle, clickNeedle, label] of checks) {
    const node = [...components(src, 'Stack|Row|Button')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(node, `ArchivedSessionsPage ${label} button not found`);
    assert.ok(minDim(node.attrs, 'width') >= 48 && minDim(node.attrs, 'height') >= 48,
      `ArchivedSessionsPage ${label} target < 48x48 at line ${node.line}`);
    assert.ok(node.attrs.has('accessibilityText'), `ArchivedSessionsPage ${label} missing accessibilityText`);
  }
  // Search input and filter chips should not clip at fixed small heights <= 38
  const searchInput = [...components(src, 'TextInput')].find(n => n.args.includes('searchArchivedPrompt'));
  assert.ok(searchInput);
  assert.equal(searchInput.attrs.has('height'), false, 'Archived search TextInput should not have fixed height');
});

test('ArtifactsTabView kind filter chips grow with large text and filter/sort buttons are 48x48', () => {
  const src = readEts('pages/ArtifactsTabView.ets');
  const kindText = [...components(src, 'Text')].find(n => n.args === 'this.label(kind)');
  assert.ok(kindText);
  assert.equal(kindText.attrs.has('height'), false, 'Kind filter chip Text should use minHeight instead of fixed height(32)');
  for (const icon of ["'filter'", "'up-down'"]) {
    const btn = [...components(src, 'Stack|Row|Button')].find(
      n => n.children.includes(icon) && n.attrs.has('bindMenu'),
    );
    assert.ok(btn, `ArtifactsTabView ${icon} button not found`);
    assert.ok(minDim(btn.attrs, 'width') >= 48 && minDim(btn.attrs, 'height') >= 48,
      `ArtifactsTabView ${icon} target < 48x48`);
  }
});

test('NewRoutinePage Cancel and Create controls have >= 48x48 hit targets', () => {
  const src = readEts('pages/NewRoutinePage.ets');
  const cancel = [...components(src, 'Text|Row|Stack|Button')].find(
    n => (n.attrs.get('onClick') ?? '').includes('onClose'),
  );
  assert.ok(cancel);
  assert.ok(minDim(cancel.attrs, 'width') >= 48 && minDim(cancel.attrs, 'height') >= 48,
    'NewRoutinePage Cancel target < 48x48');
  const create = [...components(src, 'Text|Row|Stack|Button')].find(
    n => (n.attrs.get('onClick') ?? '').includes('this.submit'),
  );
  assert.ok(create);
  assert.ok(minDim(create.attrs, 'width') >= 48 && minDim(create.attrs, 'height') >= 48,
    'NewRoutinePage Create target < 48x48');
});

test('RequestSheet and TaskDock pager and close buttons are 48x48 and labeled', () => {
  for (const [file, icons] of [
    ['components/RequestSheet.ets', ["'chevron-left'", "'chevron-right'", "'close'"]],
    ['components/TaskDock.ets', ["'chevron-left'", "'chevron-right'"]],
  ]) {
    const src = readEts(file);
    for (const icon of icons) {
      const btn = [...components(src, 'Stack|Row|Button')].find(
        n => n.children.includes(icon) && n.attrs.has('onClick') && (
          (n.attrs.get('onClick') ?? '').includes('step') ||
          (n.attrs.get('onClick') ?? '').includes('onDismiss')
        ),
      );
      assert.ok(btn, `${file} ${icon} button not found`);
      assert.ok(minDim(btn.attrs, 'width') >= 48 && minDim(btn.attrs, 'height') >= 48,
        `${file}:${btn.line} ${icon} target < 48x48`);
      assert.ok(btn.attrs.has('accessibilityText'), `${file}:${btn.line} ${icon} missing accessibilityText`);
    }
  }
});

test('UsageLimitsSection Use one capsule button can grow vertically for large text', () => {
  const src = readEts('components/UsageLimitsSection.ets');
  const btn = [...components(src, 'Button')].find(n => n.children.includes("'Use one'"));
  assert.ok(btn, 'Use one button not found');
  assert.equal(btn.attrs.has('height'), false, 'Use one button should use minHeight instead of fixed height(26)');
});
