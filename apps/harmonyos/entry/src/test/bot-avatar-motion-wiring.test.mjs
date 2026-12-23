// Wiring regression tests for HarmonyOS Bot avatar Phase 2 motion and touch reactions.
// Verifies system reduce-motion observation in EntryAbility, compositor-only animations and
// non-blocking touch hooks in BotAvatarView, and listItem / interactive call-site flags.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ETS = path.resolve(HERE, '../main/ets');

function readEts(relPath) {
  return fs.readFileSync(path.join(ETS, relPath), 'utf8');
}

test('EntryAbility tracks system animation-reduce accessibility state and unsubscribes on destroy', () => {
  const src = readEts('entryability/EntryAbility.ets');
  assert.match(src, /import\s+\{\s*accessibility\s*\}\s+from\s+'@kit\.AccessibilityKit'/);
  assert.match(src, /export\s+const\s+SYSTEM_REDUCE_MOTION_KEY\s*=/);
  assert.match(src, /accessibility\.isAnimationReduceEnabledSync\(\)/);
  assert.match(src, /accessibility\.onAnimationReduceStateChange\(this\.onAnimationReduceChange\)/);
  assert.match(src, /accessibility\.offAnimationReduceStateChange\(this\.onAnimationReduceChange\)/);
});

test('BotAvatarView wires AvatarMotionController, system reduce-motion, custom curves, and non-blocking touch', () => {
  const src = readEts('components/BotAvatarView.ets');
  assert.match(src, /SYSTEM_REDUCE_MOTION_KEY/);
  assert.match(src, /AvatarMotionController/);
  assert.match(src, /curves\.cubicBezierCurve\(/);
  assert.match(src, /keyframeAnimateTo\(/);
  assert.match(src, /iterations:\s*-1,\s*\n\s*playMode:\s*PlayMode\.Alternate/);
  assert.match(src, /loopInitialDelayMs\(/);
  assert.match(src, /paintGeoDizzyMouth\(/);
  assert.match(src, /doubleBlinkEyeScaleY\(/);
  assert.match(src, /singleBlinkEyeScaleY\(/);
  assert.match(src, /onSingleBlink:/);
  assert.match(src, /easeOutCubic\(/);
  assert.match(src, /shouldIgnoreAvatarTouchDown\(/);
  // Touch overlay is conditional on interactive, passes events through, and never calls stopPropagation.
  assert.match(src, /if\s*\(this\.interactive\)\s*\{[\s\S]*?HitTestMode\.Transparent[\s\S]*?\.onTouch\(/);
  assert.doesNotMatch(src, /stopPropagation\s*\(/);
  // Decorative canvases and particle overlay stay excluded from accessibility focus.
  assert.match(src, /\.accessibilityLevel\('no'\)/);
});

test('list avatars mark listItem without interactive so clicks stay intact and idle rows stay static', () => {
  for (const rel of [
    'components/HomeBotsStrip.ets',
    'components/BotCompactRow.ets',
    'components/ProjectBotsAtWorkSheet.ets',
  ]) {
    const src = readEts(rel);
    assert.match(src, /listItem:\s*true/, `${rel} should pass listItem: true`);
    assert.doesNotMatch(src, /interactive:\s*true/, `${rel} must not intercept list taps`);
  }
  const strip = readEts('components/HomeBotsStrip.ets');
  assert.match(strip, /ownerTab:\s*0/, 'HomeBotsStrip should pause off-tab');
  // 30 vp chat nav avatar plays one staggered cycle like a list rather than looping beside the title.
  const chat = readEts('pages/BotChatPage.ets');
  assert.match(chat, /avatarSize:\s*30,[\s\S]*?listItem:\s*true/);
  // BotAVProfileHeader leaves top headroom inside BotPage's List so floating hearts are not clipped.
  const header = readEts('components/BotAVComponents.ets');
  assert.match(header, /top:\s*this\.compact\s*\?\s*16\s*:\s*20/);
});

test('hero Bot avatars enable interactive touch reactions', () => {
  for (const rel of [
    'components/BotAVComponents.ets',
    'pages/BotChatPage.ets',
    'components/BotWorkbenchSheet.ets',
    'components/BotQuickDispatchSheet.ets',
    'pages/BotsTabView.ets',
  ]) {
    const src = readEts(rel);
    assert.match(src, /interactive:\s*true/, `${rel} should enable interactive hero avatar`);
  }
});

test('BotAvatarView shows corner marks on geometric monsters at 32 vp and above', () => {
  const src = readEts('components/BotAvatarView.ets');
  assert.match(src, /botAvatarShowsCornerMark\(/);
  assert.match(
    src,
    /private\s+marksSize\(\):\s*boolean\s*\{\s*return\s+this\.showMarks\s*&&\s*botAvatarShowsCornerMark\(this\.figureSet,\s*this\.sizeVp\(\),\s*this\.quiet\);\s*\}/,
  );
  assert.match(
    src,
    /showMarks:\s*botAvatarShowsCornerMark\(botAvatarDrawnSet\(this\.avatar\),\s*this\.avatarSize,\s*this\.quiet\)/,
  );
  assert.doesNotMatch(src, /avatarSize\s*<=\s*30/);
});
