// Plays active theme notification sounds (.wav, .mp3, .ogg, .m4a, .flac) using @kit.MediaKit
// AVPlayer and falls back cleanly to the default notification sound whenever omitted or unsupported.

import { fileIo } from '@kit.CoreFileKit';
import { media } from '@kit.MediaKit';
import { common } from '@kit.AbilityKit';
import {
  isHarmonyPlayableAudio,
  NOTIFICATION_SOUND_SCENARIOS,
  NotificationSoundScenario,
} from '@yuyu/kit';

const MAX_CUE_DURATION_MS: number = 30_000;

class ThemeSoundPlayer {
  private activePaths: Record<string, string> = {};
  private currentPlayer: media.AVPlayer | null = null;
  private currentFd: number = -1;

  apply(sounds: Record<string, string>, assetPaths: Record<string, string>): void {
    const resolved: Record<string, string> = {};
    for (let i = 0; i < NOTIFICATION_SOUND_SCENARIOS.length; i++) {
      const scenario = NOTIFICATION_SOUND_SCENARIOS[i];
      const rel = sounds[scenario];
      if (rel === undefined || !isHarmonyPlayableAudio(rel)) continue;
      const local = assetPaths[rel];
      if (local !== undefined && local.length > 0) {
        resolved[scenario] = local;
      }
    }
    this.activePaths = resolved;
  }

  clear(): void {
    this.activePaths = {};
    void this.releaseCurrent();
  }

  configuredScenarios(): NotificationSoundScenario[] {
    const out: NotificationSoundScenario[] = [];
    for (let i = 0; i < NOTIFICATION_SOUND_SCENARIOS.length; i++) {
      const s = NOTIFICATION_SOUND_SCENARIOS[i];
      if (this.hasSound(s)) out.push(s);
    }
    return out;
  }

  hasSound(scenario: NotificationSoundScenario): boolean {
    const p = this.activePaths[scenario];
    return p !== undefined && p.length > 0;
  }

  soundFilePath(scenario: NotificationSoundScenario): string | null {
    const p = this.activePaths[scenario];
    return p !== undefined && p.length > 0 ? p : null;
  }

  /**
   * Plays the active theme's custom cue for `scenario`.
   * Returns true if playback initialized cleanly, or false to fall back to default system sound.
   */
  async playScenario(scenario: NotificationSoundScenario): Promise<boolean> {
    const localPath = this.activePaths[scenario];
    if (localPath === undefined || localPath.length === 0) {
      return false;
    }
    try {
      if (!fileIo.accessSync(localPath)) {
        return false;
      }
      await this.releaseCurrent();
      const fdFile = fileIo.openSync(localPath, fileIo.OpenMode.READ_ONLY);
      const fd = fdFile.fd;
      const player = await this.newPlayer();
      this.currentFd = fd;
      player.url = `fd://${fd}`;
      return true;
    } catch {
      await this.releaseCurrent();
      return false;
    }
  }

  /** Plays one of the app's own tones from `rawfile`. */
  async playAppTone(context: common.Context, file: string): Promise<boolean> {
    try {
      await this.releaseCurrent();
      const source = await context.resourceManager.getRawFd(file);
      const player = await this.newPlayer();
      player.fdSrc = { fd: source.fd, offset: source.offset, length: source.length };
      return true;
    } catch {
      await this.releaseCurrent();
      return false;
    }
  }

  private async newPlayer(): Promise<media.AVPlayer> {
    const player = await media.createAVPlayer();
    this.currentPlayer = player;

    player.on('stateChange', (state: string): void => {
      if (state === 'initialized') {
        void player.prepare().catch((): void => {
          void this.releaseIfMatch(player);
        });
      } else if (state === 'prepared') {
        if (player.duration > MAX_CUE_DURATION_MS) {
          void this.releaseIfMatch(player);
          return;
        }
        void player.play().catch((): void => {
          void this.releaseIfMatch(player);
        });
      } else if (state === 'completed' || state === 'stopped' || state === 'error') {
        void this.releaseIfMatch(player);
      }
    });
    player.on('error', (): void => {
      void this.releaseIfMatch(player);
    });
    return player;
  }

  private async releaseIfMatch(player: media.AVPlayer): Promise<void> {
    if (this.currentPlayer === player) {
      await this.releaseCurrent();
    }
  }

  private async releaseCurrent(): Promise<void> {
    const player = this.currentPlayer;
    const fd = this.currentFd;
    this.currentPlayer = null;
    this.currentFd = -1;
    if (player !== null) {
      try {
        await player.release();
      } catch {
        // Ignore teardown errors.
      }
    }
    if (fd >= 0) {
      try {
        fileIo.closeSync(fd);
      } catch {
        // Ignore already-closed fd.
      }
    }
  }
}

export const themeSoundPlayer: ThemeSoundPlayer = new ThemeSoundPlayer();
