// The command, file, address or tool a permission request is about, the same wherever a request is
// shown: cut with a sign and whole on a tap, with the agent's own words marked beside it.

import { showAppAlert } from '../state/AppAlert';
import {
  agentWordsText,
  mayAllowPermission,
  missingTargetText,
  permissionBlockedText,
  permissionNotes,
  permissionTarget,
  permissionOpenKey,
  previewText,
  requestTitleText,
  shownTargetName,
  SIGHT_STEPS,
  TargetSight,
  visibleText,
} from '@yuyu/kit';
import type { PermissionNotes, PermissionRequest, PermissionTarget } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { copyPlainText } from './BotV2Parts';
import { RequestReasonBar } from './RequestCardParts';

/** Asks once more before allowing a request whose command, file or address the computer did not send. */
export function confirmAllowUnseen(
  context: UIContext,
  permission: PermissionRequest,
  lang: AppLanguage,
  onAllow: () => void,
  current: () => boolean = (): boolean => true,
): void {
  const s = requestStrings(lang);
  showAppAlert(context, {
    title: missingTargetText(permissionTarget(permission), lang === 'zh-CN'),
    message: s.allowUnseenBody,
    primaryButton: {
      value: s.cancel,
      action: (): void => {},
    },
    secondaryButton: {
      value: s.allowAnyway,
      action: onAllow,
    },
  }, current, (): void => confirmAllowUnseen(context, permission, lang, onAllow, current));
}

/**
 * A text the computer sent, cut to a preview until it is tapped. Whoever shows it keeps whether it is open,
 * because the buttons beside it allow nothing while part of it is out of sight.
 */
@Component
export struct ExpandableCode {
  @Prop content: string = '';
  @Prop displayContent: string = '';
  @Prop open: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenChange: (open: boolean) => void = () => {};

  private isCut(): boolean {
    return previewText(this.content).cut;
  }

  private shownContent(): string {
    if (this.displayContent.length === 0 || this.displayContent === this.content) {
      return this.open ? visibleText(this.content) : previewText(this.content).text;
    }
    return this.open || !this.isCut() ? visibleText(this.displayContent) : previewText(this.displayContent).text;
  }

  /** Marks stand in the drawn text, so it is copied as it was sent by a button and not by selecting it. */
  private isMarked(): boolean {
    return visibleText(this.content) !== this.content;
  }

  private toggleLabel(): string {
    const s = requestStrings(this.lang);
    if (this.open) return s.hideDetails;
    const preview = previewText(this.content);
    return s.targetShowAll.replace('{lines}', String(preview.lines)).replace('{n}', String(preview.characters));
  }

  build() {
    Column({ space: 6 }) {
      Text(this.shownContent())
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(this.open && !this.isMarked() ? CopyOptions.LocalDevice : CopyOptions.None)
        .width('100%');
      if (this.isCut()) {
        Text(this.toggleLabel())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .width('100%')
          .padding({ top: 3, bottom: 3 })
          .onClick((): void => this.onOpenChange(!this.open));
      }
      if (this.isMarked() && (this.open || !this.isCut())) {
        Text(requestStrings(this.lang).copy)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ top: 3, bottom: 3 })
          .onClick((): void => copyPlainText(this.content, requestStrings(this.lang).copied));
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .onClick((): void => { if (this.isCut() && !this.open) this.onOpenChange(true); });
  }
}

@Component
export struct PermissionTargetBox {
  @Prop @Watch('syncSight') request: PermissionRequest;
  @Prop @Watch('syncSight') folder: string = '';
  @Prop @Watch('syncSight') open: boolean = false;
  @Prop showNotes: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** The request still waits for its answer. */
  @Prop waiting: boolean = true;
  /** The card in the thread, which the buttons at the bottom of the session need to know in sight. */
  @Prop @Watch('syncSight') inThread: boolean = false;
  private sight: TargetSight = new TargetSight();
  onOpenChange: (open: boolean) => void = () => {};

  aboutToDisappear(): void {
    this.sight.forget();
  }

  private shownWhole(): boolean {
    return mayAllowPermission(this.request, this.open ? 'open' : 'box', this.folder);
  }

  syncSight(): void {
    if (this.inThread) {
      this.sight.sync(permissionOpenKey(this.request), this.shownWhole());
    } else {
      this.sight.forget();
    }
  }

  private blockedText(): string {
    return this.waiting ? permissionBlockedText(this.request, this.isZh()) : '';
  }

  private target(): PermissionTarget {
    return permissionTarget(this.request, this.folder);
  }

  private notes(): PermissionNotes {
    return permissionNotes(this.request, this.target());
  }

  private inputText(): string {
    const target = this.target();
    return target.repeatedInput ?? target.detail;
  }

  private label(): string {
    const s = requestStrings(this.lang);
    const target = this.target();
    switch (target.kind) {
      case 'command': return s.targetCommand;
      case 'path': {
        const files = target.text.split('\n').length;
        return files > 1 ? s.targetFiles.replace('{n}', String(files)) : s.targetFile;
      }
      case 'url': return s.targetAddress;
      default: return s.targetTool;
    }
  }

  private isZh(): boolean {
    return this.lang === 'zh-CN';
  }

  @Builder
  private Label(kind: 'target' | 'input') {
    Text(kind === 'target' ? this.label() : requestStrings(this.lang).targetInput)
      .fontSize(scaledFont(11.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink3);
  }

  build() {
    Column({ space: 9 }) {
      Column({ space: 5 }) {
        this.Label('target');
        if (this.target().missing) {
          Text(missingTargetText(this.target(), this.isZh()))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .width('100%');
        } else {
          ExpandableCode({
            content: this.target().text,
            displayContent: shownTargetName(this.target(), this.isZh()),
            open: this.open,
            onOpenChange: (open: boolean): void => this.onOpenChange(open),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
        if (this.target().inputMissing) {
          this.Label('input');
          Text(missingTargetText(this.target(), this.isZh()))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .width('100%');
        } else if (this.inputText().length > 0) {
          this.Label('input');
          ExpandableCode({
            content: this.inputText(),
            open: this.open,
            onOpenChange: (open: boolean): void => this.onOpenChange(open),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 12, right: 12, top: 9, bottom: 9 })
      .backgroundColor(this.palette.codeBlock)
      .borderRadius(11)
      .border({ width: 0.5, color: this.palette.line })
      .onAreaChange((_old: Area, next: Area): void => {
        if (this.inThread) this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        if (this.inThread) this.sight.report(permissionOpenKey(this.request), part, this.shownWhole());
      });

      if (this.blockedText().length > 0) {
        Text(this.blockedText())
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      if (this.showNotes) {
        if (this.notes().title.length > 0) {
          RequestReasonBar({
            reason: requestTitleText(this.notes().title, this.isZh()),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
          });
        }
        if (this.notes().reason.length > 0) {
          RequestReasonBar({
            reason: visibleText(this.notes().reason),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
          });
        }
        if (this.notes().agentWords.length > 0) {
          RequestReasonBar({
            reason: agentWordsText(this.notes().agentWords, this.isZh()),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
