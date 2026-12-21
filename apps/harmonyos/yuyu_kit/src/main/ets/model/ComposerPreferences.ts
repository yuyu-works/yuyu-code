// Device-local composer input preferences (Return-to-send & Queue vs Steer while running),
// ported 1:1 from Kettu for iOS ComposerPreferences.swift.

export type RunningSendMode = 'queue' | 'steer';

export function resolveRunningSendMode(raw: string | undefined | null): RunningSendMode {
  return raw === 'steer' ? 'steer' : 'queue';
}

/**
 * Resolves the effective delivery mode while a turn is running.
 * Agents that do not support steering always fall back to queueing.
 */
export function effectiveRunningSendMode(mode: RunningSendMode, supportsSteering: boolean): RunningSendMode {
  return mode === 'steer' && supportsSteering ? 'steer' : 'queue';
}

export type ReturnKeyAction = 'passthrough' | 'insertNewline' | 'submit';

export function resolveHardwareReturnKey(
  returnToSend: boolean,
  hasSubmitHandler: boolean,
  isComposing: boolean,
  shift: boolean,
  alt: boolean,
  meta: boolean,
  ctrl: boolean,
): ReturnKeyAction {
  if (isComposing || !hasSubmitHandler || ctrl) return 'passthrough';
  if (meta && !shift && !alt) return 'submit';
  if (!returnToSend) return 'passthrough';
  if (!shift && !alt && !meta) return 'submit';
  if (!meta && (shift || alt)) return 'insertNewline';
  return 'passthrough';
}
