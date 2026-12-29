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
  assert.match(sp, /Text\(this\.value\)[\s\S]{0,260}TextOverflow\.Ellipsis/);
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
