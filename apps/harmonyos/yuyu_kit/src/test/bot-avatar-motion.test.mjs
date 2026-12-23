import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AVATAR_CONFETTI_DELAY_MS,
  AVATAR_DIZZY_MOOD_MS,
  AVATAR_DOUBLE_BLINK_MS,
  AVATAR_FLING_GUARD_MS,
  AVATAR_HEART_BEAT_MS,
  AVATAR_HEART_COLOR,
  AVATAR_HOLD_PET_MS,
  AVATAR_IDLE_BLINK_PERIOD_MS,
  AVATAR_IDLE_MAX_MS,
  AVATAR_IDLE_MIN_MS,
  AVATAR_SINGLE_BLINK_MS,
  AVATAR_SURPRISED_MOOD_MS,
  AVATAR_TRIPLE_TAP_WINDOW_MS,
  AvatarMotionController,
  avatarPersonality,
  blobFaceForPreset,
  botAvatarShowsCornerMark,
  buildAvatarMovePlan,
  buildAvatarParticles,
  buildAvatarPetPulsePlan,
  createAvatarPress,
  doubleBlinkEyeScaleY,
  easeOutCubic,
  figureStateForMood,
  geoDizzyMouthForPreset,
  geoEyesForPreset,
  geoPupilShift,
  idleBehaviorsForState,
  isGeoOpenEyeLayer,
  loopInitialDelayMs,
  nextIdleBehaviorDelayMs,
  resolveAvatarMotionCapabilities,
  shouldIgnoreAvatarTouchDown,
  singleBlinkEyeScaleY,
  transitionMoveForState,
} from '../main/ets/yuyu/BotAvatarMotion.ts';
import { BotFigureLibrary } from '../main/ets/yuyu/YuyuMonsters.ts';
import { BOT_AVATAR_PRESETS } from '../main/ets/model/BotModels.ts';

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  const timers = {
    setTimeout(run, ms) {
      const id = nextId++;
      tasks.set(id, { at: now + ms, every: 0, run });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    setInterval(run, ms) {
      const id = nextId++;
      tasks.set(id, { at: now + ms, every: ms, run });
      return id;
    },
    clearInterval(id) {
      tasks.delete(id);
    },
  };
  const advance = (ms) => {
    const until = now + ms;
    for (;;) {
      let earliest = null;
      for (const entry of tasks.entries()) {
        if (entry[1].at <= until && (earliest === null || entry[1].at < earliest[1].at)) {
          earliest = entry;
        }
      }
      if (earliest === null) break;
      const [id, task] = earliest;
      now = task.at;
      if (task.every > 0) task.at += task.every;
      else tasks.delete(id);
      task.run();
    }
    now = until;
  };
  return { timers, advance, now: () => now, pending: () => tasks.size };
}

test('resolveAvatarMotionCapabilities enforces size thresholds, list restraint, visibility, and reduceMotion', () => {
  const base = {
    sizeVp: 64,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: true,
    reduceMotion: false,
    visible: true,
  };

  // Hero avatar at 64 vp gets full motion, infinite loop, 5.2s blink, idle antics, particles, and interaction.
  assert.deepEqual(resolveAvatarMotionCapabilities(base), {
    live: true,
    loop: 'geo-breathe',
    loopRepeat: 'infinite',
    allowsTransitions: true,
    allowsPeriodicBlink: true,
    allowsIdleBehaviors: true,
    allowsParticles: true,
    allowsInteraction: true,
  });

  // Periodic 5.2s idle blink runs on idle hero avatars from 20 vp up, but never in lists or non-idle states.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 20 }).allowsPeriodicBlink, true);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 19 }).allowsPeriodicBlink, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true }).allowsPeriodicBlink, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'working' }).allowsPeriodicBlink, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'needs' }).allowsPeriodicBlink, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'paused' }).allowsPeriodicBlink, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'done' }).allowsPeriodicBlink, false);

  // 38 vp enables idle antics; 37 vp disables idle antics while keeping particles from 32 vp up.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 38 }).allowsIdleBehaviors, true);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 37 }).allowsIdleBehaviors, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 32 }).allowsParticles, true);

  // Below 32 vp forbids confetti and hearts (matching desktop and iOS).
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 31 }).allowsParticles, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 30 }).allowsParticles, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 28 }).allowsParticles, false);
  assert.equal(buildAvatarParticles('confetti', 31, 1).length, 0);
  assert.equal(buildAvatarParticles('heart', 30, 1).length, 0);
  assert.equal(buildAvatarParticles('confetti', 32, 1).length, 16);
  assert.equal(buildAvatarParticles('heart', 32, 1).length, 3);

  // Below 20 vp everything stays static.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, sizeVp: 19 }).live, false);

  // Needs-you and paused disable idle antics even at 64 vp.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'needs' }).allowsIdleBehaviors, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, state: 'paused' }).allowsIdleBehaviors, false);
  assert.deepEqual(idleBehaviorsForState('needs'), []);
  assert.deepEqual(idleBehaviorsForState('paused'), []);

  // List avatars play one staggered loop cycle when working/needing attention, play one-shot
  // state entrances (including done/idle without confetti), and disable idle antics and touches.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'idle' }).loop, '');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'idle' }).loopRepeat, 'none');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'idle' }).allowsTransitions, true);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'paused' }).loop, '');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'done' }).loop, '');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'done' }).allowsTransitions, true);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'done' }).allowsParticles, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'working' }).loop, 'geo-bob');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'working' }).loopRepeat, 'once');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'needs' }).loop, 'geo-ask');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'needs' }).loopRepeat, 'once');
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'working' }).allowsIdleBehaviors, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'working' }).allowsParticles, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, listItem: true, state: 'working' }).allowsInteraction, false);

  // Quiet surfaces disable every animation layer.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, quiet: true }).live, false);

  // Hidden/offscreen or reduced motion turns all motion off cleanly.
  assert.equal(resolveAvatarMotionCapabilities({ ...base, visible: false }).live, false);
  assert.equal(resolveAvatarMotionCapabilities({ ...base, reduceMotion: true }).live, false);
});

test('personalities and move plans differentiate geometric springy vs plush soft curves and done flip', () => {
  const geo = avatarPersonality('geo');
  const blob = avatarPersonality('blob');
  assert.equal(geo.squash, 0.1);
  assert.equal(blob.squash, 0.17);
  assert.ok(blob.durationScale > geo.durationScale);
  assert.notDeepEqual(geo.curve, blob.curve);

  const geoDone = buildAvatarMovePlan('enter-done', 'geo');
  const blobDone = buildAvatarMovePlan('enter-done', 'blob');
  assert.ok(geoDone && blobDone);
  assert.equal(geoDone.resetRotationOnFinish, false);
  assert.equal(blobDone.resetRotationOnFinish, true);
  assert.equal(blobDone.keyframes[1].rotateDeg, -180);
  assert.equal(blobDone.keyframes[2].rotateDeg, -360);
  assert.ok(blobDone.totalDurationMs > geoDone.totalDurationMs);

  // Every state transition maps to its dedicated entrance move.
  assert.equal(transitionMoveForState('idle', 'working'), 'enter-working');
  assert.equal(transitionMoveForState('working', 'needs'), 'enter-needs');
  assert.equal(transitionMoveForState('idle', 'paused'), 'enter-paused');
  assert.equal(transitionMoveForState('working', 'done'), 'enter-done');
  assert.equal(transitionMoveForState('done', 'idle'), 'enter-idle');
  assert.equal(transitionMoveForState('idle', 'idle'), null);

  // Pet pulse scales more softly on blob than geo.
  const geoPet = buildAvatarPetPulsePlan('geo');
  const blobPet = buildAvatarPetPulsePlan('blob');
  assert.ok(blobPet.scaleX > geoPet.scaleX);
  assert.ok(blobPet.halfDurationMs > geoPet.halfDurationMs);

  // Idle delay stays strictly within 2600..7200 ms (matching desktop and iOS).
  assert.equal(AVATAR_IDLE_MIN_MS, 2600);
  assert.equal(AVATAR_IDLE_MAX_MS, 7200);
  assert.equal(nextIdleBehaviorDelayMs(0), AVATAR_IDLE_MIN_MS);
  assert.equal(nextIdleBehaviorDelayMs(1), AVATAR_IDLE_MAX_MS);

  // Staggered phase delays desynchronize list loops launched together.
  assert.ok(loopInitialDelayMs('geo-bob', 0.5) > 0);
  assert.ok(loopInitialDelayMs('blob-bob', 0.5) > 0);
  assert.ok(loopInitialDelayMs('geo-ask', 0.5) > 0);
  assert.equal(loopInitialDelayMs('', 0.5), 0);

  // Smooth eye interpolation curves: ease-out gaze glide, 364 ms periodic single blink, and 600 ms double blink.
  assert.equal(AVATAR_HEART_COLOR, '#FF8FA3');
  assert.equal(AVATAR_IDLE_BLINK_PERIOD_MS, 5200);
  assert.equal(AVATAR_SINGLE_BLINK_MS, 364);
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.5);
  assert.equal(singleBlinkEyeScaleY(0), 1);
  assert.ok(Math.abs(singleBlinkEyeScaleY(AVATAR_SINGLE_BLINK_MS * (3 / 7)) - 0.08) < 1e-6);
  assert.equal(singleBlinkEyeScaleY(AVATAR_SINGLE_BLINK_MS), 1);
  assert.equal(doubleBlinkEyeScaleY(0), 1);
  assert.ok(Math.abs(doubleBlinkEyeScaleY(AVATAR_DOUBLE_BLINK_MS * 0.2) - 0.08) < 1e-6);
  assert.ok(Math.abs(doubleBlinkEyeScaleY(AVATAR_DOUBLE_BLINK_MS * 0.4) - 1) < 1e-6);
  assert.ok(Math.abs(doubleBlinkEyeScaleY(AVATAR_DOUBLE_BLINK_MS * 0.6) - 0.08) < 1e-6);
  assert.equal(doubleBlinkEyeScaleY(AVATAR_DOUBLE_BLINK_MS * 0.8), 1);
  assert.equal(doubleBlinkEyeScaleY(AVATAR_DOUBLE_BLINK_MS), 1);

  // Scroll-fling guard suppresses touch-down immediately after the avatar shifts on screen.
  assert.equal(shouldIgnoreAvatarTouchDown(1000, 0), false);
  assert.equal(shouldIgnoreAvatarTouchDown(1050, 1000), true);
  assert.equal(shouldIgnoreAvatarTouchDown(1000 + AVATAR_FLING_GUARD_MS, 1000), false);
});

test('createAvatarPress matches desktop press.ts multi-finger, quiet-cutoff, and early-release rules', () => {
  let quiet = false;
  const clk = fakeClock();
  const seen = { pets: 0, beats: 0, ends: 0 };
  const press = createAvatarPress(
    {
      pet: () => seen.pets++,
      beat: () => seen.beats++,
      end: () => seen.ends++,
    },
    clk.timers,
    () => quiet,
  );

  // Two fingers pressing sequentially leave no orphan interval after release.
  press.down(true);
  clk.advance(AVATAR_HOLD_PET_MS + 20);
  assert.deepEqual(seen, { pets: 1, beats: 1, ends: 0 });
  press.down(true);
  clk.advance(AVATAR_HOLD_PET_MS + 20);
  assert.equal(press.up(), true);
  assert.equal(press.up(), false);
  const beats = seen.beats;
  clk.advance(AVATAR_HEART_BEAT_MS * 5);
  assert.equal(seen.beats, beats);
  assert.equal(seen.pets, 1);
  assert.equal(clk.pending(), 0);

  // Going quiet mid-pet stops heart beats immediately; later up() still reports long press.
  seen.pets = 0;
  seen.beats = 0;
  seen.ends = 0;
  press.down(true);
  clk.advance(AVATAR_HOLD_PET_MS + AVATAR_HEART_BEAT_MS + 20);
  assert.equal(seen.beats, 2);
  quiet = true;
  clk.advance(AVATAR_HEART_BEAT_MS * 3);
  assert.deepEqual(seen, { pets: 1, beats: 2, ends: 1 });
  assert.equal(press.petting, false);
  assert.equal(clk.pending(), 0);
  assert.equal(press.up(), true);

  // Early release before HOLD_MS is not a pet.
  quiet = false;
  press.down(true);
  clk.advance(AVATAR_HOLD_PET_MS - 80);
  assert.equal(press.up(), false);
  assert.equal(clk.pending(), 0);
});

test('AvatarMotionController handles tap, triple-tap within 900ms, long-press pet, interruption, and idle antics', () => {
  const clk = fakeClock();
  const events = [];
  let rngSeq = 0;
  // Deterministic sequence: idle delay, behavior index (blink = index 3 of 7 -> 0.5), etc.
  const rngValues = [0.0, 0.5, 0.0, 0.99];
  const controller = new AvatarMotionController(
    {
      sizeVp: 64,
      state: 'idle',
      set: 'geo',
      quiet: false,
      listItem: false,
      interactive: true,
      reduceMotion: false,
      visible: true,
    },
    {
      onMove: (move, token) => events.push(['move', move, token]),
      onStopMove: () => events.push(['stop']),
      onMood: (mood) => events.push(['mood', mood]),
      onBurst: (kind) => events.push(['burst', kind]),
      onGaze: (gx, gy) => events.push(['gaze', gx, gy]),
      onBlink: (closed) => events.push(['blink', closed]),
    },
    clk.timers,
    () => rngValues[rngSeq++ % rngValues.length],
  );

  // Single tap triggers poke + surprised mood (520 ms).
  controller.tap(100);
  assert.equal(controller.currentMove, 'poke');
  assert.equal(controller.mood, 'surprised');
  clk.advance(AVATAR_SURPRISED_MOOD_MS + 10);
  assert.equal(controller.mood, null);

  // Three quick taps within 900 ms interrupt poke immediately with dizzy + 1500 ms spiral mood.
  events.length = 0;
  controller.tap(2000);
  controller.tap(2300);
  controller.tap(2600);
  assert.equal(controller.currentMove, 'dizzy');
  assert.equal(controller.mood, 'dizzy');
  const moves = events.filter((e) => e[0] === 'move').map((e) => e[1]);
  assert.deepEqual(moves, ['poke', 'poke', 'dizzy']);
  // Two taps spaced > 900 ms apart do not combine with a stale tap.
  clk.advance(AVATAR_DIZZY_MOOD_MS + 10);
  assert.equal(controller.mood, null);
  controller.tap(5000);
  controller.tap(5200);
  controller.tap(5000 + AVATAR_TRIPLE_TAP_WINDOW_MS + 50);
  assert.equal(controller.currentMove, 'poke');

  // Long press pets with happy mood + hearts, and release stops immediately without triggering a tap.
  events.length = 0;
  controller.pressDown();
  clk.advance(AVATAR_HOLD_PET_MS + 10);
  assert.equal(controller.isPetting, true);
  assert.equal(controller.mood, 'happy');
  assert.equal(controller.currentMove, 'pet');
  assert.ok(events.some((e) => e[0] === 'burst' && e[1] === 'heart'));
  const wasLong = controller.pressUp(7000, false);
  assert.equal(wasLong, true);
  assert.equal(controller.isPetting, false);
  assert.equal(controller.mood, null);
  assert.equal(controller.currentMove, null);

  // Dragging past slop cancels tap so scrolling does not poke the avatar.
  events.length = 0;
  controller.pressDown();
  controller.pressCancel();
  assert.equal(controller.pressUp(7500, true), false);
  assert.equal(events.length, 0);

  // Two taps followed by a long-press pet reset the tap buffer so the next single tap does not trigger dizzy.
  controller.tap(8000);
  controller.tap(8200);
  controller.pressDown();
  clk.advance(AVATAR_HOLD_PET_MS + 10);
  assert.equal(controller.isPetting, true);
  assert.equal(controller.pressUp(8800, false), true);
  controller.tap(8850);
  assert.equal(controller.currentMove, 'poke');
  assert.equal(controller.mood, 'surprised');

  // State change to done plays enter-done and bursts confetti at +160 ms.
  events.length = 0;
  controller.updatePolicy({
    sizeVp: 64,
    state: 'done',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: true,
    reduceMotion: false,
    visible: true,
  });
  assert.equal(controller.currentMove, 'enter-done');
  clk.advance(AVATAR_CONFETTI_DELAY_MS + 10);
  assert.ok(events.some((e) => e[0] === 'burst' && e[1] === 'confetti'));

  // Turning on reduced motion stops everything and clears all pending timers.
  controller.pressDown();
  clk.advance(AVATAR_HOLD_PET_MS + 10);
  assert.equal(controller.isPetting, true);
  controller.updatePolicy({
    sizeVp: 64,
    state: 'done',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: true,
    reduceMotion: true,
    visible: true,
  });
  assert.equal(controller.isPetting, false);
  assert.equal(controller.mood, null);
  assert.equal(controller.currentMove, null);
  assert.equal(clk.pending(), 0);

  controller.dispose();
});

test('idle behaviors fire every 2.6-7.2s at >= 38 vp when idle and stop when hidden', () => {
  const clk = fakeClock();
  const blinks = [];
  let step = 0;
  // rng 0 -> 2600 ms delay; 0.5 -> index 3 ('blink') out of 7 idle behaviors.
  const seq = [0.0, 0.5, 0.0, 0.5];
  const controller = new AvatarMotionController(
    {
      sizeVp: 44,
      state: 'idle',
      set: 'geo',
      quiet: false,
      listItem: false,
      interactive: false,
      reduceMotion: false,
      visible: true,
    },
    {
      onMove: () => {},
      onStopMove: () => {},
      onMood: () => {},
      onBurst: () => {},
      onGaze: () => {},
      onBlink: (active) => blinks.push(active),
    },
    clk.timers,
    () => seq[step++ % seq.length],
  );

  clk.advance(AVATAR_IDLE_MIN_MS - 50);
  assert.equal(blinks.length, 0);
  clk.advance(AVATAR_DOUBLE_BLINK_MS + 100);
  // Smooth double-blink lifecycle starts (true) and finishes at 600 ms (false).
  assert.deepEqual(blinks, [true, false]);

  // Hiding clears the idle timer completely.
  controller.updatePolicy({
    sizeVp: 44,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: false,
    reduceMotion: false,
    visible: false,
  });
  assert.equal(clk.pending(), 0);
  controller.dispose();
});

test('listItem plays done and idle entrances without confetti, and shrinking below 38 vp clears idle eye aux', () => {
  const clk = fakeClock();
  const events = [];
  const listCtrl = new AvatarMotionController(
    {
      sizeVp: 44,
      state: 'idle',
      set: 'geo',
      quiet: false,
      listItem: true,
      interactive: false,
      reduceMotion: false,
      visible: true,
    },
    {
      onMove: (move) => events.push(['move', move]),
      onStopMove: () => events.push(['stop']),
      onMood: () => {},
      onBurst: (kind) => events.push(['burst', kind]),
      onGaze: () => {},
      onBlink: () => {},
    },
    clk.timers,
    () => 0.5,
  );
  // Entering working in a list plays enter-working and requests a single staggered loop cycle.
  const workCaps = listCtrl.updatePolicy({
    sizeVp: 44,
    state: 'working',
    set: 'geo',
    quiet: false,
    listItem: true,
    interactive: false,
    reduceMotion: false,
    visible: true,
  });
  assert.equal(listCtrl.currentMove, 'enter-working');
  assert.equal(workCaps.loopRepeat, 'once');

  // Finishing work in a list plays enter-done once with no confetti and no ongoing loop.
  events.length = 0;
  const doneCaps = listCtrl.updatePolicy({
    sizeVp: 44,
    state: 'done',
    set: 'geo',
    quiet: false,
    listItem: true,
    interactive: false,
    reduceMotion: false,
    visible: true,
  });
  assert.equal(listCtrl.currentMove, 'enter-done');
  assert.equal(doneCaps.loop, '');
  assert.equal(doneCaps.loopRepeat, 'none');
  clk.advance(AVATAR_CONFETTI_DELAY_MS + 100);
  assert.equal(events.some((e) => e[0] === 'burst'), false);

  // Settling from done back to idle in a list plays enter-idle once and rests.
  const idleCaps = listCtrl.updatePolicy({
    sizeVp: 44,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: true,
    interactive: false,
    reduceMotion: false,
    visible: true,
  });
  assert.equal(listCtrl.currentMove, 'enter-idle');
  assert.equal(idleCaps.loop, '');

  // Switching to quiet immediately stops any in-flight move.
  events.length = 0;
  listCtrl.updatePolicy({
    sizeVp: 44,
    state: 'idle',
    set: 'geo',
    quiet: true,
    listItem: true,
    interactive: false,
    reduceMotion: false,
    visible: true,
  });
  assert.equal(listCtrl.currentMove, null);
  assert.ok(events.some((e) => e[0] === 'stop'));
  listCtrl.dispose();

  // Shrinking an idle avatar below 38 vp clears any active glance immediately.
  let gaze = [0, 0];
  let seq = 0;
  const rng = [0.0, 0.0, 0.25, 0.5]; // index 0 = glance
  const shrinkCtrl = new AvatarMotionController(
    {
      sizeVp: 44,
      state: 'idle',
      set: 'geo',
      quiet: false,
      listItem: false,
      interactive: false,
      reduceMotion: false,
      visible: true,
    },
    {
      onMove: () => {},
      onStopMove: () => {},
      onMood: () => {},
      onBurst: () => {},
      onGaze: (gx, gy) => { gaze = [gx, gy]; },
      onBlink: () => {},
    },
    clk.timers,
    () => rng[seq++ % rng.length],
  );
  clk.advance(AVATAR_IDLE_MIN_MS + 10);
  assert.notDeepEqual(gaze, [0, 0]);
  shrinkCtrl.updatePolicy({
    sizeVp: 36,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: false,
    reduceMotion: false,
    visible: true,
  });
  assert.deepEqual(gaze, [0, 0]);
  // Periodic 5.2s blink stays armed at 36 vp (>= 20 vp), and stops completely when hidden.
  assert.equal(clk.pending(), 1);
  shrinkCtrl.updatePolicy({
    sizeVp: 36,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: false,
    reduceMotion: false,
    visible: false,
  });
  assert.equal(clk.pending(), 0);
  shrinkCtrl.dispose();
});

test('periodic idle blink fires every 5.2s on resting hero avatars and stops on working, listItem, or reduceMotion', () => {
  const clk = fakeClock();
  const singleBlinks = [];
  const controller = new AvatarMotionController(
    {
      sizeVp: 36,
      state: 'idle',
      set: 'geo',
      quiet: false,
      listItem: false,
      interactive: true,
      reduceMotion: false,
      visible: true,
    },
    {
      onMove: () => {},
      onStopMove: () => {},
      onMood: () => {},
      onBurst: () => {},
      onGaze: () => {},
      onBlink: () => {},
      onSingleBlink: (active) => singleBlinks.push([clk.now(), active]),
    },
    clk.timers,
    () => 0.5,
  );

  // First blink begins at 93% of 5200 ms (4836 ms) and completes at 5200 ms.
  const waitMs = AVATAR_IDLE_BLINK_PERIOD_MS - AVATAR_SINGLE_BLINK_MS;
  clk.advance(waitMs - 1);
  assert.equal(singleBlinks.length, 0);
  clk.advance(1);
  assert.deepEqual(singleBlinks, [[waitMs, true]]);
  clk.advance(AVATAR_SINGLE_BLINK_MS);
  assert.deepEqual(singleBlinks, [
    [waitMs, true],
    [AVATAR_IDLE_BLINK_PERIOD_MS, false],
  ]);

  // Second blink follows another full 5200 ms cycle later.
  clk.advance(AVATAR_IDLE_BLINK_PERIOD_MS);
  assert.deepEqual(singleBlinks, [
    [waitMs, true],
    [AVATAR_IDLE_BLINK_PERIOD_MS, false],
    [AVATAR_IDLE_BLINK_PERIOD_MS + waitMs, true],
    [AVATAR_IDLE_BLINK_PERIOD_MS * 2, false],
  ]);

  // Mid-blink transition to reduceMotion cancels immediately and clears timers.
  clk.advance(waitMs);
  assert.equal(singleBlinks[singleBlinks.length - 1][1], true);
  controller.updatePolicy({
    sizeVp: 36,
    state: 'idle',
    set: 'geo',
    quiet: false,
    listItem: false,
    interactive: true,
    reduceMotion: true,
    visible: true,
  });
  assert.equal(singleBlinks[singleBlinks.length - 1][1], false);
  assert.equal(clk.pending(), 0);
  controller.dispose();
});

test('eye geometry and open-eye layer detection match shipped bot-figures.json for every preset', () => {
  const shipped = readFileSync(
    new URL('../../../entry/src/main/resources/rawfile/bot-figures.json', import.meta.url),
    'utf8',
  );
  const library = BotFigureLibrary.parse(shipped);
  assert.ok(library);

  assert.equal(figureStateForMood('idle', 'surprised'), 'needs');
  assert.equal(figureStateForMood('idle', 'happy'), 'done');
  assert.equal(figureStateForMood('working', 'dizzy'), 'idle');
  assert.equal(figureStateForMood('working', null), 'working');

  for (const preset of BOT_AVATAR_PRESETS) {
    const eyes = geoEyesForPreset(preset);
    assert.ok(eyes.length >= 1 && eyes.length <= 3, preset);
    const face = blobFaceForPreset(preset);
    assert.ok(face.gap > 0, preset);
    const fig = library.figure('geo', preset, 'idle', 'none', false);
    assert.ok(fig, preset);
    const detected = fig.body.filter((layer) => isGeoOpenEyeLayer(layer));
    assert.equal(detected.length, eyes.length, `geo open-eye layer count for ${preset}`);
    const dizzyMouth = geoDizzyMouthForPreset(preset);
    if (['elephant', 'lamb', 'owl'].includes(preset)) {
      assert.equal(dizzyMouth, null);
    } else {
      assert.ok(dizzyMouth !== null, `dizzy mouth spec for ${preset}`);
      const firstEyeIdx = fig.body.findIndex((layer) => isGeoOpenEyeLayer(layer));
      assert.ok(firstEyeIdx >= 1, `body layer precedes open eye for ${preset}`);
      assert.ok(fig.body[firstEyeIdx - 1].length >= dizzyMouth.dropIdleOps);
    }
  }
});

test('a glancing pupil turns about the middle of its eye, from wherever it rests', () => {
  const library = BotFigureLibrary.parse(
    readFileSync(new URL('../../../entry/src/main/resources/rawfile/bot-figures.json', import.meta.url), 'utf8'),
  );
  // Curves reach their outermost points at segment ends on these round pupils, near enough.
  const middle = (path) => {
    const ends = library.path(path).filter((seg) => seg.nums.length > 0).map((seg) => seg.nums.slice(-2));
    const mid = (axis) => {
      const all = ends.map((end) => end[axis]);
      return (Math.min(...all) + Math.max(...all)) / 2;
    };
    return [mid(0), mid(1)];
  };
  for (const preset of BOT_AVATAR_PRESETS) {
    for (const state of ['idle', 'working']) {
      const open = library.figure('geo', preset, state, 'none', false).body.filter((layer) => isGeoOpenEyeLayer(layer));
      const eyes = geoEyesForPreset(preset);
      assert.equal(open.length, eyes.length, `${preset} ${state}`);
      eyes.forEach((eye, i) => {
        const [x, y] = middle(open[i][1].path);
        const [dx, dy] = geoPupilShift(eye, state, 0, 0, 1);
        const off = Math.hypot(x + dx - eye.x, y + dy - eye.y);
        assert.ok(off < 4, `${preset} ${state} eye ${i} is ${off.toFixed(1)} off`);
        assert.deepEqual(geoPupilShift(eye, state, 0, 0, 0), [0, 0]);
      });
    }
  }
});

test('corner state mark shows on geometric monsters from 28 vp up and on plush blobs only at 28..30 vp', () => {
  for (const size of [0, 16, 20, 24, 27]) {
    assert.equal(botAvatarShowsCornerMark('geo', size, false), false, `geo ${size}`);
    assert.equal(botAvatarShowsCornerMark('blob', size, false), false, `blob ${size}`);
  }
  for (const size of [28, 30]) {
    assert.equal(botAvatarShowsCornerMark('geo', size, false), true, `geo ${size}`);
    assert.equal(botAvatarShowsCornerMark('blob', size, false), true, `blob ${size}`);
  }
  for (const size of [32, 36, 44, 56, 64]) {
    assert.equal(botAvatarShowsCornerMark('geo', size, false), true, `geo ${size}`);
    assert.equal(botAvatarShowsCornerMark('blob', size, false), false, `blob ${size}`);
    assert.equal(botAvatarShowsCornerMark('unknown-future-set', size, false), true, `fallback ${size}`);
  }
  for (const size of [28, 30, 32, 44]) {
    assert.equal(botAvatarShowsCornerMark('geo', size, true), false, `quiet geo ${size}`);
    assert.equal(botAvatarShowsCornerMark('blob', size, true), false, `quiet blob ${size}`);
  }
});
