#!/usr/bin/env node
// Writes the HarmonyOS app's notification tones: the desktop app's own synthesis
// (src/shared/notification-sounds.ts) as WAV files, and a silent one, since a HarmonyOS
// notification has no switch for its sound. Floating point differs a little between machines, so
// this is run by hand when a tone changes, not checked in CI.
//
//   node --experimental-strip-types tools/yuyu/harmonyos-sounds.mjs

import { writeFileSync } from 'node:fs'

const ROOT = new URL('../../', import.meta.url)
const { encodeWavPcm16, PLAYABLE_NOTIFICATION_SOUND_PRESETS, synthesizeNotificationSoundWav } =
  await import(`${ROOT}src/shared/notification-sounds.ts`)

const out = new URL('apps/harmonyos/entry/src/main/resources/rawfile/', ROOT)
const write = (name, wav) => writeFileSync(new URL(`yuyu_sound_${name}.wav`, out), wav)

for (const preset of PLAYABLE_NOTIFICATION_SOUND_PRESETS) {
  write(preset, synthesizeNotificationSoundWav(preset))
}
write('none', encodeWavPcm16(new Float32Array(4410)))
