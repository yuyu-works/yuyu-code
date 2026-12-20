// Horizontal scrolling terminal accessory KeyBar matching Kettu for iOS KeyBar.swift:
// esc, tab, ctrl (tap one-shot / long-press lock), alt (one-shot), arrows (DECCKM-aware),
// quick ^C / ^D / ^Z, and all 15 shell symbol keys (| ~ / - _ : { } [ ] < > $ * &).

import {
  applyTerminalModifiers,
  encodeTerminalSpecialKey,
  TERMINAL_KEYBAR_SYMBOLS,
} from '@yuyu/kit';
import type { TerminalSpecialKey } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY } from '../theme/Typography';

@Component
export struct TerminalKeyBar {
  @Prop palette: ThemePalette;
  @Prop appCursorKeys: boolean = false;
  @Link ctrlActive: boolean;
  @Link ctrlLocked: boolean;
  @Link altActive: boolean;
  onSendBytes: (data: string) => void = () => {};

  private sendSpecial(key: TerminalSpecialKey): void {
    this.onSendBytes(encodeTerminalSpecialKey(key, this.appCursorKeys));
  }

  private sendSymbol(sym: string): void {
    const out = applyTerminalModifiers(sym, this.ctrlActive || this.ctrlLocked, this.altActive);
    if (!this.ctrlLocked) this.ctrlActive = false;
    this.altActive = false;
    this.onSendBytes(out);
  }

  @Builder
  private KeyCap(label: string, active: boolean, onTap: () => void) {
    Text(label)
      .fontSize(13)
      .fontFamily(MONO_FONT_FAMILY)
      .fontWeight(active ? 600 : FontWeight.Medium)
      .fontColor(active ? this.palette.primaryInk : this.palette.ink)
      .constraintSize({ minWidth: 40, minHeight: 34 })
      .padding({ left: 9, right: 9 })
      .textAlign(TextAlign.Center)
      .borderRadius(8)
      .backgroundColor(active ? this.palette.primaryBg : this.palette.card)
      .border({ width: 0.5, color: active ? this.palette.control : this.palette.line })
      .onClick((): void => onTap());
  }

  build() {
    Scroll() {
      Row({ space: 6 }) {
        this.KeyCap('esc', false, (): void => this.sendSpecial('esc'));
        this.KeyCap('tab', false, (): void => this.sendSpecial('tab'));
        Text(this.ctrlLocked ? 'CTRL' : 'ctrl')
          .fontSize(13)
          .fontFamily(MONO_FONT_FAMILY)
          .fontWeight((this.ctrlActive || this.ctrlLocked) ? 600 : FontWeight.Medium)
          .fontColor((this.ctrlActive || this.ctrlLocked) ? this.palette.primaryInk : this.palette.ink)
          .constraintSize({ minWidth: 44, minHeight: 34 })
          .padding({ left: 9, right: 9 })
          .textAlign(TextAlign.Center)
          .borderRadius(8)
          .backgroundColor((this.ctrlActive || this.ctrlLocked) ? this.palette.primaryBg : this.palette.card)
          .border({ width: 0.5, color: (this.ctrlActive || this.ctrlLocked) ? this.palette.control : this.palette.line })
          .onClick((): void => {
            if (this.ctrlLocked) {
              this.ctrlLocked = false;
              this.ctrlActive = false;
            } else {
              this.ctrlActive = !this.ctrlActive;
            }
          })
          .gesture(LongPressGesture({ duration: 400 }).onAction((): void => {
            this.ctrlLocked = !this.ctrlLocked;
            this.ctrlActive = this.ctrlLocked;
          }));
        this.KeyCap('alt', this.altActive, (): void => { this.altActive = !this.altActive; });
        this.KeyCap('^C', false, (): void => this.sendSpecial('ctrl_c'));
        this.KeyCap('^D', false, (): void => this.sendSpecial('ctrl_d'));
        this.KeyCap('^Z', false, (): void => this.sendSpecial('ctrl_z'));
        this.KeyCap('←', false, (): void => this.sendSpecial('left'));
        this.KeyCap('↓', false, (): void => this.sendSpecial('down'));
        this.KeyCap('↑', false, (): void => this.sendSpecial('up'));
        this.KeyCap('→', false, (): void => this.sendSpecial('right'));
        ForEach(TERMINAL_KEYBAR_SYMBOLS, (sym: string) => {
          this.KeyCap(sym, false, (): void => this.sendSymbol(sym));
        }, (sym: string): string => `sym-${sym}`);
      }
      .padding({ left: 6, right: 6 })
      .alignItems(VerticalAlign.Center);
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .width('100%')
    .height(46)
    .backgroundColor(this.palette.subtle)
    .border({ width: { top: 0.5 }, color: this.palette.line });
  }
}
