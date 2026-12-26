export interface BotLimits {
  maxConcurrent: number | null;
  maxDaily: number | null;
  timeLimitMinutes: number | null;
  maxUnattendedRounds: number | null;
  inactivityLimitMinutes?: number | null;
}

export function standardBotLimits(): BotLimits {
  return {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  };
}
