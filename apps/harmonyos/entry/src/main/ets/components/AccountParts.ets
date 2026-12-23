// Reusable account presentation primitives ported 1:1 from Kettu for iOS:
// AccountAvatar (Controls.swift), AccountPill (KitParts.swift Pill), and AccountLimitBar (YouView.swift).

import { image } from '@kit.ImageKit';
import { accountInitialLetter } from '@yuyu/kit';
import type { AccountLimitTone, AccountViewState } from '@yuyu/kit';
import { ACCOUNT_AVATAR_REV_KEY, accountAvatarStore } from '../state/AccountAvatarStore';
import { ACCOUNT_STATE_KEY } from '../state/AccountState';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

/**
 * The account's round avatar: its cached PixelMap rendered synchronously when available, a neutral
 * slate circle while loading, and its initial or user silhouette only when absent or unavailable.
 */
@Component
export struct AccountAvatar {
  @StorageProp(ACCOUNT_STATE_KEY) private accountState: AccountViewState | undefined = undefined;
  @StorageProp(ACCOUNT_AVATAR_REV_KEY) private avatarRev: number = 0;
  @Prop accountId: string = '';
  @Prop name: string = '';
  @Prop url: string = '';
  @Prop avatarSize: number = 56;

  private resolvedAccountId(): string {
    const explicit = this.accountId.trim();
    if (explicit.length > 0) return explicit;
    if (this.accountState?.status === 'signedIn') {
      return this.accountState.reading?.account.id ?? '';
    }
    return '';
  }

  private readyImage(): image.PixelMap | undefined {
    if (this.avatarRev < 0) return undefined;
    const display = accountAvatarStore.resolve(this.resolvedAccountId(), this.url);
    return display.kind === 'ready' ? display.image : undefined;
  }

  private showFallback(): boolean {
    if (this.avatarRev < 0) return true;
    return accountAvatarStore.resolve(this.resolvedAccountId(), this.url).kind === 'fallback';
  }

  private initial(): string {
    return accountInitialLetter(this.name);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.readyImage() !== undefined) {
        Image(this.readyImage()!)
          .syncLoad(true)
          .width(this.avatarSize)
          .height(this.avatarSize)
          .borderRadius(this.avatarSize / 2)
          .objectFit(ImageFit.Cover);
      } else if (this.showFallback()) {
        if (this.initial().length > 0) {
          Text(this.initial())
            .fontSize(this.avatarSize * 0.42)
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .maxLines(1);
        } else {
          YuyuIcon({ icon: 'user', iconSize: Math.round(this.avatarSize * 0.46), tint: '#FFFFFF' });
        }
      }
    }
    .width(this.avatarSize)
    .height(this.avatarSize)
    .borderRadius(this.avatarSize / 2)
    .clip(true)
    .linearGradient({
      direction: GradientDirection.Bottom,
      colors: [['#3B4552', 0], ['#1A212A', 1]],
    })
    .accessibilityLevel('no');
  }
}

@Component
export struct AccountPill {
  @Prop label: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Text(this.label)
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.info)
      .backgroundColor(this.palette.infoTint)
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .borderRadius(7)
      .maxLines(1);
  }
}

/** The last hour of a company sign-in, told on a quiet line that also has the way to go on. */
@Component
export struct SignInEndsSoonLine {
  @Prop text: string = '';
  @Prop action: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onSignIn: () => void = () => {};

  build() {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center }) {
      Text(this.text)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .textAlign(TextAlign.Center);
      Text(this.action)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .padding({ left: 8, right: 8, top: 8, bottom: 8 })
        .onClick((): void => this.onSignIn());
    }
    .width('100%');
  }
}

/**
 * One plan limit as label, count/storage figure, and horizontal rounded progress bar.
 * `large: false` is used side-by-side on the You card; `large: true` is stacked on the Account page.
 */
@Component
export struct AccountLimitBar {
  @Prop title: string = '';
  @Prop value: string = '';
  @Prop fraction: number = 0;
  @Prop tone: AccountLimitTone = 'ok';
  @Prop large: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  private barColor(): string {
    if (this.tone === 'bad') {
      return this.palette.limitBad;
    }
    if (this.tone === 'warn') {
      return this.palette.limitWarn;
    }
    return this.palette.limitOk;
  }

  private clampedPercent(): string {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(this.fraction) ? this.fraction : 0));
    return `${(clamped * 100).toFixed(2)}%`;
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 4 }) {
        Text(this.title)
          .fontSize(scaledFont(this.large ? 14.5 : 12.5, this.textSizeIndex))
          .fontColor(this.large ? this.palette.ink : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Text(this.value)
          .fontSize(scaledFont(this.large ? 14.5 : 12.5, this.textSizeIndex))
          .fontWeight(this.large ? FontWeight.Regular : FontWeight.Medium)
          .fontColor(this.large ? this.palette.ink2 : this.palette.ink)
          .maxLines(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Stack({ alignContent: Alignment.Start }) {
        Row()
          .width('100%')
          .height(6)
          .borderRadius(3)
          .backgroundColor(this.palette.ringTrack);
        if (this.fraction > 0) {
          Row()
            .width(this.clampedPercent())
            .constraintSize({ minWidth: 6 })
            .height(6)
            .borderRadius(3)
            .backgroundColor(this.barColor());
        }
      }
      .width('100%')
      .height(6)
      .borderRadius(3)
      .clip(true);
    }
    .width('100%')
    .accessibilityGroup(true);
  }
}
