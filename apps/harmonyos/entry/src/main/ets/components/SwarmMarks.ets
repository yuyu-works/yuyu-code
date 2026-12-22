// Shared Swarm visual primitives: member marks, account "You" mark, working ring spinner,
// top-bar activity chip, thread-end approval row, and indented session-list member rows.

import { image } from '@kit.ImageKit';
import { accountInitialLetter } from '@yuyu/kit';
import type { AccountViewState, SwarmMemberColorKey, SwarmPendingApproval } from '@yuyu/kit';
import { ACCOUNT_AVATAR_REV_KEY, accountAvatarStore } from '../state/AccountAvatarStore';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import { swarmMemberInitial } from '../state/SwarmProtocol';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { YuyuIcon } from './YuyuIcon';

export interface SwarmMarkColors {
  fg: string;
  bg: string;
}

/**
 * Resolves exact member mark foreground and tinted background colors matching the desktop
 * `--swarm-member-*` palette:
 * blue `rgb(0 96 226 / 78%)`, purple `rgb(166 81 240 / 85%)`, green `rgb(46 170 108 / 85%)`,
 * cyan `rgb(20 179 240 / 85%)`, pink `rgb(238 62 158 / 78%)`.
 */
export function swarmMemberMarkColors(colorKey: SwarmMemberColorKey, isDark: boolean): SwarmMarkColors {
  if (isDark) {
    switch (colorKey) {
      case 'blue':
        return { fg: '#73A8EF', bg: '#3D0060E2' };
      case 'green':
        return { fg: '#8CD0AE', bg: '#3D2EAA6C' };
      case 'cyan':
        return { fg: '#7ED5F7', bg: '#3D14B3F0' };
      case 'pink':
        return { fg: '#F695CA', bg: '#3DEE3E9E' };
      case 'purple':
      default:
        return { fg: '#CE9FF7', bg: '#3DA651F0' };
    }
  }
  switch (colorKey) {
    case 'blue':
      return { fg: '#C70060E2', bg: '#260060E2' };
    case 'green':
      return { fg: '#D92EAA6C', bg: '#262EAA6C' };
    case 'cyan':
      return { fg: '#D914B3F0', bg: '#2614B3F0' };
    case 'pink':
      return { fg: '#C7EE3E9E', bg: '#26EE3E9E' };
    case 'purple':
    default:
      return { fg: '#D9A651F0', bg: '#26A651F0' };
  }
}

function fmtCount(template: string, count: number): string {
  return template.replace('{count}', String(count));
}

function needsYouHeaderText(copy: WorkbenchSwarmCopy, count: number): string {
  return fmtCount(count === 1 ? copy.swarmHeaderNeedsYouOne : copy.swarmHeaderNeedsYouOther, count);
}

/**
 * Shared Swarm member mark: uppercased initial on a 15% tint (24% in dark mode) of the member color.
 * Reused identically across lanes (24 vp), board (16 vp), and session list member rows (16 vp).
 */
@Component
export struct SwarmMemberMark {
  @Prop name: string = '';
  @Prop colorKey: SwarmMemberColorKey = 'purple';
  @Prop markSize: number = 24;
  @Prop isDark: boolean = false;

  private colors(): SwarmMarkColors {
    return swarmMemberMarkColors(this.colorKey, this.isDark);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Text(swarmMemberInitial(this.name))
        .fontSize(this.markSize <= 16 ? 9 : 11)
        .fontWeight(600)
        .fontColor(this.colors().fg)
        .maxLines(1);
    }
    .width(this.markSize)
    .height(this.markSize)
    .borderRadius(this.markSize <= 16 ? 4.5 : 6)
    .backgroundColor(this.colors().bg)
    .flexShrink(0);
  }
}

/** Account avatar mark for "You" on the Swarm board. */
@Component
export struct SwarmYouMark {
  @StorageProp(ACCOUNT_STATE_KEY) accountState: AccountViewState | undefined = undefined;
  @StorageProp(ACCOUNT_AVATAR_REV_KEY) private avatarRev: number = 0;
  @Prop markSize: number = 16;
  @Prop palette: ThemePalette;

  private accountId(): string {
    if (this.accountState?.status !== 'signedIn') return '';
    return this.accountState.reading?.account.id ?? '';
  }

  private avatarUrl(): string {
    if (this.accountState?.status !== 'signedIn') return '';
    return this.accountState.reading?.account.avatarUrl ?? '';
  }

  private readyImage(): image.PixelMap | undefined {
    if (this.avatarRev < 0) return undefined;
    const display = accountAvatarStore.resolve(this.accountId(), this.avatarUrl());
    return display.kind === 'ready' ? display.image : undefined;
  }

  private showFallback(): boolean {
    if (this.avatarRev < 0) return true;
    return accountAvatarStore.resolve(this.accountId(), this.avatarUrl()).kind === 'fallback';
  }

  private displayInitial(): string {
    if (this.accountState?.status !== 'signedIn') return '';
    const acct = this.accountState.reading?.account;
    if (acct === undefined) return '';
    const raw = (acct.name ?? '').trim() || (acct.email ?? '').trim();
    return accountInitialLetter(raw);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.readyImage() !== undefined) {
        Image(this.readyImage()!)
          .syncLoad(true)
          .width(this.markSize)
          .height(this.markSize)
          .borderRadius(this.markSize / 2)
          .objectFit(ImageFit.Cover);
      } else if (this.showFallback()) {
        if (this.displayInitial().length > 0) {
          Text(this.displayInitial())
            .fontSize(Math.max(8.5, Math.round(this.markSize * 0.56)))
            .fontWeight(600)
            .fontColor('#FFFFFF')
            .maxLines(1);
        } else {
          YuyuIcon({ icon: 'user', iconSize: Math.max(9, Math.round(this.markSize * 0.62)), tint: '#FFFFFF' });
        }
      }
    }
    .width(this.markSize)
    .height(this.markSize)
    .borderRadius(this.markSize / 2)
    .clip(true)
    .backgroundColor(this.palette.control)
    .flexShrink(0);
  }
}

/** Compact circular spinner for working Swarm member rows in the session list. */
@Component
export struct SwarmWorkingSpinner {
  @Prop spinnerSize: number = 13;
  @Prop color: string = '#0060E2';
  @Prop reduceMotion: boolean = false;

  build() {
    if (this.reduceMotion) {
      Column()
        .width(this.spinnerSize)
        .height(this.spinnerSize)
        .borderRadius(this.spinnerSize / 2)
        .border({ width: 1.5, color: this.color });
    } else {
      LoadingProgress()
        .width(this.spinnerSize + 3)
        .height(this.spinnerSize + 3)
        .color(this.color)
        .enableLoading(true);
    }
  }
}

/**
 * Compact Swarm status chip for the session header:
 * reads `N working · N needs you` (same counts as the lanes header) or `Done` when finished.
 */
@Component
export struct SwarmHeaderChip {
  @Prop workingCount: number = 0;
  @Prop needsYouCount: number = 0;
  @Prop isOpen: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onTap: () => void = () => {};

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  build() {
    Row({ space: 5 }) {
      YuyuIcon({
        icon: 'swarm',
        iconSize: 13,
        tint: this.isOpen ? this.palette.ink : this.palette.ink2,
      });

      if (this.workingCount > 0 && this.needsYouCount > 0) {
        Text(fmtCount(this.copy().swarmHeaderWorking, this.workingCount))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isOpen ? this.palette.ink : this.palette.ink2)
          .maxLines(1);
        Text('\u00b7')
          .fontSize(12)
          .fontColor(this.palette.disabled);
        Text(needsYouHeaderText(this.copy(), this.needsYouCount))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .maxLines(1);
      } else if (this.workingCount > 0) {
        Text(fmtCount(this.copy().swarmHeaderWorking, this.workingCount))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isOpen ? this.palette.ink : this.palette.ink2)
          .maxLines(1);
      } else if (this.needsYouCount > 0) {
        Text(needsYouHeaderText(this.copy(), this.needsYouCount))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .maxLines(1);
      } else {
        Text(this.copy().swarmHeaderDone)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isOpen ? this.palette.ink : this.palette.ink2)
          .maxLines(1);
      }
    }
    .id('swarm-header-chip')
    .height(28)
    .padding({ left: 10, right: 10 })
    .borderRadius(999)
    .alignItems(VerticalAlign.Center)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.isOpen ? this.palette.subtle : this.palette.card,
    })
    .border({
      width: 0.75,
      color: this.isDark ? '#30FFFFFF' : this.palette.line,
    })
    .clip(true)
    .onClick((): void => this.onTap());
  }
}

/**
 * Compact thread-end approval row(s) shown while any teammate needs approval and the Swarm panel is closed.
 * Tapping `Open` opens the Swarm panel directly to that approval request.
 */
@Component
export struct SwarmThreadApprovalRows {
  @Prop approvals: SwarmPendingApproval[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenApproval: (approval: SwarmPendingApproval) => void = () => {};

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  build() {
    if (this.approvals.length > 0) {
      Column({ space: 6 }) {
        ForEach(this.approvals, (approval: SwarmPendingApproval) => {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'alert', iconSize: 13.5, tint: this.palette.att });

            Row({ space: 4 }) {
              Text(this.copy().swarmApprovalNeedsYou.replace('{member}', approval.memberName))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .maxLines(1)
                .flexShrink(0);

              if (approval.title.length > 0) {
                Text('\u00b7')
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.disabled)
                  .flexShrink(0);
                Text(approval.title)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
            }
            .layoutWeight(1)
            .alignItems(VerticalAlign.Center);

            Text(this.copy().swarmApprovalOpen)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .padding({ left: 10, right: 10 })
              .height(27)
              .textAlign(TextAlign.Center)
              .borderRadius(7)
              .backgroundColor(this.palette.app)
              .border({ width: 0.75, color: this.palette.line })
              .onClick((): void => this.onOpenApproval(approval));
          }
          .id(`swarm-thread-approval-${approval.memberName}`)
          .width('100%')
          .constraintSize({ minHeight: 32 })
          .padding({ top: 4, bottom: 4 })
          .alignItems(VerticalAlign.Center);
        }, (a: SwarmPendingApproval): string => `${a.sessionId}:${a.entryId}:${a.title}`);
      }
      .width('100%')
      .padding({ top: 4, bottom: 2 });
    }
  }
}

/**
 * Indented Swarm member rows shown underneath a Coordinator row in the session list:
 * shared 16 vp member mark, member name, and trailing working spinner or amber needs-you dot.
 */
@Component
export struct SwarmSidebarMemberRows {
  @Prop members: SwarmSidebarMember[] = [];
  @Prop indentLeft: number = 50;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @Prop activeSessionId: string = '';
  onTapMember: (member: SwarmSidebarMember) => void = () => {};

  build() {
    if (this.members.length > 0) {
      Column({ space: 0 }) {
        ForEach(this.members, (member: SwarmSidebarMember) => {
          Row({ space: 8 }) {
            SwarmMemberMark({
              name: member.name,
              colorKey: member.colorKey,
              markSize: 16,
              isDark: this.isDark,
            });

            Text(member.name)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Normal)
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (member.needsYou) {
              Column()
                .width(7)
                .height(7)
                .borderRadius(3.5)
                .backgroundColor(this.palette.attDot)
                .margin({ right: 3 });
            } else if (member.working) {
              SwarmWorkingSpinner({
                spinnerSize: 13,
                color: this.palette.control,
                reduceMotion: this.reduceMotion,
              });
            }
          }
          .id(`swarm-sidebar-member-${member.name}`)
          .width('100%')
          .height(34)
          .padding({ left: this.indentLeft, right: 20 })
          .alignItems(VerticalAlign.Center)
          .backgroundColor(
            member.sessionId !== null && this.activeSessionId === member.sessionId
              ? this.palette.selected
              : Color.Transparent,
          )
          .stateStyles({
            pressed: {
              .backgroundColor(this.palette.hover)
            },
          })
          .onClick((): void => this.onTapMember(member));
        }, (m: SwarmSidebarMember): string => `${m.name}:${m.colorKey}:${m.working ? 1 : 0}:${m.needsYou ? 1 : 0}:${m.sessionId ?? ''}`);
      }
      .width('100%');
    }
  }
}
