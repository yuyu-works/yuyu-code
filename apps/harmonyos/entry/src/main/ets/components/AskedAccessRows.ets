// The access a permission asks for, a row each with its whole path, so nobody allows what they
// haven't seen; or a warning where the computer doesn't say. Nothing for a permission that asks for
// no more than its title and command say.

import { ASKED_ACCESS_FOLD_LIMIT, askedAccess, asksForAccess, hostMessage, hostMessageText, permissionOpenKey, visibleText } from '@yuyu/kit';
import type { PermissionRequest } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { YuyuIcon } from './YuyuIcon';

/** Whether there is anything to show. */
export function showsAskedAccess(permission: PermissionRequest, lang: AppLanguage): boolean {
  return asksForAccess(permission) || askedAccess(permission, lang).length > 0;
}

@Component
export struct AskedAccessRows {
  @Prop @Watch('onPermissionChanged') permission: PermissionRequest;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop expanded: boolean = false;
  onExpandedChange?: (expanded: boolean) => void;
  @State private showsAll: boolean = false;
  private lastKey: string = '';

  private onPermissionChanged(): void {
    const key = permissionOpenKey(this.permission);
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.showsAll = false;
    }
  }

  private isExpanded(): boolean {
    return this.expanded || this.showsAll;
  }

  private rows(): string[] {
    return askedAccess(this.permission, this.lang);
  }

  private folds(): boolean {
    return this.rows().length > ASKED_ACCESS_FOLD_LIMIT;
  }

  private shownRows(): string[] {
    return this.folds() && !this.isExpanded() ? this.rows().slice(0, 5) : this.rows();
  }

  /** Codex's request for access alone has this for its title already. */
  private caption(): string {
    if (this.permission.toolKind !== 'execute' || !asksForAccess(this.permission)) return '';
    return hostMessageText(hostMessage('codex.approval.permissionsTitle'), this.lang) ?? '';
  }

  build() {
    if (this.rows().length > 0) {
      Column({ space: 6 }) {
        if (this.caption().length > 0) {
          Text(this.caption())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3);
        }
        Column() {
          ForEach(this.shownRows(), (row: string, index: number) => {
            if (index > 0) {
              Divider().color(this.palette.line).strokeWidth(0.5);
            }
            Text(visibleText(row))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .width('100%')
              .padding({ top: 9, bottom: 9 });
          }, (row: string, index: number): string => `${index}:${row}`);
        }
        .width('100%')
        .padding({ left: 12, right: 12 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(11);

        if (this.folds()) {
          Text(this.isExpanded() ? sessionStrings(this.lang).showLess
            : yuyuUiCopy(this.lang).showAllCount.replace('{n}', String(this.rows().length)))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ top: 2, bottom: 2 })
            .onClick((): void => {
              const next = !this.isExpanded();
              this.showsAll = next;
              this.onExpandedChange?.(next);
            });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (asksForAccess(this.permission)) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.warning });
        Text(yuyuUiCopy(this.lang).accessNotListed)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .backgroundColor(this.palette.warningTint)
      .borderRadius(11)
      .border({ width: 0.5, color: this.palette.warning });
    }
  }
}
