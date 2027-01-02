import {
  MAX_SHORTCUTS, addShortcut, deleteShortcut, editShortcut, isPresetFor, moveHandShortcut,
  newShortcutId, pinShortcut, shortcutGroups, shortcutKey, unpinShortcut,
} from '@yuyu/kit';
import type {
  RemoteDesktopModifier, RemoteDesktopShortcut, ShortcutDraft, ShortcutGroups, ShortcutOS,
} from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import {
  desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings,
} from '../yuyu/DesktopShortcutStrings';
import type { DesktopShortcutStrings } from '../yuyu/DesktopShortcutStrings';
import { DesktopShortcutEditor } from './DesktopShortcutEditor';
import { DesktopShortcutFace } from './DesktopShortcutFace';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

function sameShortcutList(a: RemoteDesktopShortcut[], b: RemoteDesktopShortcut[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.hand !== y.hand || x.off !== y.off || x.name !== y.name) return false;
    if ((x.key === undefined) !== (y.key === undefined)) return false;
    if (x.key !== undefined && y.key !== undefined) {
      if (x.key.code !== y.key.code || x.key.modifiers.length !== y.key.modifiers.length) return false;
      for (let j = 0; j < x.key.modifiers.length; j++) {
        if (x.key.modifiers[j] !== y.key.modifiers[j]) return false;
      }
    }
  }
  return true;
}

@Component
export struct DesktopShortcutSheet {
  @Prop language: string;
  @Prop os: ShortcutOS;
  @Prop items: RemoteDesktopShortcut[];
  @Prop bottom: number;
  @Prop sheetHeight: number;
  @Prop palette: ThemePalette;
  @Prop status: string = 'ready';
  onRetry: () => void = () => {};
  onRegisterBack: (back?: () => boolean) => void = () => {};
  onEditingChange: (editing: boolean) => void = () => {};
  onEdit: (items: RemoteDesktopShortcut[], done?: (saved: boolean) => void) => void = () => {};
  onClose: () => void = () => {};

  @State private editing: boolean = false;
  @State private targetId: string = '';
  @State private draftCode: string = '';
  @State private draftModifiers: RemoteDesktopModifier[] = [];
  @State private draftName: string = '';
  @State private draftHand: boolean = true;
  @State private draftNameEdited: boolean = false;
  @State private editError: string = '';
  @State private deletedElsewhere: boolean = false;
  @State private showDeletedNotice: boolean = false;
  @State private sheetWidth: number = 390;
  private editToken: number = 0;
  private submitting: boolean = false;

  aboutToAppear(): void {
    this.onRegisterBack((): boolean => this.handleBack());
  }

  aboutToDisappear(): void {
    this.editToken++;
    this.submitting = false;
    this.onRegisterBack(undefined);
    this.onEditingChange(false);
  }

  private setEditing(editing: boolean): void {
    this.editToken++;
    this.submitting = false;
    this.editError = '';
    this.deletedElsewhere = false;
    this.showDeletedNotice = false;
    this.editing = editing;
    this.onEditingChange(editing);
  }

  private handleBack(): boolean {
    if (!this.editing) return false;
    this.setEditing(false);
    return true;
  }

  private words(): DesktopShortcutStrings {
    return desktopShortcutStrings(this.language);
  }

  private groups(): ShortcutGroups {
    return shortcutGroups(this.items, this.os);
  }

  private nameOf(item: RemoteDesktopShortcut): string {
    return desktopShortcutName(this.language, this.os, item);
  }

  private handIndexOf(id: string): number {
    return this.groups().hand.findIndex((item: RemoteDesktopShortcut): boolean => item.id === id);
  }

  private atLimit(): boolean {
    return this.groups().total >= MAX_SHORTCUTS;
  }

  private handFaceWidth(named: boolean): number {
    const inner = Math.max(120, this.sheetWidth - 32 - 48 - 44);
    return named ? Math.floor(inner * 0.5) : inner;
  }

  private otherFaceWidth(named: boolean): number {
    const inner = Math.max(120, this.sheetWidth - 32 - 48 - 14);
    return named ? Math.floor(inner * 0.5) : inner;
  }

  private pin(id: string): void {
    if (this.status !== 'ready') return;
    const result = pinShortcut(this.items, this.os, id);
    if (result.ok) this.onEdit(result.items);
  }

  private unpin(id: string): void {
    if (this.status !== 'ready') return;
    const result = unpinShortcut(this.items, this.os, id);
    if (result.ok) this.onEdit(result.items);
  }

  private move(from: number, to: number): void {
    if (this.status !== 'ready') return;
    const result = moveHandShortcut(this.items, this.os, from, to);
    if (result.ok) this.onEdit(result.items);
  }

  // Menus can outlive a settings update, so find the row again at activation.
  private nudge(id: string, delta: number): void {
    const from = this.handIndexOf(id);
    if (from < 0) return;
    this.move(from, from + delta);
  }

  private openAdd(): void {
    if (this.status !== 'ready' || this.atLimit()) return;
    this.targetId = '';
    this.draftCode = '';
    this.draftModifiers = [];
    this.draftName = '';
    this.draftHand = true;
    this.draftNameEdited = false;
    this.setEditing(true);
  }

  private openEdit(item: RemoteDesktopShortcut, inHand: boolean): void {
    if (this.status !== 'ready') return;
    const bound = shortcutKey(item, this.os);
    this.targetId = item.id;
    this.draftCode = bound.code;
    this.draftModifiers = bound.modifiers.slice();
    this.draftName = item.key ? (item.name ?? '') : this.nameOf(item);
    this.draftHand = inHand;
    this.draftNameEdited = item.key !== undefined && (item.name ?? '').length > 0;
    this.setEditing(true);
  }

  private commitEditing(next: RemoteDesktopShortcut[]): void {
    if (sameShortcutList(next, this.items)) {
      this.setEditing(false);
      return;
    }
    const token = this.editToken;
    this.submitting = true;
    this.onEdit(next, (saved: boolean): void => {
      if (this.editToken !== token) return;
      this.submitting = false;
      if (saved) {
        this.setEditing(false);
      } else {
        this.editError = this.words().notSaved;
      }
    });
  }

  private targetExists(): boolean {
    if (!this.targetId) return false;
    const groups = this.groups();
    return groups.hand.some((item: RemoteDesktopShortcut): boolean => item.id === this.targetId) ||
      groups.others.some((item: RemoteDesktopShortcut): boolean => item.id === this.targetId);
  }

  private saveDraft(draft: ShortcutDraft): void {
    if (this.status !== 'ready' || this.submitting) return;
    this.editError = '';
    if (this.targetId && !this.deletedElsewhere && !this.targetExists()) {
      this.deletedElsewhere = true;
      this.showDeletedNotice = true;
      this.editError = this.words().deletedElsewhere;
      return;
    }
    this.showDeletedNotice = false;
    const result = this.targetId && !this.deletedElsewhere
      ? editShortcut(this.items, this.os, this.targetId, draft)
      : addShortcut(this.items, this.os, this.deletedElsewhere
        ? { id: newShortcutId(), key: draft.key, name: draft.name, hand: draft.hand, nameEdited: draft.nameEdited }
        : draft);
    if (!result.ok) {
      if (result.error === 'duplicate') this.editError = this.words().duplicate;
      else if (result.error === 'limit') this.editError = this.words().limitReached;
      return;
    }
    this.commitEditing(result.items);
  }

  private deleteEditing(): void {
    if (this.status !== 'ready' || this.submitting || !this.targetId || this.deletedElsewhere) return;
    this.editError = '';
    if (!this.targetExists()) {
      this.setEditing(false);
      return;
    }
    const result = deleteShortcut(this.items, this.os, this.targetId);
    if (!result.ok) return;
    this.commitEditing(result.items);
  }

  @Builder
  private Header() {
    Row() {
      Text(this.words().done)
        .width('28%').constraintSize({ minHeight: 44, minWidth: 48 }).padding({ left: 12 })
        .fontSize(16).fontColor(this.palette.control).textAlign(TextAlign.Start)
        .onClick((): void => this.onClose());
      Row({ space: 8 }) {
        Text(this.words().title)
          .fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.palette.ink);
        if (this.status === 'saving') {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
        }
      }.layoutWeight(1).justifyContent(FlexAlign.Center);
      Text(this.atLimit() ? this.words().limitReached : this.words().add)
        .width('28%').constraintSize({ minHeight: 44, minWidth: 48 }).padding({ right: 12 })
        .fontSize(this.atLimit() ? 13 : 16).fontWeight(FontWeight.Bold).textAlign(TextAlign.End)
        .fontColor(this.status === 'ready' && !this.atLimit() ? this.palette.control : this.palette.disabled)
        .enabled(this.status === 'ready' && !this.atLimit())
        .accessibilityText(this.atLimit() ? this.words().limitReached : this.words().add)
        .onClick((): void => this.openAdd());
    }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 4, right: 4 });
  }

  @Builder
  private HandRow(item: RemoteDesktopShortcut, first: boolean, last: boolean, count: number) {
    Column() {
      if (!first) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle).margin({ left: 50 });
      }
      Row() {
        Stack() {
          YuyuIcon({ icon: 'minus-circle', iconSize: 22, tint: this.palette.ink2 });
        }
        .width(48).height(54)
        .accessibilityGroup(true).accessibilityText(this.words().unpin + this.nameOf(item))
        .onClick((): void => this.unpin(item.id));
        Row({ space: 8 }) {
          if (item.key !== undefined && !item.name) {
            Row() {
              DesktopShortcutFace({
                language: this.language, os: this.os, item: item,
                iconSize: 18, gap: 3, fontSize: 16, maxFontScale: 1.3,
                fontWeight: FontWeight.Normal, tint: this.palette.ink,
                singleLine: false, maxWidth: this.handFaceWidth(false), textAlign: TextAlign.Start,
              });
            }.layoutWeight(1);
          } else {
            Text(this.nameOf(item)).layoutWeight(1).fontSize(16).fontColor(this.palette.ink)
              .wordBreak(WordBreak.BREAK_ALL);
            DesktopShortcutFace({
              language: this.language, os: this.os, item: item,
              iconSize: 15, gap: 3, fontSize: 14, maxFontScale: 1.3,
              fontWeight: FontWeight.Normal, tint: this.palette.ink2,
              singleLine: false, maxWidth: this.handFaceWidth(true), textAlign: TextAlign.End,
            }).constraintSize({ maxWidth: '50%' });
          }
        }
        .layoutWeight(1).constraintSize({ minHeight: 54 }).padding({ top: 6, bottom: 6 })
        .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.os, item))
        .onClick((): void => this.openEdit(item, true));
        Stack() {
          YuyuIcon({ icon: 'drag', iconSize: 20, tint: this.palette.faint });
        }
        .width(44).height(54)
        .accessibilityGroup(true).accessibilityText(this.words().reorder + this.nameOf(item))
        .bindMenu([
          { value: this.words().moveUp, enabled: this.handIndexOf(item.id) > 0, action: (): void => this.nudge(item.id, -1) },
          { value: this.words().moveDown, enabled: this.handIndexOf(item.id) < count - 1, action: (): void => this.nudge(item.id, 1) },
        ]);
      }.width('100%').constraintSize({ minHeight: 54 });
    }
    .width('100%').backgroundColor(this.palette.raised)
    .borderRadius({
      topLeft: first ? 14 : 0, topRight: first ? 14 : 0,
      bottomLeft: last ? 14 : 0, bottomRight: last ? 14 : 0,
    });
  }

  @Builder
  private OtherRow(item: RemoteDesktopShortcut, first: boolean, last: boolean) {
    Column() {
      if (!first) {
        Divider().strokeWidth(0.5).color(this.palette.lineSubtle).margin({ left: 50 });
      }
      Row() {
        Stack() {
          YuyuIcon({ icon: 'plus-circle', iconSize: 22, tint: this.palette.ink2 });
        }
        .width(48).height(54)
        .accessibilityGroup(true).accessibilityText(this.words().pin + this.nameOf(item))
        .onClick((): void => this.pin(item.id));
        Row({ space: 8 }) {
          if (item.key !== undefined && !item.name) {
            Row() {
              DesktopShortcutFace({
                language: this.language, os: this.os, item: item,
                iconSize: 18, gap: 3, fontSize: 16, maxFontScale: 1.3,
                fontWeight: FontWeight.Normal, tint: this.palette.ink,
                singleLine: false, maxWidth: this.otherFaceWidth(false), textAlign: TextAlign.Start,
              });
            }.layoutWeight(1);
          } else {
            Text(this.nameOf(item)).layoutWeight(1).fontSize(16).fontColor(this.palette.ink)
              .wordBreak(WordBreak.BREAK_ALL);
            DesktopShortcutFace({
              language: this.language, os: this.os, item: item,
              iconSize: 15, gap: 3, fontSize: 14, maxFontScale: 1.3,
              fontWeight: FontWeight.Normal, tint: this.palette.ink2,
              singleLine: false, maxWidth: this.otherFaceWidth(true), textAlign: TextAlign.End,
            }).constraintSize({ maxWidth: '50%' });
          }
        }
        .layoutWeight(1).constraintSize({ minHeight: 54 }).padding({ right: 14, top: 6, bottom: 6 })
        .accessibilityGroup(true).accessibilityText(desktopShortcutA11y(this.language, this.os, item))
        .onClick((): void => this.openEdit(item, false));
      }.width('100%').constraintSize({ minHeight: 54 });
    }
    .width('100%').backgroundColor(this.palette.raised)
    .borderRadius({
      topLeft: first ? 14 : 0, topRight: first ? 14 : 0,
      bottomLeft: last ? 14 : 0, bottomRight: last ? 14 : 0,
    });
  }

  @Builder
  private ManageList() {
    List() {
      if (this.groups().hand.length > 0) {
        ListItem() {
          Text(this.words().atHand).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
            .width('100%').padding({ left: 4, top: 4, bottom: 8 });
        }
        ForEach(this.groups().hand, (item: RemoteDesktopShortcut, index: number) => {
          ListItem() {
            this.HandRow(item, index === 0, index === this.groups().hand.length - 1, this.groups().hand.length);
          }
        }, (item: RemoteDesktopShortcut, index: number): string => 'h:' + this.language + this.os + ':' + index + ':' + this.groups().hand.length + ':' + JSON.stringify(item))
          .onMove((from: number, to: number): void => this.move(from, to));
      }
      if (this.groups().others.length > 0) {
        ListItem() {
          Text(this.words().others).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
            .width('100%').padding({ left: 4, top: this.groups().hand.length > 0 ? 18 : 4, bottom: 8 });
        }
        ListItem() {
          Column() {
            ForEach(this.groups().others, (item: RemoteDesktopShortcut, index: number) => {
              this.OtherRow(item, index === 0, index === this.groups().others.length - 1);
            }, (item: RemoteDesktopShortcut, index: number): string => 'o:' + this.language + this.os + ':' + (index === 0) + ':' + (index === this.groups().others.length - 1) + ':' + JSON.stringify(item));
          }.width('100%');
        }
      }
    }
    .width('100%').layoutWeight(1).padding({ left: 16, right: 16, top: 4 })
    .contentEndOffset(this.bottom + 16).scrollBar(BarState.Off)
    .enabled(this.status === 'ready').opacity(this.status === 'ready' ? 1 : 0.45);
  }

  build() {
    Column() {
      Column().width(36).height(5).borderRadius(3)
        .backgroundColor(this.editing ? Color.Transparent : this.palette.lineStrong)
        .visibility(this.editing ? Visibility.Hidden : Visibility.Visible)
        .margin({ top: 7 });
      if (this.editing) {
        DesktopShortcutEditor({
          language: this.language, os: this.os, stored: this.items,
          targetId: this.targetId, initialCode: this.draftCode, initialModifiers: this.draftModifiers,
          initialName: this.draftName, initialHand: this.draftHand, initialNameEdited: this.draftNameEdited,
          bottom: this.bottom, palette: this.palette, status: this.status,
          submitError: this.editError,
          deletedElsewhere: this.deletedElsewhere,
          showDeletedNotice: this.showDeletedNotice,
          onClearError: (): void => {
            this.editError = '';
            this.showDeletedNotice = false;
          },
          onRetry: (): void => this.onRetry(),
          onCancel: (): void => this.setEditing(false),
          onSave: (draft: ShortcutDraft): void => this.saveDraft(draft),
          onDelete: (): void => this.deleteEditing(),
        }).layoutWeight(1);
      } else if (this.status === 'reading' || this.status === 'failed') {
        this.Header();
        Stack() {
          if (this.status === 'reading') {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 20 });
          } else {
            Text(this.words().failed).fontSize(16).fontColor(this.palette.danger)
              .constraintSize({ minHeight: 44, minWidth: 44 }).textAlign(TextAlign.Center)
              .onClick((): void => this.onRetry());
          }
        }.width('100%').layoutWeight(1);
      } else {
        this.Header();
        this.ManageList();
      }
    }
    .width('100%').height(Math.min(this.sheetHeight, this.editing ? 820 : 780))
    .backgroundColor(this.palette.tray).borderRadius({ topLeft: 26, topRight: 26 }).clip(true)
    .hitTestBehavior(HitTestMode.BLOCK_HIERARCHY)
    .onAreaChange((_old: Area, next: Area): void => {
      const w = Number(next.width);
      if (w > 0 && Math.abs(w - this.sheetWidth) >= 1) this.sheetWidth = w;
    });
  }
}
