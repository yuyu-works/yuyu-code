// The card about a team or project that is paused, with the way to have it checked again.

import { TeamDeskState, teamInUse, TeamPause, TeamSnapshot } from '@yuyu/kit';
import { TEAM_STATE_KEY, teamDesk } from '../state/TeamState';
import type { ThemePalette } from '../theme/Palette';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { TeamPauseCard, teamPauseCard, teamPauseDetails, yuyuTeamCopy } from '../yuyu/YuyuTeamViewText';
import { copyPlainText } from './BotV2Parts';
import { TeamNote } from './TeamParts';

/** Copies what IT can look into. */
export function copyTeamPause(team: TeamSnapshot, scope: string, language: string): void {
  const pause = team.pauses.get(scope);
  if (pause !== undefined) {
    copyPlainText(teamPauseDetails(team.teamId, pause), yuyuInstanceCopy(language).actionCopied);
  }
}

@Component
export struct TeamPauseNote {
  @StorageLink(TEAM_STATE_KEY) teamState: TeamDeskState | null = null;
  @Prop teamId: string = '';
  /** The project, or '' for the team itself. */
  @Prop scope: string = '';
  @Prop hosted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: string = '';
  @Prop textSizeIndex: number = 2;

  private team(): TeamSnapshot | null {
    return teamInUse(this.teamState, this.teamId)?.team ?? null;
  }

  private pause(): TeamPause | undefined {
    return this.team()?.pauses.get(this.scope);
  }

  private card(): TeamPauseCard {
    const none: TeamPause = { reason: '', at: 0, isStillWrong: false };
    return teamPauseCard(this.pause() ?? none, this.scope.length > 0, this.language, this.hosted);
  }

  private isStillWrong(): boolean {
    return this.pause()?.isStillWrong === true;
  }

  private showsCopy(): boolean {
    return this.team()?.updateRequired === true || this.isStillWrong();
  }

  private isChecking(): boolean {
    return this.team()?.isChecking === true;
  }

  private checkText(): string {
    const words = yuyuTeamCopy(this.language);
    return this.isChecking() ? words.checking :
      this.isStillWrong() ? yuyuInstanceCopy(this.language).actionTryAgain : words.resync;
  }

  private check(): void {
    void teamDesk()?.resync(this.teamId);
  }

  private copy(): void {
    const team = this.team();
    if (team !== null) {
      copyTeamPause(team, this.scope, this.language);
    }
  }

  build() {
    TeamNote({
      tone: 'danger',
      icon: 'alert',
      title: this.card().title,
      message: this.card().body,
      action: this.showsCopy() ? yuyuInstanceCopy(this.language).actionCopyDetails : this.checkText(),
      actionIcon: this.showsCopy() ? 'copy' : 'refresh',
      second: this.isStillWrong() && !this.team()?.updateRequired ? this.checkText() : '',
      isBusy: this.isChecking(),
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onAction: (): void => {
        if (this.showsCopy()) {
          this.copy();
        } else {
          this.check();
        }
      },
      onSecond: (): void => this.check(),
    });
  }
}
