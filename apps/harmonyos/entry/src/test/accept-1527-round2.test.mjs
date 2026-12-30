import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const etsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main/ets');
const readEts = rel => readFileSync(path.join(etsRoot, rel), 'utf8');

test('L-01..L-07 wide split widths, single-pane Library/Computers and dock safety', () => {
  const nav = readEts('../../../../yuyu_kit/src/main/ets/model/ExternalNavigationPlan.ts');
  assert.match(nav, /sidebarWidthVp:\s*320/);
  const wide = readEts('yuyu/parity/YuyuWideLayout.ets');
  assert.match(wide, /this\.currentTab !== 0/);
  assert.match(wide, /this\.topInset \+ 8/);
  assert.match(wide, /this\.bottomInset \+ 8/);
  const tabs = readEts('yuyu/parity/YuyuShellTabs.ets');
  assert.match(tabs, /this\.currentTab !== 0/);
  assert.match(tabs, /dockMargin\(/);
  const ovShell = readEts('yuyu/parity/YuyuOverviewShell.ets');
  assert.match(ovShell, /MEDIUM_SPLIT_MIN_VP/);
  assert.match(ovShell, /WINDOW_WIDTH_KEY/);
  const need = readEts('yuyu/parity/YuyuNeedRoute.ets');
  assert.match(need, /minWidth:\s*320,\s*maxWidth:\s*380/);
  assert.match(need, /Divider\(\)\.vertical\(true\)/);
  const ovView = readEts('yuyu/parity/YuyuOverviewView.ets');
  assert.match(ovView, /maxWidth:\s*this\.isWide \? 420 : 720/);
});

test('L-05, V-09 & N-02 centered reading/form widths and full-window desk ground', () => {
  for (const [rel, width] of [
    ['yuyu/parity/YuyuOverviewDetailPage.ets', 640],
    ['components/UsageLimitsAccountPage.ets', 680],
    ['pages/BotChatPage.ets', 680],
    ['pages/SessionDetailPage.ets', 760],
    ['pages/NewSessionPage.ets', 760],
    ['yuyu/parity/YuyuNewSessionPage.ets', 760],
    ['pages/SettingsPage.ets', 760],
    ['pages/HostViewPage.ets', 760],
    ['pages/RemoteAccessPage.ets', 760],
    ['pages/NewRoutinePage.ets', 760],
    ['pages/ArchivedSessionsPage.ets', 760],
    ['pages/AccountPage.ets', 760],
    ['pages/SearchMarketplace.ets', 760],
  ]) {
    assert.ok(readEts(rel).includes(String(width)), `${rel} should constrain centered width to ${width}`);
  }
  for (const rel of [
    'yuyu/parity/YuyuProjectListPage.ets',
    'yuyu/parity/YuyuSearchPage.ets',
    'yuyu/parity/YuyuBotChatsPage.ets',
  ]) {
    assert.match(readEts(rel), /\.backgroundColor\(this\.palette\.desk\)/, `${rel} paints full desk ground`);
  }
});

test('V-02, V-07, V-08, N-01, N-04, N-05, N-06, N-09..N-20 visual & a11y guards', () => {
  // V-02 badges cap font scale at 1
  for (const rel of ['yuyu/parity/YuyuWaitCount.ets', 'pages/ProjectPage.ets', 'components/SessionHeader.ets']) {
    assert.match(readEts(rel), /\.maxFontScale\(1\)/);
  }
  // N-01 TaskScreen OwnTitle bounded inside title slot
  const task = readEts('pages/TaskScreen.ets');
  assert.match(task, /\.id\(TITLE\)[\s\S]{0,120}\.clip\(true\)/);
  // N-04 & N-05 RemoteAccessPage rank badge & computer name chevron
  const ra = readEts('pages/RemoteAccessPage.ets');
  assert.match(ra, /\.constraintSize\(\{\s*minWidth:\s*26\s*\}\)/);
  assert.match(ra, /this\.displayHostName\(\)\)[\s\S]{0,300}\.layoutWeight\(1\)/);
  // N-06 & N-18 HostViewPage uses AgentBubble icons (no colored dot) and wraps top card
  const hv = readEts('pages/HostViewPage.ets');
  assert.match(hv, /AgentBubble\(/);
  assert.doesNotMatch(hv, /\.width\(9\)\.height\(9\)\.borderRadius\(5\)/);
  // N-07 & N-08 left-aligned horizontal chip rails
  assert.match(readEts('yuyu/parity/YuyuComputersPage.ets'), /id\('computer-chips'\)[\s\S]{0,140}Alignment\.Start/);
  const market = readEts('pages/SearchMarketplace.ets');
  assert.match(market, /discoverMetaSuffix\(/);
  assert.match(market, /scrollable\(ScrollDirection\.Horizontal\)\s*\n\s*\.align\(Alignment\.Start\)/);
  // N-11 Balance uses SectionTitle
  const ula = readEts('components/UsageLimitsAccountPage.ets');
  assert.match(ula, /this\.SectionTitle\(usageLimitsText\(this\.language,\s*'Balance',\s*'余额'\)\)/);
  // N-12 Settings sign-in title allows 2 lines; V-07 value text ellipsizes
  const sp = readEts('pages/SettingsPage.ets');
  assert.match(sp, /youSignInTitle[\s\S]{0,220}\.maxLines\(2\)/);
  assert.match(sp, /Text\(this\.value\)[\s\S]{0,260}\.flexShrink\(1\)/);
  // N-13 ComposerBar & NewSessionComposer drop flexShrink gap on ModelChip
  assert.match(readEts('components/ComposerBar.ets'), /modelLineMaxWidth\(/);
  assert.match(readEts('components/NewSessionComposer.ets'), /modelLineMaxWidth\(/);
  // N-14 Filter pill right-edge fade on Overview & Artifacts
  assert.match(readEts('yuyu/parity/YuyuOverviewView.ets'), /FilterFade\(/);
  assert.match(readEts('pages/ArtifactsTabView.ets'), /linearGradient\(/);
  // N-15 YuyuHomeCards omits empty Text before wrapped tag pill
  assert.match(readEts('yuyu/parity/YuyuHomeCards.ets'), /!this\.separateWaitingAction\(\)\s*\|\|\s*!!this\.data\.detail/);
  // N-19 bottomInset moved inside scrollable content
  assert.doesNotMatch(readEts('yuyu/parity/YuyuUsagePage.ets'), /\.padding\(\{\s*top:\s*this\.topInset,\s*bottom:\s*this\.bottomInset\s*\}\)/);
  assert.doesNotMatch(readEts('yuyu/parity/YuyuComputersPage.ets'), /\.padding\(\{\s*top:\s*this\.topInset,\s*bottom:\s*this\.bottomInset\s*\}\)/);
  assert.doesNotMatch(readEts('yuyu/parity/YuyuYouPage.ets'), /\.padding\(\{\s*top:\s*this\.topInset,\s*bottom:\s*this\.bottomInset\s*\}\)/);
  // N-20 WelcomeView greeting bubble does not scale
  assert.match(readEts('pages/WelcomeView.ets'), /onbGreeting[\s\S]{0,160}\.maxFontScale\(1\)/);
});

test('Round 3 polish: keepClock, Head baseline, HostView top card, Welcome tiles, NewSession fade, Usage tiles', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const routineMod = load('yuyu/parity/YuyuRoutineCardPage.ets', {});
  const { keepClock } = routineMod;
  assert.equal(keepClock('上午 9:30'), '上\u2060午\u00A09\u2060:\u20603\u20600');
  assert.equal(keepClock('上午4:46'), '上\u2060午\u20604\u2060:\u20604\u20606');
  assert.equal(keepClock('9:30 AM'), '9\u2060:\u20603\u20600\u00A0A\u2060M');
  assert.equal(keepClock('21:30'), '2\u20601\u2060:\u20603\u20600');
  assert.equal(
    keepClock('22 小时后 · 每个工作日 上午9:30'),
    '22 小时后 · 每个工作日 上\u2060午\u20609\u2060:\u20603\u20600',
  );
  assert.equal(
    keepClock('In 22 h · Weekdays at 9:30 AM'),
    'In 22 h · Weekdays at 9\u2060:\u20603\u20600\u00A0A\u2060M',
  );
  assert.equal(keepClock('No upcoming runs'), 'No upcoming runs');

  // YuyuRoutineCardPage Head() uses one Text with two Spans for baseline alignment + plain accessibilityText
  const rcp = readEts('yuyu/parity/YuyuRoutineCardPage.ets');
  assert.match(rcp, /Span\(keepClock\(zoneClock\(/);
  assert.match(rcp, /\.accessibilityText\(this\.when\(this\.next\(\),\s*false\)\)/);
  assert.match(rcp, /Text\(keepClock\(this\.subtitle\(\)\)\)[\s\S]{0,120}\.accessibilityText\(this\.subtitle\(\)\)/);
  // scheduleLine and zoneClock remain untouched in YuyuRoutineTimeSheet.ets
  const rts = readEts('yuyu/parity/YuyuRoutineTimeSheet.ets');
  assert.doesNotMatch(rts, /\\u2060|\\u00A0|keepClock/);

  // HostViewPage top card avoids FlexWrap+flexGrow two-pass height inflation
  const hv = readEts('pages/HostViewPage.ets');
  assert.match(hv, /stackHeaderButton\(\)/);
  assert.match(hv, /this\.HostHeaderIdentity\(\)/);
  assert.match(hv, /this\.HostRenameButton\(\)/);

  // WelcomeView AgentTile computes tilePosition reactively and Codex sits above the greeting bubble
  const wv = readEts('pages/WelcomeView.ets');
  assert.match(wv, /private AgentTile\(index: number\)/);
  assert.match(wv, /\.position\(this\.tilePosition\(index,\s*this\.welcomeStageHeight\(\)\)\)/);
  assert.match(wv, /case 1:\s*\n\s*return \{ x: w - padX - TILE_SIZE, y: Math\.round\(h \* 0\.14\) \}/);

  // YuyuNewSessionPage horizontal chip rail fades smoothly on the right edge
  const nsp = readEts('yuyu/parity/YuyuNewSessionPage.ets');
  assert.match(nsp, /ChoiceFade\(\)/);
  assert.match(nsp, /\.overlay\(this\.ChoiceFade\(\),\s*\{\s*align:\s*Alignment\.End\s*\}\)/);

  // YuyuUsagePage equalizes side-by-side summary tile heights
  const up = readEts('yuyu/parity/YuyuUsagePage.ets');
  assert.match(up, /tileMinHeight\(\)/);
  assert.match(up, /recordTileHeight\(stats/);
});

test('Review cleanup: SearchMarketplace SpaceSegmentBar preserves 36/32 height and grows pill with text', () => {
  const sm = readEts('pages/SearchMarketplace.ets');
  const start = sm.indexOf('private SpaceSegmentBar()');
  assert.ok(start >= 0);
  const end = sm.indexOf('// MARK: - Discover Space', start);
  const block = sm.slice(start, end > start ? end : start + 4000);
  assert.match(block, /\.height\(this\.segPillHeightVp\)/);
  assert.match(block, /\.constraintSize\(\{\s*minHeight:\s*32\s*\}\)/);
  assert.match(block, /\.responseRegion\(minTouchRegion\(32\)\)/);
  assert.match(block, /\.constraintSize\(\{\s*minHeight:\s*36\s*\}\)/);
  assert.doesNotMatch(block, /\.height\(38\)/);
  assert.doesNotMatch(block, /\.height\(36\)/);
});

test('Review cleanup: SettingsPage centers all scrolled subpages at 760 vp on wide screens', () => {
  const sp = readEts('pages/SettingsPage.ets');
  const start = sp.indexOf("else if (this.effectiveSubPage() === 'connection')");
  assert.ok(start >= 0);
  const end = sp.indexOf('if (this.editingDeviceName)', start);
  assert.ok(end > start);
  const block = sp.slice(start, end);
  const matches = block.match(/\.constraintSize\(\{\s*maxWidth:\s*760\s*\}\)/g) ?? [];
  assert.equal(matches.length, 2, 'Both connection and general subpage Scroll columns should cap width at 760');
});

test('Review cleanup: BotChat switcher groups a11y and RequestDock/RequestSheet/TaskDock hide decorative icons', () => {
  const bot = readEts('pages/BotChatPage.ets');
  assert.match(bot, /accessibilityGroup\(true\)\s*\n\s*\.accessibilityText\(botV2Strings\(this\.lang\(\)\)\.allChats\)/);
  assert.match(bot, /icon:\s*'chevron-down',\s*iconSize:\s*11,\s*tint:\s*this\.palette\.ink3\s*\}\)\s*\n\s*\.accessibilityLevel\('no-hide-descendants'\)/);
  for (const [rel, icons] of [
    ['components/RequestDock.ets', ['chevron-up', 'chevron-left', 'chevron-right']],
    ['components/RequestSheet.ets', ['chevron-left', 'chevron-right', 'close']],
    ['components/TaskDock.ets', ['chevron-left', 'chevron-right']],
  ]) {
    const src = readEts(rel);
    for (const icon of icons) {
      assert.match(
        src,
        new RegExp(`'${icon}'[^;]*\\.accessibilityLevel\\('no-hide-descendants'\\)`),
        `${rel} icon '${icon}' should hide descendants from screen reader`,
      );
    }
  }
});

test('Review cleanup: ModelMenuCard uses localized clear string instead of CJK regex', () => {
  const mm = readEts('components/ModelMenuCard.ets');
  assert.doesNotMatch(mm, /\\u4e00-\\u9fff/);
  assert.match(mm, /\.accessibilityText\(this\.clearLabel\)/);
  assert.match(mm, /clearLabel:\s*this\.strings\.clear/);
  const nsc = readEts('components/NewSessionComposer.ets');
  assert.match(nsc, /clear:\s*this\.strings\.storageClear/);
});

test('Narrow 320vp large-text layout: dynamic ModeChip cap and zero hit-target overlap on wrapped controls', () => {
  // ComposerBar and NewSessionComposer compute ModeChip maxWidth from remaining controls-row width
  // so ModelChip keeps >= 86vp on 320vp screens with stop/workflow buttons, while speaking full mode labels.
  for (const rel of ['components/ComposerBar.ets', 'components/NewSessionComposer.ets']) {
    const src = readEts(rel);
    assert.match(src, /const MODEL_SLOT_MIN_VP:\s*number\s*=\s*86;/, `${rel} should reserve >= 86vp for ModelChip`);
    assert.match(src, /private modeTextMaxWidth\(\):\s*number/, `${rel} should compute mode label maxWidth dynamically`);
    assert.match(src, /this\.controlsWide\s*=\s*next\.width/, `${rel} should measure controls row width via onSizeChange`);
    assert.match(src, /\.constraintSize\(\{\s*maxWidth:\s*this\.modeTextMaxWidth\(\)\s*\}\)/, `${rel} ModeChip should bind dynamic maxWidth`);
    assert.doesNotMatch(src, /this\.trayWide >= 460 \? 180 : 1(?:26|32)/, `${rel} should drop static narrow-tier ModeChip caps`);
    assert.doesNotMatch(src, /MODE_LABEL_FALLBACK_VP/, `${rel} should estimate first-frame row width instead of static fallback`);
    assert.match(src, /@StorageProp\(WINDOW_WIDTH_KEY\)\s+windowWidthVp:\s*number\s*=\s*390;/, `${rel} should subscribe to WINDOW_WIDTH_KEY`);
    assert.match(src, /private modeChipSpoken\(\):\s*string/, `${rel} should expose full mode spoken label`);
    const modeBlock = src.slice(src.indexOf('private ModeChip()'), src.indexOf('private modelLineMaxWidth()'));
    assert.match(modeBlock, /\.textOverflow\(\{\s*overflow:\s*TextOverflow\.Ellipsis\s*\}\)/);
    assert.match(modeBlock, /\.accessibilityGroup\(true\)/);
    assert.match(modeBlock, /\.accessibilityText\(this\.modeChipSpoken\(\)\)/);
  }

  // SessionDetailPage startup failure wrapped buttons: minTouchRegion(38) expands +/-5vp vertically,
  // so first button bottom margin + second button top margin must be >= 10vp to avoid overlap.
  const sdp = readEts('pages/SessionDetailPage.ets');
  const startupStart = sdp.indexOf("this.botWorkFailureState()?.kind === 'startup' && this.switchAgentChoices().targets.length > 0");
  assert.ok(startupStart >= 0, 'SessionDetailPage startup failure card not found');
  const startupBlock = sdp.slice(startupStart, startupStart + 2400);
  const margins = [...startupBlock.matchAll(/\.responseRegion\(minTouchRegion\(38\)\)\s*\n\s*\.margin\(\{([^}]*)\}\)/g)]
    .map(m => ({
      top: Number((m[1].match(/\btop:\s*(\d+)/) ?? [])[1] ?? 0),
      bottom: Number((m[1].match(/\bbottom:\s*(\d+)/) ?? [])[1] ?? 0),
    }));
  assert.equal(margins.length, 2, 'Both wrapped startup failure buttons should specify margins after minTouchRegion(38)');
  assert.ok(
    margins[0].bottom + margins[1].top >= 10,
    `Wrapped startup failure buttons gap (first bottom ${margins[0].bottom}vp + second top ${margins[1].top}vp) must be >= 10vp`,
  );

  // ArchivedSessionsPage filter rail: search box bottom margin + filter Scroll top margin >= 0
  // so minTouchRegion(30) (9vp upward expansion inside top: 9 padding) does not invade the search box.
  const asp = readEts('pages/ArchivedSessionsPage.ets');
  const searchEnd = asp.indexOf('// Horizontal Project & Agent filter chips');
  assert.ok(searchEnd > 0);
  const searchBlock = asp.slice(searchEnd - 400, searchEnd);
  const searchBottomMatch = searchBlock.match(/\.margin\(\{[^}]*bottom:\s*(\d+)\s*\}\)/);
  assert.ok(searchBottomMatch, 'ArchivedSessionsPage search box bottom margin not found');
  const filterEnd = asp.indexOf('// Archived sessions list', searchEnd);
  const filterBlock = asp.slice(searchEnd, filterEnd > searchEnd ? filterEnd : searchEnd + 4000);
  const innerTopMatch = filterBlock.match(/\.padding\(\{[^}]*top:\s*(\d+)[^}]*\}\);\s*\n\s*\}\s*\n\s*\.margin\(\{\s*top:\s*(-?\d+)/);
  assert.ok(innerTopMatch, 'ArchivedSessionsPage filter Scroll negative top margin not found');
  const searchBottom = Number(searchBottomMatch[1]);
  const innerTop = Number(innerTopMatch[1]);
  const scrollTopMargin = Number(innerTopMatch[2]);
  assert.ok(innerTop >= 9, `Filter row top padding (${innerTop}vp) must cover minTouchRegion(30) 9vp upward pad`);
  assert.ok(
    searchBottom + scrollTopMargin >= 0,
    `ArchivedSessionsPage filter Scroll margin top (${scrollTopMargin}) invades search box bottom margin (${searchBottom})`,
  );
});
