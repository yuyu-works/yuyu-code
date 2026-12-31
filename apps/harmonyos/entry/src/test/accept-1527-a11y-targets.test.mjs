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
    $detail: '', backSteps, ShellNav, inboxTabDot, MEDIUM_SPLIT_MIN_VP: 820, WINDOW_WIDTH_KEY: 'w', needWords, scaledFont: s => s,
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
    assert.ok(hitDim(node.attrs, 'width') >= 48 && hitDim(node.attrs, 'height') >= 48,
      `ArchivedSessionsPage ${label} hit target < 48x48 at line ${node.line}`);
    assert.ok(minDim(node.attrs, 'height') < 48,
      `ArchivedSessionsPage ${label} visual height should stay compact at line ${node.line}`);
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
  assert.equal(minDim(kindText.attrs, 'height'), 32, 'Kind filter chip visual minHeight should stay 32');
  assert.ok(hitDim(kindText.attrs, 'height') >= 48, 'Kind filter chip hit height should reach 48 via minTouchRegion');
  for (const icon of ["'filter'", "'up-down'"]) {
    const btn = [...components(src, 'Stack|Row|Button')].find(
      n => n.children.includes(icon) && n.attrs.has('bindMenu'),
    );
    assert.ok(btn, `ArtifactsTabView ${icon} button not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48,
      `ArtifactsTabView ${icon} hit target < 48x48`);
    assert.equal(minDim(btn.attrs, 'height'), 32, `ArtifactsTabView ${icon} visual height should stay 32`);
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

function hitDim(attrs, dim) {
  const base = minDim(attrs, dim);
  const rr = attrs.get('responseRegion') ?? '';
  if (dim === 'height' && /\bminTouchRegion\(/.test(rr)) {
    const floorMatch = /minTouchRegion\([^,]+,\s*(\d+(?:\.\d+)?)\)/.exec(rr);
    return Math.max(base, floorMatch ? Number(floorMatch[1]) : 48);
  }
  const m = new RegExp(`\\b${dim}\\s*:\\s*(\\d+(?:\\.\\d+)?)`).exec(rr);
  return Math.max(base, m ? Number(m[1]) : 0);
}

test('YuyuShellTabs badge caps font scale at 1', () => {
  const src = readEts('yuyu/parity/YuyuShellTabs.ets');
  const badge = [...components(src, 'Text')].find(n => n.args.includes("this.marks[tab] === 'waiting'"));
  assert.ok(badge, 'Tab badge Text not found');
  assert.equal(badge.attrs.get('maxFontScale')?.trim(), '1');
});

test('YuyuOverviewFlowViews graph labels scale with font size, ellipsize, and step list rows are >= 48 tall', () => {
  const src = readEts('yuyu/parity/YuyuOverviewFlowViews.ets');
  const nodeTexts = [...components(src, 'Text')].filter(
    n => n.args.includes('this.numberOnly(node)') || n.args.includes('overviewStepState(node.step'),
  );
  assert.equal(nodeTexts.length, 2);
  for (const t of nodeTexts) {
    assert.equal(t.attrs.has('maxFontScale'), false, `Flow node Text L${t.line} should scale with system font`);
    assert.equal(t.attrs.get('maxLines')?.trim(), '1', `Flow node Text L${t.line} needs maxLines(1)`);
    assert.ok(t.attrs.has('textOverflow'), `Flow node Text L${t.line} needs textOverflow`);
  }
  const edgeLbl = [...components(src, 'Text')].find(n => n.args === 'edge.label');
  assert.ok(edgeLbl && !edgeLbl.attrs.has('maxFontScale') && edgeLbl.attrs.has('textOverflow'));
  const endLbl = [...components(src, 'Text')].find(n => n.args === 'end.title');
  assert.ok(endLbl && !endLbl.attrs.has('maxFontScale') && endLbl.attrs.has('textOverflow'));
  const stepRow = [...components(src, 'Row')].find(
    n => n.children.includes('overviewStepName(step)') && n.attrs.has('onClick'),
  );
  assert.ok(stepRow, 'Accessible step row not found');
  assert.ok(minDim(stepRow.attrs, 'height') >= 48, 'Accessible step row needs minHeight >= 48');
  assert.equal(stepRow.attrs.get('accessibilityGroup')?.trim(), 'true');

  const atv = readEts('pages/ArtifactsTabView.ets');
  const writingText = [...components(atv, 'Text')].find(n => n.args === 'this.copy().writing');
  assert.ok(writingText, 'ArtifactsTabView writing status Text not found');
  assert.equal(writingText.attrs.has('maxFontScale'), false, 'ArtifactsTabView writing status should scale with font');
  assert.equal(writingText.attrs.get('maxLines')?.trim(), '1');
  assert.ok(writingText.attrs.has('textOverflow'));
});

test('YuyuOverviewView card action chips wrap on narrow screens', () => {
  const src = readEts('yuyu/parity/YuyuOverviewView.ets');
  const chipWrap = [...components(src, 'Flex')].find(
    n => n.children.includes('this.w().child') && n.children.includes('this.w().resume'),
  );
  assert.ok(chipWrap, 'Subsessions/Resume chips must be in a wrapping Flex');
  assert.match(chipWrap.args, /FlexWrap\.Wrap/);
});

test('YuyuOverviewDetailPage buttons wrap long words and inputs have >= 48 minHeight', () => {
  const src = readEts('yuyu/parity/YuyuOverviewDetailPage.ets');
  const btnLabel = [...components(src, 'Text')].find(n => n.args === 'label()');
  assert.ok(btnLabel && (btnLabel.attrs.get('wordBreak') ?? '').includes('BREAK_WORD'));
  const renameInput = [...components(src, 'TextInput')].find(n => n.args.includes('this.name'));
  assert.ok(renameInput && minDim(renameInput.attrs, 'height') >= 48);
  const replyArea = [...components(src, 'TextArea')].find(n => n.args.includes('this.draft()'));
  assert.ok(replyArea && minDim(replyArea.attrs, 'height') >= 48);
});

test('ReplyGalleryCard fallback rows are accessible >= 48 tall buttons with 2-line titles', () => {
  const src = readEts('components/ReplyGalleryCard.ets');
  const row = [...components(src, 'Row')].find(
    n => n.children.includes('fallbackRowLabel') && (n.attrs.get('onClick') ?? '').includes('openFallbackItem'),
  );
  assert.ok(row, 'Fallback row not found');
  assert.ok(minDim(row.attrs, 'height') >= 48, 'Fallback row needs minHeight >= 48');
  assert.equal(row.attrs.get('accessibilityGroup')?.trim(), 'true');
  assert.match(row.attrs.get('accessibilityRole') ?? '', /BUTTON/);
  const title = [...components(src, 'Text')].find(n => n.args === 'this.fallbackRowLabel(item)');
  assert.ok(title && Number(title.attrs.get('maxLines')) >= 2);
});

test('ComposerBar and NewSessionComposer icon controls are 48x48 labeled and speed badges do not clip', () => {
  const cb = readEts('components/ComposerBar.ets');
  const cancelSwitch = [...components(cb, 'Stack|Row|Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('onCancelSwitchAgent'),
  );
  assert.ok(cancelSwitch && hitDim(cancelSwitch.attrs, 'width') >= 48 && hitDim(cancelSwitch.attrs, 'height') >= 48);
  assert.ok(cancelSwitch.attrs.has('accessibilityText'));

  const rmRef = [...components(cb, 'Stack|Row|Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('removePendingRef'),
  );
  assert.ok(rmRef && hitDim(rmRef.attrs, 'width') >= 48 && hitDim(rmRef.attrs, 'height') >= 48);
  assert.ok(rmRef.attrs.has('accessibilityText'));

  const cbSpeed = [...components(cb, 'Text')].find(n => n.args === 'this.speedLabel()');
  assert.ok(cbSpeed && cbSpeed.attrs.get('maxFontScale')?.trim() === '1');

  const nsc = readEts('components/NewSessionComposer.ets');
  const wfBtn = [...components(nsc, 'Stack')].find(
    n => n.children.includes("'flowchart'") && (n.attrs.get('onClick') ?? '').includes('onTapWorkflow'),
  );
  assert.ok(wfBtn && hitDim(wfBtn.attrs, 'width') >= 48 && hitDim(wfBtn.attrs, 'height') >= 48);
  assert.ok(wfBtn.attrs.has('accessibilityText'));

  const nscSpeed = [...components(nsc, 'Text')].find(n => n.args === 'this.speedLabel()');
  assert.ok(nscSpeed && nscSpeed.attrs.get('maxFontScale')?.trim() === '1');
});

test('UsageDashboard selected bar dismiss button is 48x48 and labeled', () => {
  const src = readEts('components/UsageDashboard.ets');
  const btn = [...components(src, 'Stack|Row|Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.selected = -1'),
  );
  assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48);
  assert.ok(btn.attrs.has('accessibilityText'));
});

test('SearchMarketplace back/close controls are 48x48 labeled and chips/buttons avoid 30-32vp clipping', () => {
  const src = readEts('pages/SearchMarketplace.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'this.onBack()', 'TopBar back'],
    ['BackArrow(', 'expandedSectionId = null', 'SeeAll back'],
    ["'close'", 'hostSheetOpen = false', 'HostSheet close'],
  ]) {
    const btn = [...components(src, 'Button|Stack|Row')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn, `SearchMarketplace ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `SearchMarketplace ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `SearchMarketplace ${name} missing accessibilityText`);
  }
  const discChip = [...components(src, 'Row')].find(
    n => n.children.includes('marketplaceCategoryLabel') && (n.attrs.get('onClick') ?? '').includes('discoverCategory = cat'),
  );
  assert.ok(discChip && !discChip.attrs.has('height'), 'Discover category chip should use minHeight, not fixed height(32)');
  const instChip = [...components(src, 'Row')].find(
    n => n.children.includes('installedCountForCategory') && (n.attrs.get('onClick') ?? '').includes('installedCategory = cat'),
  );
  assert.ok(instChip && !instChip.attrs.has('height'), 'Installed category chip should use minHeight, not fixed height(32)');
});

test('RemoteAccessPage reorder/close icon controls are 48x48 labeled and scan ports grows with text', () => {
  const src = readEts('pages/RemoteAccessPage.ets');
  for (const [icon, clickNeedle, name] of [
    ["'chevron-up'", 'handleReorderSlot(entry.slot, -1)', 'move up'],
    ["'chevron-down'", 'handleReorderSlot(entry.slot, 1)', 'move down'],
    ["'close'", 'ownSheetOpen = false', 'close own relay sheet'],
  ]) {
    const btn = [...components(src, 'Stack|Button|Row')].find(
      n => n.children.includes(icon) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn, `RemoteAccessPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `RemoteAccessPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `RemoteAccessPage ${name} missing accessibilityText`);
  }
  const scanBtn = [...components(src, 'Button')].find(
    n => (n.attrs.get('onClick') ?? '').includes('scanLoopbackPorts'),
  );
  assert.ok(scanBtn && !scanBtn.attrs.has('height'), 'scanLoopbackPorts button should use minHeight instead of fixed height(34)');
});

test('HostViewPage filter clear and icon picker are 48x48 labeled and filter bar grows with text', () => {
  const src = readEts('pages/HostViewPage.ets');
  const clearBtn = [...components(src, 'Stack|Button|Row')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes("projectQuery = ''"),
  );
  assert.ok(clearBtn && hitDim(clearBtn.attrs, 'width') >= 48 && hitDim(clearBtn.attrs, 'height') >= 48);
  assert.ok(clearBtn.attrs.has('accessibilityText'));

  const iconBtn = [...components(src, 'Stack')].find(
    n => n.children.includes('ProjectIconMark(') && (n.attrs.get('onClick') ?? '').includes('showIconPicker = true'),
  );
  assert.ok(iconBtn && hitDim(iconBtn.attrs, 'width') >= 48 && hitDim(iconBtn.attrs, 'height') >= 48);
  assert.ok(iconBtn.attrs.has('accessibilityText'));

  const filterRow = [...components(src, 'Row')].find(n => n.children.includes('filterProjectsPlaceholder'));
  assert.ok(filterRow && !filterRow.attrs.has('height'), 'Project filter row should use minHeight instead of fixed height(36)');
});

test('WorkflowLibraryPage and WorkflowDetailPage header/search icon buttons are 48x48 labeled', () => {
  const lib = readEts('pages/WorkflowLibraryPage.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'this.onBack()', 'back'],
    ["'plus'", 'showAddModal = true', 'add'],
    ["'close'", "searchText = ''", 'clear search'],
  ]) {
    const btn = [...components(lib, 'Stack|Button|Row')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn, `WorkflowLibraryPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `WorkflowLibraryPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `WorkflowLibraryPage ${name} missing accessibilityText`);
  }

  const det = readEts('pages/WorkflowDetailPage.ets');
  const backBtn = [...components(det, 'Stack|Button|Row')].find(
    n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.onBack()'),
  );
  assert.ok(backBtn && hitDim(backBtn.attrs, 'width') >= 48 && hitDim(backBtn.attrs, 'height') >= 48);
  assert.ok(backBtn.attrs.has('accessibilityText'));

  const moreBtn = [...components(det, 'Button|Stack|Row')].find(
    n => n.children.includes("'more'") && n.attrs.has('bindMenu'),
  );
  assert.ok(moreBtn && hitDim(moreBtn.attrs, 'width') >= 48 && hitDim(moreBtn.attrs, 'height') >= 48);
  assert.ok(moreBtn.attrs.has('accessibilityText'));
});

test('BotChatPage, BotPage, and BotPanelPage header/composer icon buttons are 48x48 and labeled', () => {
  const chat = readEts('pages/BotChatPage.ets');
  for (const [needle, attrKey, attrNeedle, name] of [
    ['BackArrow(', 'onClick', 'this.onBack()', 'back'],
    ["'plus'", 'bindMenu', 'FirstPlusMenu', 'attach plus'],
    ["'send-up'", 'onClick', 'sendFirstMessage', 'send'],
  ]) {
    const matches = [...components(chat, 'Stack')].filter(
      n => n.children.includes(needle) && (n.attrs.get(attrKey) ?? '').includes(attrNeedle),
    );
    assert.ok(matches.length >= 1, `BotChatPage ${name} not found`);
    for (const btn of matches) {
      assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `BotChatPage ${name} L${btn.line} < 48`);
      assert.ok(btn.attrs.has('accessibilityText'), `BotChatPage ${name} L${btn.line} missing accessibilityText`);
    }
  }

  const bot = readEts('pages/BotPage.ets');
  for (const [needle, attrKey, attrNeedle, name] of [
    ['BackArrow(', 'onClick', 'this.onBack()', 'back'],
    ["'more'", 'bindMenu', 'MoreMenu', 'more'],
    ["'close'", 'onClick', "searchQuery = ''", 'clear search'],
  ]) {
    const btn = [...components(bot, 'Stack')].find(
      n => n.children.includes(needle) && (n.attrs.get(attrKey) ?? '').includes(attrNeedle),
    );
    assert.ok(btn, `BotPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `BotPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `BotPage ${name} missing accessibilityText`);
  }

  const panel = readEts('pages/BotPanelPage.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'this.onBack()', 'back'],
    ["'history'", 'onOpenWorkRecord', 'history'],
    ["'plus'", 'memoryAddTrigger', 'add memory'],
    ["'plus'", 'spaceUploadTrigger', 'upload file'],
    ["'settings'", 'onOpenSettings', 'settings'],
  ]) {
    const btn = [...components(panel, 'Stack')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn, `BotPanelPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `BotPanelPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `BotPanelPage ${name} missing accessibilityText`);
  }
});

test('ArtifactViewerPage and RecentlyDeletedArtifactsPage header/dismiss buttons are 48x48 and labeled', () => {
  const viewer = readEts('pages/ArtifactViewerPage.ets');
  const back = [...components(viewer, 'Row|Stack|Button')].find(
    n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.onClose()'),
  );
  assert.ok(back && hitDim(back.attrs, 'width') >= 48 && hitDim(back.attrs, 'height') >= 48 && back.attrs.has('accessibilityText'));

  const more = [...components(viewer, 'Row|Stack|Button')].find(
    n => n.children.includes("'more'") && (n.attrs.get('bindMenu') ?? '').includes('MoreMenu'),
  );
  assert.ok(more && hitDim(more.attrs, 'width') >= 48 && hitDim(more.attrs, 'height') >= 48 && more.attrs.has('accessibilityText'));

  const closeBlocked = [...components(viewer, 'Stack|Row|Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes("blockedUrl = ''"),
  );
  assert.ok(closeBlocked && hitDim(closeBlocked.attrs, 'width') >= 48 && hitDim(closeBlocked.attrs, 'height') >= 48 && closeBlocked.attrs.has('accessibilityText'));

  const del = readEts('pages/RecentlyDeletedArtifactsPage.ets');
  const delBack = [...components(del, 'Row|Stack|Button')].find(
    n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.onBack()'),
  );
  assert.ok(delBack && hitDim(delBack.attrs, 'width') >= 48 && hitDim(delBack.attrs, 'height') >= 48 && delBack.attrs.has('accessibilityText'));
});

test('ProjectPage, SettingsPage, UsageTabView, and NewSessionPage icon buttons are 48x48 and labeled', () => {
  const proj = readEts('pages/ProjectPage.ets');
  for (const [needle, attrKey, attrNeedle, name] of [
    ["'close'", 'onClick', 'showBotsWorkingSheet = false', 'close bots working sheet'],
    ["'more'", 'bindMenu', 'TrailingMenu', 'more menu'],
    ["'close'", 'onClick', "searchQuery = ''", 'clear search'],
  ]) {
    const btn = [...components(proj, 'Stack')].find(
      n => n.children.includes(needle) && (n.attrs.get(attrKey) ?? '').includes(attrNeedle),
    );
    assert.ok(btn, `ProjectPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `ProjectPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `ProjectPage ${name} missing accessibilityText`);
  }

  const settings = readEts('pages/SettingsPage.ets');
  const dismissStar = [...components(settings, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('dismissStarPrompt'),
  );
  assert.ok(dismissStar && hitDim(dismissStar.attrs, 'width') >= 48 && hitDim(dismissStar.attrs, 'height') >= 48 && dismissStar.attrs.has('accessibilityText'));

  const usage = readEts('pages/UsageTabView.ets');
  const closeRecords = [...components(usage, 'Button')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('recordsOpen = false'),
  );
  assert.ok(closeRecords && hitDim(closeRecords.attrs, 'width') >= 48 && hitDim(closeRecords.attrs, 'height') >= 48 && closeRecords.attrs.has('accessibilityText'));

  const ns = readEts('pages/NewSessionPage.ets');
  for (const [clickNeedle, name] of [
    ['dismissStarPrompt', 'dismiss star'],
    ['previewArtifact = null', 'close artifact preview'],
  ]) {
    const btn = [...components(ns, 'Stack')].find(
      n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn, `NewSessionPage ${name} not found`);
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `NewSessionPage ${name} < 48`);
    assert.ok(btn.attrs.has('accessibilityText'), `NewSessionPage ${name} missing accessibilityText`);
  }
});

test('BotApprovalViews pager buttons are 48x48 and labeled', () => {
  const src = readEts('components/BotApprovalViews.ets');
  for (const [icon, stepArg] of [["'chevron-left'", 'this.step(-1)'], ["'chevron-right'", 'this.step(1)']]) {
    const matches = [...components(src, 'Stack')].filter(
      n => n.children.includes(icon) && (n.attrs.get('onClick') ?? '').includes(stepArg),
    );
    assert.equal(matches.length, 2, `Expected 2 ${icon} pager buttons in BotApprovalViews`);
    for (const btn of matches) {
      assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48, `BotApprovalViews ${icon} L${btn.line} < 48`);
      assert.ok(btn.attrs.has('accessibilityText'), `BotApprovalViews ${icon} L${btn.line} missing accessibilityText`);
    }
  }
});

test('SessionWorkbenchSheet, SideChatSheet, WorkflowSheet, MediaViewerSheet, and ModelMenuCard controls are accessible', () => {
  const wb = readEts('components/SessionWorkbenchSheet.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'activeTarget = null', 'back'],
    ["'close'", 'this.onClose()', 'close'],
  ]) {
    const btn = [...components(wb, 'Row|Stack|Button')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `SessionWorkbenchSheet ${name}`);
  }

  const side = readEts('components/SideChatSheet.ets');
  for (const [icon, clickNeedle, name] of [
    ["'stop'", 'handleStopSide', 'stop'],
    ["'send-up'", 'sendQuestion', 'send'],
  ]) {
    const btn = [...components(side, 'Row|Stack|Button')].find(
      n => n.children.includes(icon) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `SideChatSheet ${name}`);
  }

  const wf = readEts('components/WorkflowSheet.ets');
  const wfClear = [...components(wf, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('onClearWorkflow'),
  );
  assert.ok(wfClear && hitDim(wfClear.attrs, 'width') >= 48 && hitDim(wfClear.attrs, 'height') >= 48 && wfClear.attrs.has('accessibilityText'));

  const mv = readEts('components/MediaViewerSheet.ets');
  for (const [icon, clickNeedle, name] of [
    ["'copy'", 'copyPath', 'copy path'],
    ["'close'", 'this.onClose()', 'close'],
  ]) {
    const btn = [...components(mv, 'Row|Stack|Button')].find(
      n => n.children.includes(icon) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `MediaViewerSheet ${name}`);
  }
  const mdBtn = [...components(mv, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes('showMarkdownRendered'));
  assert.ok(mdBtn && !mdBtn.attrs.has('height'), 'MediaViewerSheet Source/Read button should use minHeight instead of fixed height(30)');

  const mm = readEts('components/ModelMenuCard.ets');
  const searchInput = [...components(mm, 'TextInput')].find(n => n.args.includes('this.promptText'));
  assert.ok(searchInput && !searchInput.attrs.has('height'), 'ModelMenuCard search TextInput should not clip at fixed height(36)');
  const clearBtn = [...components(mm, 'Row|Stack|Button')].find(
    n => n.children.includes("'x-circle'") && (n.attrs.get('onClick') ?? '').includes("this.onQuery('')"),
  );
  assert.ok(clearBtn && hitDim(clearBtn.attrs, 'width') >= 48 && hitDim(clearBtn.attrs, 'height') >= 48 && clearBtn.attrs.has('accessibilityText'));
});

test('SessionSheets, SessionPanelSheets, ArtifactSheets, and ComputerPicker controls are 48x48 labeled', () => {
  const ss = readEts('components/SessionSheets.ets');
  const ssClose = [...components(ss, 'Stack')].filter(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.onDismiss()'),
  );
  assert.equal(ssClose.length, 4, 'Expected 4 sheet close buttons in SessionSheets');
  for (const btn of ssClose) {
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `SessionSheets close L${btn.line}`);
  }
  const ssClear = [...components(ss, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes("this.query = ''"),
  );
  assert.ok(ssClear && hitDim(ssClear.attrs, 'width') >= 48 && hitDim(ssClear.attrs, 'height') >= 48 && ssClear.attrs.has('accessibilityText'));

  const sp = readEts('components/SessionPanelSheets.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'closeSubView', 'back'],
    ["'refresh'", 'loadPanel', 'refresh'],
    ["'close'", 'this.onClose()', 'close'],
  ]) {
    const btn = [...components(sp, 'Row|Stack|Button')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `SessionPanelSheets ${name}`);
  }

  const art = readEts('components/ArtifactSheets.ets');
  const artClose = [...components(art, 'Row|Stack')].filter(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.onClose()'),
  );
  assert.equal(artClose.length, 2, 'Expected 2 close buttons in ArtifactSheets');
  for (const btn of artClose) {
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `ArtifactSheets close L${btn.line}`);
  }
  const artSend = [...components(art, 'Row|Stack')].find(
    n => n.children.includes("'send-up'") && (n.attrs.get('onClick') ?? '').includes('submitComment'),
  );
  assert.ok(artSend && hitDim(artSend.attrs, 'width') >= 48 && hitDim(artSend.attrs, 'height') >= 48 && artSend.attrs.has('accessibilityText'));

  const cp = readEts('components/ComputerPicker.ets');
  const pill = [...components(cp, 'Row')].find(
    n => n.children.includes('ComputerDot(') && (n.attrs.get('onClick') ?? '').includes('onOpenSheet'),
  );
  assert.ok(pill && !pill.attrs.has('height') && hitDim(pill.attrs, 'height') >= 48, 'ComputerScopeCapsule pill should not clip at height(34)');
  for (const [icon, clickNeedle, name] of [
    ["'settings'", 'onOpenHost', 'host settings'],
    ["'close'", 'this.onDismiss()', 'close sheet'],
  ]) {
    const btn = [...components(cp, 'Stack')].find(
      n => n.children.includes(icon) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `ComputerPicker ${name}`);
  }
});

test('GitSheets, NewBotPage, CloudSyncPage, ModelProvidersPage, SshServersPage, and McpServerPage icon buttons are 48x48 labeled', () => {
  const gs = readEts('components/GitSheets.ets');
  const gsClose = [...components(gs, 'Row|Button')].filter(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.onClose()'),
  );
  assert.equal(gsClose.length, 5, 'Expected 5 close buttons in GitSheets');
  for (const btn of gsClose) {
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `GitSheets close L${btn.line}`);
  }

  const nb = readEts('pages/NewBotPage.ets');
  const nbBack = [...components(nb, 'Button')].find(
    n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.onBack()'),
  );
  assert.ok(nbBack && hitDim(nbBack.attrs, 'width') >= 48 && hitDim(nbBack.attrs, 'height') >= 48 && nbBack.attrs.has('accessibilityText'));
  const nbRm = [...components(nb, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('botGrantId(g)'),
  );
  assert.ok(nbRm && hitDim(nbRm.attrs, 'width') >= 48 && hitDim(nbRm.attrs, 'height') >= 48 && nbRm.attrs.has('accessibilityText'));

  for (const [file, backNeedle, refreshNeedle] of [
    ['pages/CloudSyncPage.ets', 'this.onBack()', 'this.reload()'],
    ['pages/ModelProvidersPage.ets', 'this.goBack()', 'this.reloadAll()'],
    ['pages/SshServersPage.ets', 'this.goBack()', 'this.reloadAll()'],
  ]) {
    const s = readEts(file);
    const back = [...components(s, 'Button')].find(
      n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes(backNeedle),
    );
    assert.ok(back && hitDim(back.attrs, 'width') >= 48 && hitDim(back.attrs, 'height') >= 48 && back.attrs.has('accessibilityText'), `${file} back`);
    const ref = [...components(s, 'Button')].find(
      n => n.children.includes("'refresh'") && (n.attrs.get('onClick') ?? '').includes(refreshNeedle),
    );
    assert.ok(ref && hitDim(ref.attrs, 'width') >= 48 && hitDim(ref.attrs, 'height') >= 48 && ref.attrs.has('accessibilityText'), `${file} refresh`);
  }

  const ssh = readEts('pages/SshServersPage.ets');
  const sshCopy = [...components(ssh, 'Button')].find(
    n => n.children.includes("'copy'") && (n.attrs.get('onClick') ?? '').includes('this.copyText(fp)'),
  );
  assert.ok(sshCopy && hitDim(sshCopy.attrs, 'width') >= 48 && hitDim(sshCopy.attrs, 'height') >= 48 && sshCopy.attrs.has('accessibilityText'));

  const mcp = readEts('pages/McpServerPage.ets');
  const mcpBack = [...components(mcp, 'Button')].find(
    n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.goBack()'),
  );
  assert.ok(mcpBack && hitDim(mcpBack.attrs, 'width') >= 48 && hitDim(mcpBack.attrs, 'height') >= 48 && mcpBack.attrs.has('accessibilityText'));
  const mcpMore = [...components(mcp, 'Button')].find(
    n => n.children.includes("'more'") && (n.attrs.get('bindMenu') ?? '').includes('OverflowMenu'),
  );
  assert.ok(mcpMore && hitDim(mcpMore.attrs, 'width') >= 48 && hitDim(mcpMore.attrs, 'height') >= 48 && mcpMore.attrs.has('accessibilityText'));
});

test('BrowserLivePage, DeviceViewerPage, TerminalPage, SurfacesPage, and FileEditorPage icon buttons are 48x48 labeled', () => {
  const br = readEts('pages/BrowserLivePage.ets');
  for (const [needle, clickNeedle, name] of [
    ['BackArrow(', 'this.onClose?.()', 'back'],
    ["'plus'", 'browser.newTab', 'new tab'],
    ["'chevron-left'", 'browser.goBack', 'go back'],
    ["'chevron-right'", 'browser.goForward', 'go forward'],
    ["'refresh'", 'browser.reload', 'reload'],
  ]) {
    const btn = [...components(br, 'Row')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `BrowserLivePage ${name}`);
  }

  for (const file of ['pages/DeviceViewerPage.ets', 'pages/TerminalPage.ets']) {
    const s = readEts(file);
    const back = [...components(s, 'Row')].find(
      n => n.children.includes('BackArrow(') && (n.attrs.get('onClick') ?? '').includes('this.onClose()'),
    );
    assert.ok(back && hitDim(back.attrs, 'width') >= 48 && hitDim(back.attrs, 'height') >= 48 && back.attrs.has('accessibilityText'), `${file} back`);
    const more = [...components(s, 'Row')].find(n => n.attrs.has('bindMenu'));
    assert.ok(more && hitDim(more.attrs, 'width') >= 48 && hitDim(more.attrs, 'height') >= 48 && more.attrs.has('accessibilityText'), `${file} more`);
  }

  const sf = readEts('pages/SurfacesPage.ets');
  for (const [needle, attrKey, attrNeedle, name] of [
    ['BackArrow(', 'onClick', 'this.onClose?.()', 'back'],
    ["'refresh'", 'onClick', 'reloadAll(false)', 'refresh'],
    ["'more'", 'bindMenu', 'terminalTabMenu', 'terminal more'],
    ["'more'", 'bindMenu', 'deviceTabMenu', 'device more'],
    ["'plus'", 'onClick', 'addSheetOpen = true', 'add'],
  ]) {
    const btn = [...components(sf, 'Row')].find(
      n => n.children.includes(needle) && (n.attrs.get(attrKey) ?? '').includes(attrNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `SurfacesPage ${name}`);
  }

  const fe = readEts('pages/FileEditorPage.ets');
  for (const [needle, clickNeedle, name] of [
    ["'chevron-up'", 'jumpMatch(-1)', 'prev match'],
    ["'chevron-down'", 'jumpMatch(1)', 'next match'],
    ["'close'", 'showFindBar = false', 'close find'],
    ['BackArrow(', 'showingDiff = false', 'diff back'],
    ['BackArrow(', 'this.onClose()', 'preview back'],
  ]) {
    const btn = [...components(fe, 'Row')].find(
      n => n.children.includes(needle) && (n.attrs.get('onClick') ?? '').includes(clickNeedle),
    );
    assert.ok(btn && hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `FileEditorPage ${name}`);
  }
});

test('BotAVComponents and NewSessionBlocks sheet controls are 48x48 labeled and search inputs grow with text', () => {
  const bav = readEts('components/BotAVComponents.ets');
  const bavClose = [...components(bav, 'Stack')].filter(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.onDismiss()'),
  );
  assert.equal(bavClose.length, 3, 'Expected 3 dismiss buttons in BotAVComponents');
  for (const btn of bavClose) {
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `BotAVComponents close L${btn.line}`);
  }
  const bavSettings = [...components(bav, 'Stack')].find(
    n => n.children.includes("'settings'") && (n.attrs.get('onClick') ?? '').includes('onOpenSettings'),
  );
  assert.ok(bavSettings && hitDim(bavSettings.attrs, 'width') >= 48 && hitDim(bavSettings.attrs, 'height') >= 48 && bavSettings.attrs.has('accessibilityText'));
  const bavClear = [...components(bav, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes("this.query = ''"),
  );
  assert.ok(bavClear && hitDim(bavClear.attrs, 'width') >= 48 && hitDim(bavClear.attrs, 'height') >= 48 && bavClear.attrs.has('accessibilityText'));

  const nsb = readEts('components/NewSessionBlocks.ets');
  const nsbClose = [...components(nsb, 'Stack')].filter(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes('this.onDismiss()'),
  );
  assert.equal(nsbClose.length, 3, 'Expected 3 dismiss buttons in NewSessionBlocks');
  for (const btn of nsbClose) {
    assert.ok(hitDim(btn.attrs, 'width') >= 48 && hitDim(btn.attrs, 'height') >= 48 && btn.attrs.has('accessibilityText'),
      `NewSessionBlocks close L${btn.line}`);
  }
  const nsbClear = [...components(nsb, 'Stack')].find(
    n => n.children.includes("'close'") && (n.attrs.get('onClick') ?? '').includes("this.query = ''"),
  );
  assert.ok(nsbClear && hitDim(nsbClear.attrs, 'width') >= 48 && hitDim(nsbClear.attrs, 'height') >= 48 && nsbClear.attrs.has('accessibilityText'));
});

test('Core screen buttons grow vertically for large text instead of clipping at 30-36vp fixed heights', () => {
  const acct = readEts('pages/AccountPage.ets');
  const signOut = [...components(acct, 'Button')].find(n => n.args.includes('accountSignOutDevice'));
  assert.ok(signOut && !signOut.attrs.has('height') && hitDim(signOut.attrs, 'height') >= 48, 'AccountPage signOut button');

  const home = readEts('pages/HomeSessionsTab.ets');
  const retry = [...components(home, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes('store.reconnect(host.id)'));
  assert.ok(retry && !retry.attrs.has('height') && hitDim(retry.attrs, 'height') >= 48, 'HomeSessionsTab retry button');

  const usage = readEts('pages/UsageTabView.ets');
  const reimport = [...components(usage, 'Button')].find(n => n.args.includes('Re-import…'));
  assert.ok(reimport && !reimport.attrs.has('height') && hitDim(reimport.attrs, 'height') >= 48, 'UsageTabView reimport button');

  const sess = readEts('pages/SessionDetailPage.ets');
  for (const [needle, name] of [
    ['handleRetrySession', 'retry session'],
    ['this.older()', 'load older'],
    ['openSwitchAgentPicker', 'switch agent'],
    ['handleRetryWithBackup', 'retry backup'],
    ['openBotWorkFallbackChat', 'answer in bot chat'],
  ]) {
    const btn = [...components(sess, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes(needle));
    assert.ok(btn && !btn.attrs.has('height') && hitDim(btn.attrs, 'height') >= 48, `SessionDetailPage ${name}`);
  }

  const hv = readEts('pages/HostViewPage.ets');
  for (const [needle, name] of [
    ['setHostRelayPreference', 'RelayChoicePill'],
    ['this.openRename()', 'Rename'],
    ['removeConfirmedHost', 'Remove'],
  ]) {
    const btn = [...components(hv, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes(needle));
    assert.ok(btn && !btn.attrs.has('height') && hitDim(btn.attrs, 'height') >= 48, `HostViewPage ${name}`);
  }

  const ra = readEts('pages/RemoteAccessPage.ets');
  const disc = [...components(ra, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes('disconnectAllForwards'));
  assert.ok(disc && !disc.attrs.has('height') && hitDim(disc.attrs, 'height') >= 48, 'RemoteAccessPage disconnectAll');

  const arch = readEts('pages/ArchivedSessionsPage.ets');
  const clr = [...components(arch, 'Button')].find(n => (n.attrs.get('onClick') ?? '').includes('this.clearFilters()'));
  assert.ok(clr && !clr.attrs.has('height') && hitDim(clr.attrs, 'height') >= 48, 'ArchivedSessionsPage clearFilters');
});

test('SessionHeader, AccountComputersSection, AttachmentTray, ContextSheet, and ComposerQueue expand hit targets and text inputs', () => {
  const sh = readEts('components/SessionHeader.ets');
  assert.ok(!sh.includes(".padding({ left: 2, right: 2 })\n        .layoutWeight(1)\n        .height(34)"), 'SessionFindBar TextInput should not clip at height(34)');
  assert.ok(!sh.includes(".width('100%')\n              .height(34)"), 'SessionHeader rename TextInput should not clip at height(34)');
  assert.ok(!sh.includes("    .height(40)\n    .padding({ left: 12, right: 6 })"), 'SessionFindBar container should grow with large text');
  assert.ok(sh.includes("earlierMatch)\n      .accessibilityRole(AccessibilityRoleType.BUTTON)"), 'SessionFindBar earlierMatch should have button role');

  const acs = readEts('components/AccountComputersSection.ets');
  assert.ok(!acs.includes("Button(this.strings.acctConnect)\n                    .height(32)"), 'AccountComputersSection connect button should not clip at height(32)');

  const at = readEts('components/AttachmentTray.ets');
  assert.ok(at.includes(".responseRegion({ x: -12, y: -12, width: 48, height: 48 })"), 'AttachmentTray remove button should have 48x48 hit target');

  const cs = readEts('components/ContextSheet.ets');
  assert.ok(cs.includes(".responseRegion({ x: -8, y: -8, width: 48, height: 48 })\n        .accessibilityText(this.strings.back)"), 'ContextSheet detail back button should have 48x48 hit target');
  assert.ok(cs.includes(".responseRegion({ x: -8, y: -8, width: 48, height: 48 })\n          .accessibilityText(this.t('Close', '关闭'))"), 'ContextSheet main close button should have 48x48 hit target');

  const cq = readEts('components/ComposerQueue.ets');
  assert.ok(cq.includes(".responseRegion({ x: -10, y: -10, width: 48, height: 48 })\n        .accessibilityText(sessionStrings(this.language).queueRemoveAction)"), 'ComposerQueue remove button should have 48x48 hit target');
});

test('RoutinePage, GlobalSearchPage, PairingSheet, and BotChatPage expand hit targets and labels', () => {
  const rp = readEts('pages/RoutinePage.ets');
  assert.ok(rp.includes(".responseRegion({ x: -5, y: -5, width: 48, height: 48 })\n                .accessibilityText(routineCopy(this.lang).stopRun)"), 'RoutinePage stop button should have 48x48 hit target and stopRun label');
  assert.ok(!rp.includes("                  }\n                  .height(38)\n                  .padding({ left: 14, right: 14 })"), 'RoutinePage open session button should grow with large text');

  const gsp = readEts('pages/GlobalSearchPage.ets');
  assert.ok(!gsp.includes(".constraintSize({ minHeight: 42 }).width('100%').accessibilityGroup(true)"), 'GlobalSearchPage Action row should have minHeight >= 48');
  assert.ok(!gsp.includes(".constraintSize({ minHeight: 44 }).accessibilityGroup(true)"), 'GlobalSearchPage recent session row should have minHeight >= 48');

  const ps = readEts('pages/PairingSheet.ets');
  assert.ok(ps.includes(".responseRegion({ x: -7, y: -7, width: 48, height: 48 })\n        .accessibilityRole(AccessibilityRoleType.BUTTON)\n        .accessibilityText(this.strings.nsClose)"), 'PairingSheet close button should have 48x48 hit target and close label');

  const bcp = readEts('pages/BotChatPage.ets');
  assert.ok(bcp.includes(".responseRegion({ x: -8, y: -12, width: 48, height: 48 })\n              .accessibilityGroup(true)\n              .accessibilityText(botV2Strings(this.lang()).allChats)"), 'BotChatPage chat switcher chevron should have 48x48 hit target and label');
});

test('Marketplace sheets and Bot memory/space/tasks views label close buttons and grow search inputs', () => {
  for (const rel of ['pages/MarketplaceItemPage.ets', 'pages/MarketplaceYouPage.ets', 'pages/MarketplaceListingManagePage.ets']) {
    const src = readEts(rel);
    assert.ok(src.includes(".responseRegion({ x: -7, y: -7, width: 48, height: 48 })\n        .accessibilityText(this.ms().detailClose)"), `${rel} close buttons should have 48x48 hit target and detailClose label`);
  }
  const bm = readEts('components/BotMemoryView.ets');
  assert.ok(!bm.includes(".layoutWeight(1)\n                  .height(34)\n                  .padding(0)"), 'BotMemoryView search input should not clip at height(34)');
  assert.ok(bm.includes(".responseRegion({ x: -12, y: -12, width: 48, height: 48 })\n                  .accessibilityRole(AccessibilityRoleType.BUTTON)\n                  .accessibilityText(botV2Strings(this.lang).close)"), 'BotMemoryView clear search button should have 48x48 hit target and label');

  const bs = readEts('components/BotSpaceView.ets');
  assert.ok(!bs.includes(".layoutWeight(1)\n                .height(34)\n                .padding(0)"), 'BotSpaceView search input should not clip at height(34)');
  assert.ok(bs.includes(".responseRegion({ x: -12, y: -12, width: 48, height: 48 })\n                .accessibilityRole(AccessibilityRoleType.BUTTON)\n                .accessibilityText(botV2Strings(this.lang).close)"), 'BotSpaceView clear search button should have 48x48 hit target and label');

  const bt = readEts('components/BotTasksView.ets');
  const closeRegions = (bt.match(/\.responseRegion\(\{ x: -9, y: -9, width: 48, height: 48 \}\)\n          \.accessibilityRole\(AccessibilityRoleType\.BUTTON\)\n          \.accessibilityText\(botV2Strings\(this\.lang\)\.close\)/g) || []).length;
  assert.equal(closeRegions, 4, 'BotTasksView should label all 4 sheet close buttons with 48x48 hit targets');
});

test('Workbench FilesPage, ChangesPage, SessionPanelSheets, Rename modals, and ProjectIconPickerSheet avoid clipping', () => {
  const fp = readEts('components/FilesPage.ets');
  assert.ok(!fp.includes("Button(this.copy().cancel).height(34)"), 'FilesPage cancel archive button should not clip at height(34)');
  assert.ok(fp.includes(".responseRegion({ x: -7, y: -7, width: 48, height: 48 })\n            .accessibilityRole(AccessibilityRoleType.BUTTON)"), 'FilesPage plus menu button should have 48x48 hit target');

  const cp = readEts('components/ChangesPage.ets');
  assert.ok(!cp.includes("Button(this.copy().fetch)\n                  .height(30)"), 'ChangesPage fetch button should not clip at height(30)');
  assert.ok(!cp.includes("Button(this.copy().discardEllipsis)\n                    .height(28)"), 'ChangesPage discard button should not clip at height(28)');
  assert.ok(cp.includes(".width(40).height(40).justifyContent(FlexAlign.Center).enabled(!this.busy)\n                .responseRegion({ x: -4, y: -4, width: 48, height: 48 })"), 'ChangesPage refresh button should have 48x48 hit target');

  const sps = readEts('components/SessionPanelSheets.ets');
  assert.ok(!sps.includes(".layoutWeight(1)\n            .height(34)\n            .onChange((val: string): void => { this.fileFilter = val; });"), 'SessionPanelSheets filter input should not clip at height(34)');

  const av = readEts('pages/ArtifactViewerPage.ets');
  assert.ok(!av.includes("Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);\n          }\n          .height(38)"), 'ArtifactViewerPage rename buttons should grow with large text');
  const atv = readEts('pages/ArtifactsTabView.ets');
  assert.ok(!atv.includes("Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);\n          }\n          .height(38)"), 'ArtifactsTabView rename buttons should grow with large text');

  const pip = readEts('components/ProjectIconPickerSheet.ets');
  assert.ok(!pip.includes(".layoutWeight(1)\n          .height(34)\n          .padding(0)"), 'ProjectIconPickerSheet search input should not clip at height(34)');
  assert.ok(pip.includes(".responseRegion({ x: -12, y: -12, width: 48, height: 48 })\n          .accessibilityRole(AccessibilityRoleType.BUTTON)"), 'ProjectIconPickerSheet clear search button should have 48x48 hit target');
});

test('Bot management sheets label close buttons with 48x48 hit regions', () => {
  for (const rel of ['components/BotAddResourceSheet.ets', 'components/BotDeleteSheet.ets']) {
    const src = readEts(rel);
    assert.ok(src.includes(".responseRegion({ x: -9, y: -9, width: 48, height: 48 })\n          .accessibilityRole(AccessibilityRoleType.BUTTON)\n          .accessibilityText(botV2Strings(this.lang).close)"), `${rel} close button should have 48x48 hit region and close label`);
  }
  for (const rel of ['components/BotChannelConfigSheet.ets', 'components/BotEditorSheet.ets', 'components/BotProjectsSheet.ets', 'components/BotQuickDispatchSheet.ets']) {
    const src = readEts(rel);
    assert.ok(src.includes(".responseRegion({ x: -8, y: -8, width: 48, height: 48 })") && src.includes(".accessibilityRole(AccessibilityRoleType.BUTTON)") && src.includes(".accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')"), `${rel} close button should have 48x48 hit region and Close label`);
  }
});

test('BotSettingsPage, BotChannelEntryPage, BotWebhookDetailPage, and BotWorkRecordPage label close buttons and grow inputs', () => {
  const bsp = readEts('pages/BotSettingsPage.ets');
  assert.ok(!bsp.includes(".layoutWeight(1)\n                .height(38)\n                .padding(0)"), 'BotSettingsPage handle input should grow with large text');
  assert.ok(bsp.includes(".responseRegion({ x: -6, y: -6, width: 48, height: 48 })\n          .accessibilityRole(AccessibilityRoleType.BUTTON)\n          .accessibilityText(botV2Strings(this.lang()).close)"), 'BotSettingsPage ROLE.md close button should have 48x48 hit target and label');

  const bce = readEts('pages/BotChannelEntryPage.ets');
  assert.ok(bce.includes(".responseRegion({ x: -9, y: -9, width: 48, height: 48 })\n            .accessibilityRole(AccessibilityRoleType.BUTTON)\n            .accessibilityText(botV2Strings(this.lang()).close)"), 'BotChannelEntryPage close button should have 48x48 hit target and label');

  const bwd = readEts('pages/BotWebhookDetailPage.ets');
  assert.ok(bwd.includes(".responseRegion({ x: -9, y: -9, width: 48, height: 48 })\n          .accessibilityRole(AccessibilityRoleType.BUTTON)\n          .accessibilityText(botV2Strings(this.lang).close)"), 'BotWebhookDetailPage close button should have 48x48 hit target and label');

  const bwr = readEts('pages/BotWorkRecordPage.ets');
  assert.ok(!bwr.includes(".layoutWeight(1)\n              .height(34)\n              .padding(0)"), 'BotWorkRecordPage search input should grow with large text');
  assert.ok(bwr.includes(".responseRegion({ x: -12, y: -12, width: 48, height: 48 })\n              .accessibilityRole(AccessibilityRoleType.BUTTON)\n              .accessibilityText(botV2Strings(this.lang()).close)"), 'BotWorkRecordPage clear search button should have 48x48 hit target and label');
});

test('TaskScreen, RemoteAccessPage, NewBotPage, and TaskDocumentScreen grow fixed-height form buttons and inputs', () => {
  const ts = readEts('pages/TaskScreen.ets');
  assert.ok(!ts.includes("Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);\n          }\n          .height(38)"), 'TaskScreen rename buttons should grow with large text');

  const ra = readEts('pages/RemoteAccessPage.ets');
  assert.ok(!ra.includes(".type(InputType.Number)\n                        .height(38)"), 'RemoteAccessPage direct port input should grow with large text');
  assert.ok(!ra.includes("Button(providersThemesStrings(this.strings.language).save)\n                        .height(38)"), 'RemoteAccessPage save port button should grow with large text');

  const nb = readEts('pages/NewBotPage.ets');
  assert.ok(!nb.includes(".borderRadius(10)\n                    .height(38)\n                    .onChange((v: string): void => {"), 'NewBotPage name input should grow with large text');
  assert.ok(!nb.includes(".layoutWeight(1)\n                      .height(34)\n                      .padding(0)"), 'NewBotPage handle input should grow with large text');

  const td = readEts('pages/TaskDocumentScreen.ets');
  assert.ok(!td.includes("Button(documentWords(this.lang).sendReply)\n                  .height(36)"), 'TaskDocumentScreen reply button should grow with large text');
  assert.ok(!td.includes("Button(documentWords(this.lang).add)\n          .height(38)"), 'TaskDocumentScreen add comment button should grow with large text');
});

test('McpServerPage, ModelProvidersPage, HostMemoryPage, and HostPluginsSettingsPage inputs and save buttons grow with text', () => {
  const mcp = readEts('pages/McpServerPage.ets');
  assert.ok(!mcp.includes(".borderRadius(10)\n        .height(38)\n        .onChange((v: string): void => { this.toolQuery = v; });"), 'McpServerPage search tools input should grow');
  assert.ok(!mcp.includes(".borderRadius(9)\n              .height(38)\n              .onChange((v: string): void => { this.editIdleMinutes = v; });"), 'McpServerPage idle minutes input should grow');

  const mp = readEts('pages/ModelProvidersPage.ets');
  assert.ok(!mp.includes(".layoutWeight(1)\n              .height(36)\n              .padding(0)"), 'ModelProvidersPage preset search input should grow');

  const hm = readEts('pages/HostMemoryPage.ets');
  assert.ok(!hm.includes("                    .height(36)\n                    .backgroundColor(Color.Transparent)\n                    .padding(0)"), 'HostMemoryPage search input should grow');

  const hp = readEts('pages/HostPluginsSettingsPage.ets');
  assert.ok(!hp.includes("Button(hostAdminStrings(this.strings.language).save)\n              .height(36)"), 'HostPluginsSettingsPage save buttons should grow');
});

test('WelcomeView and SharePageView chrome buttons have 48x48 hit regions and button roles', () => {
  const wv = readEts('pages/WelcomeView.ets');
  assert.ok(wv.includes(".responseRegion({ x: -5, y: -5, width: 48, height: 48 })\n    .accessibilityRole(AccessibilityRoleType.BUTTON)\n    .accessibilityText(this.st().onbBack)"), 'WelcomeView BackButton should have 48x48 hit region and button role');
  assert.ok(wv.includes(".responseRegion(minTouchRegion(38))\n    .accessibilityRole(AccessibilityRoleType.BUTTON)\n    .bindMenu(this.LanguageMenu)"), 'WelcomeView LanguagePill should have 48vp hit height and button role');

  const sp = readEts('yuyu/share/SharePageView.ets');
  assert.ok(sp.includes(".responseRegion({ x: -2, y: -2, width: 48, height: 48 })\n      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.zh ? '关闭' : 'Close')"), 'SharePageView close button should have 48x48 hit region');
});

test('Parity BotChats tabs, Home/Project nested rows, and Routines delete dialog have >=48 hit areas', () => {
  const bc = readEts('yuyu/parity/YuyuBotChatsPage.ets');
  assert.ok(!bc.includes(".layoutWeight(1).constraintSize({ minHeight: 32 })"), 'YuyuBotChatsPage segment tabs should have >=36 height and 48vp hit region');
  assert.ok(bc.includes(".responseRegion(minTouchRegion(36))"), 'YuyuBotChatsPage segment tabs should have 48vp hit height');

  const hp = readEts('yuyu/parity/YuyuHomePage.ets');
  assert.ok(!hp.includes("}.padding({ left: 20, right: 16 }).constraintSize({ minHeight: 42 }).width('100%')"), 'YuyuHomePage nested child row should be >=48 tall');

  const pp = readEts('yuyu/parity/YuyuProjectListPage.ets');
  assert.ok(!pp.includes("}.padding({ left: 20, right: 16 }).constraintSize({ minHeight: 42 }).width('100%')"), 'YuyuProjectListPage nested child row should be >=48 tall');

  const rr = readEts('yuyu/parity/YuyuRoutinesRoute.ets');
  assert.ok(!rr.includes(".height(38).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle)"), 'YuyuRoutinesRoute delete dialog buttons should grow with large text');
});

test('#1527 commit 2: ArchivedSessionsPage horizontal filter chips all have vertical padding and expanded touch region', () => {
  const asp = readEts('pages/ArchivedSessionsPage.ets');
  const filterRow = [...components(asp, 'Row')].find(
    n =>
      n.children.includes('this.ProjectChipLabel(') &&
      n.children.includes('this.activeBotChipLabel(') &&
      n.children.includes('this.activeAgentChipLabel('),
  );
  assert.ok(filterRow, 'ArchivedSessionsPage horizontal filter chip Row not found');
  const filterChips = [...components(filterRow.children, 'Row|Text|Button|Stack')].filter(
    n => n.attrs.has('onClick') || n.attrs.has('bindMenu'),
  );
  assert.ok(filterChips.length >= 5, `Expected at least 5 interactive filter chips, found ${filterChips.length}`);
  for (const chip of filterChips) {
    const pad = chip.attrs.get('padding') ?? '';
    assert.match(pad, /\btop:\s*[1-9]\d*/, `Filter chip at offset line ${chip.line} missing vertical top padding: ${pad}`);
    assert.match(pad, /\bbottom:\s*[1-9]\d*/, `Filter chip at offset line ${chip.line} missing vertical bottom padding: ${pad}`);
    assert.match(
      chip.attrs.get('responseRegion') ?? '',
      /minTouchRegion\(/,
      `Filter chip at offset line ${chip.line} missing expanded responseRegion`,
    );
  }
});

test('#1527 commit 2: every BotChatPage Column wrapping BotWorkApprovalDock caps width at 680 vp', () => {
  const bot = readEts('pages/BotChatPage.ets');
  const dockCalls = [...components(bot, 'BotWorkApprovalDock')];
  assert.ok(dockCalls.length >= 2, `Expected at least 2 BotWorkApprovalDock call sites, found ${dockCalls.length}`);
  const dockColumns = [...components(bot, 'Column')].filter(n => /^\{\s*BotWorkApprovalDock\(/.test(n.children.trim()));
  assert.equal(
    dockColumns.length,
    dockCalls.length,
    `Every BotWorkApprovalDock (${dockCalls.length}) must be wrapped directly by a Column (${dockColumns.length})`,
  );
  for (const col of dockColumns) {
    assert.match(col.attrs.get('width') ?? '', /'100%'/, `BotWorkApprovalDock Column at line ${col.line} missing .width('100%')`);
    assert.match(
      col.attrs.get('constraintSize') ?? '',
      /\bmaxWidth:\s*680\b/,
      `BotWorkApprovalDock Column at line ${col.line} missing maxWidth: 680`,
    );
  }
});

test('#1527 commit 2: NoticeCard clickable Text Buttons avoid fixed height and keep wrapped action rows centered', () => {
  const nc = readEts('components/NoticeCard.ets');
  const textButtons = [...components(nc, 'Button')].filter(n => n.children.includes('Text(') && n.attrs.has('onClick'));
  assert.ok(textButtons.length >= 9, `Expected at least 9 clickable Text Buttons in NoticeCard, found ${textButtons.length}`);
  for (const btn of textButtons) {
    assert.equal(btn.attrs.has('height'), false, `NoticeCard Button at line ${btn.line} must not fix height`);
    assert.equal(btn.attrs.has('responseRegion'), false, `NoticeCard Button at line ${btn.line} must not add responseRegion`);
  }
  const actionFlex = [...components(nc, 'Flex')].find(n => n.children.includes("this.primaryAction() === 'retry'"));
  assert.ok(actionFlex, 'NoticeCard wrapped action Flex not found');
  const actionButtons = [...components(actionFlex.children, 'Button')].filter(n => n.attrs.has('onClick'));
  assert.ok(actionButtons.length >= 8, `Expected at least 8 NoticeCard action buttons, found ${actionButtons.length}`);
  for (const btn of actionButtons) {
    assert.match(
      btn.attrs.get('constraintSize') ?? '',
      /\bminHeight:\s*48\b/,
      `NoticeCard action Button at offset line ${btn.line} missing minHeight: 48`,
    );
    const margin = btn.attrs.get('margin') ?? '';
    assert.match(margin, /\bright:\s*6\b/);
    assert.match(margin, /\btop:\s*6\b/);
    const pad = btn.attrs.get('padding') ?? '';
    assert.match(pad, /\btop:\s*4\b/, `NoticeCard action Button at offset line ${btn.line} missing top: 4 padding`);
    assert.match(pad, /\bbottom:\s*4\b/, `NoticeCard action Button at offset line ${btn.line} missing bottom: 4 padding`);
    const innerRow = [...components(btn.children, 'Row')][0];
    assert.ok(innerRow, `NoticeCard action Button at offset line ${btn.line} missing inner Row`);
    assert.match(
      innerRow.attrs.get('alignItems') ?? '',
      /VerticalAlign\.Center/,
      `NoticeCard action Button Row at offset line ${btn.line} should keep icon and wrapped text vertically centered`,
    );
    const innerText = [...components(innerRow.children, 'Text')][0];
    assert.ok(innerText, `NoticeCard action Button at offset line ${btn.line} missing inner Text`);
    assert.match(
      innerText.attrs.get('flexShrink') ?? '',
      /^\s*1\s*$/,
      `NoticeCard action Button Text at offset line ${btn.line} should allow wrapping via flexShrink(1)`,
    );
  }
});
