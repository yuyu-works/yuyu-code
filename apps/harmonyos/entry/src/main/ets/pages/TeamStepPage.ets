import { PageTitleBar } from '../components/PageTitleBar';
import { TeamRow } from '../components/TeamParts';
import { YuyuButton, YuyuButtonStyle } from '../components/YuyuControls';
import { ThemePalette } from '../theme/Palette';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { TeamStepButton, TeamStepFact, TeamStepRow, TeamStepView } from '../yuyu/YuyuTeamFlow';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

@Component
export struct TeamStepPage {
  @Prop @Watch('queueDigitFocus') view: TeamStepView;
  @Prop palette: ThemePalette;
  @Prop language: string = 'zh-CN';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop inviteText: string = '';
  onInviteText: (text: string) => void = () => {};
  code: () => string = () => '';
  onPress: (act: string, id: string) => void = () => {};
  onType: (text: string) => void = () => {};
  onErase: () => void = () => {};
  onGroup: (index: number) => void = () => {};
  onBack: () => void = () => {};

  private style(button: TeamStepButton): YuyuButtonStyle {
    return button.look === 'text' ? 'ghost' : button.look;
  }

  private readonly laidOutDigitGroups: Set<number> = new Set<number>();
  private focusedDigitGroup: number = -1;
  private digitFocusTimer: number = -1;
  private isVisible: boolean = false;

  aboutToAppear(): void {
    this.isVisible = true;
  }

  aboutToDisappear(): void {
    this.isVisible = false;
    clearTimeout(this.digitFocusTimer);
    this.digitFocusTimer = -1;
    this.laidOutDigitGroups.clear();
    this.focusedDigitGroup = -1;
  }

  queueDigitFocus(): void {
    const entry = this.view.entry;
    if (entry === null || entry.isOff || this.view.question !== null) {
      this.focusedDigitGroup = -1;
      return;
    }
    if (!this.isVisible || this.focusedDigitGroup === entry.active || this.digitFocusTimer !== -1 ||
      !this.laidOutDigitGroups.has(entry.active)) {
      return;
    }
    this.digitFocusTimer = setTimeout((): void => {
      this.digitFocusTimer = -1;
      const current = this.view.entry;
      if (!this.isVisible || current === null || current.isOff || this.view.question !== null ||
        this.focusedDigitGroup === current.active || !this.laidOutDigitGroups.has(current.active)) {
        return;
      }
      try {
        this.getUIContext().getFocusController().requestFocus(`team-digits-${current.active}`);
        this.focusedDigitGroup = current.active;
      } catch {
        // The window may still be changing. A later layout or view update can retry.
      }
    }, 0);
  }

  private forgetDigitLayout(index: number): void {
    this.laidOutDigitGroups.delete(index);
    if (this.focusedDigitGroup === index) this.focusedDigitGroup = -1;
  }

  private changeDigits(index: number, text: string): void {
    const entry = this.view.entry;
    if (entry === null || entry.isOff) return;
    const before = entry.groups[index];
    if (text === before) return;
    this.onGroup(index);
    if (text.length < before.length) {
      this.onErase();
    } else {
      this.onType(text.startsWith(before) ? text.slice(before.length) : text);
    }
  }

  @Builder
  private Copy(text: () => string) {
    if (text().length > 0) {
      Text(text())
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .width('100%');
    }
  }

  @Builder
  private Action(button: TeamStepButton) {
    YuyuButton({
      text: button.label,
      buttonStyle: this.style(button),
      enabledState: !button.isOff,
      icon: button.icon,
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onTap: (): void => {
        if (button.act === 'preview-input') {
          const text = this.inviteText;
          this.inviteText = '';
          this.onInviteText('');
          this.onPress(button.act, text);
        } else {
          this.onPress(button.act, button.id);
        }
      },
    });
  }

  @Builder
  private Digits() {
    Row({ space: 8 }) {
      ForEach(this.view.entry?.groups.map((_group: string, index: number): number => index) ?? [], (index: number) => {
        TextInput({ text: this.view.entry?.groups[index] ?? '' })
          .id(`team-digits-${index}`)
          .type(InputType.Number)
          .enabled(this.view.entry?.isOff === false && index <= (this.view.entry?.active ?? -1))
          .fontFamily(MONO_FONT_FAMILY)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center)
          .backgroundColor(this.view.entry?.results[index] === 'wrong' ? this.palette.dangerTint : this.palette.subtle)
          .layoutWeight(1)
          .onAreaChange((_oldArea: Area, area: Area): void => {
            if (typeof area.width === 'number' && area.width > 0 &&
              typeof area.height === 'number' && area.height > 0) {
              this.laidOutDigitGroups.add(index);
              this.queueDigitFocus();
            } else {
              this.forgetDigitLayout(index);
            }
          })
          .onDisAppear((): void => this.forgetDigitLayout(index))
          .onFocus((): void => this.onGroup(index))
          .onChange((text: string): void => this.changeDigits(index, text));
      }, (index: number): string => String(index));
    }
    this.Copy((): string => this.view.entry?.hint ?? '');
    this.Copy((): string => this.view.entry?.timeLeft ?? '');
  }

  @Builder
  private Body() {
    Column({ space: 14 }) {
      Text(this.view.title)
        .fontSize(scaledFont(23, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .accessibilityGroup(true)
        .accessibilityDescription(this.view.call)
        .width('100%');
      this.Copy((): string => this.view.text);
      if (this.view.id === 'invite-entry') {
        TextInput({ text: this.inviteText })
          .maxLength(2048)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onChange((value: string): void => {
            this.inviteText = value;
            this.onInviteText(value);
          });
      }
      if (this.view.hasCode && this.code().length > 0) {
        QRCode(this.code())
          .width(194)
          .height(194);
      }
      if (this.view.digits.length > 0) {
        Text(this.view.digits.join('  '))
          .fontFamily(MONO_FONT_FAMILY)
          .fontSize(scaledFont(25, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .width('100%');
      }
      if (this.view.entry !== null) {
        this.Digits();
      }
      ForEach(this.view.facts, (fact: TeamStepFact) => {
        Column({ space: 4 }) {
          this.Copy((): string => fact.name);
          this.Copy((): string => fact.fingerprint.length > 0 ? fact.fingerprint : fact.value);
          this.Copy((): string => fact.note);
        }
        .width('100%');
      }, (fact: TeamStepFact, index: number): string => `${index}:${JSON.stringify(fact)}`);
      ForEach(this.view.rows, (row: TeamStepRow) => {
        TeamRow({
          icon: row.icon, personId: row.personId, person: row.person, title: row.title,
          detail: row.detail, badge: row.button, opens: true, palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onOpen: (): void => this.onPress(row.act, row.id),
        });
      }, (row: TeamStepRow): string => JSON.stringify(row));
      this.Copy((): string => this.view.wait);
      this.Copy((): string => this.view.remark);
      ForEach(this.view.notes, (note: string) => { this.Copy((): string => note); }, (note: string): string => note);
      ForEach(this.view.buttons, (button: TeamStepButton) => {
        this.Action(button);
      }, (button: TeamStepButton): string => JSON.stringify(button));
      this.Copy((): string => this.view.below);
    }
    .width('100%')
    .constraintSize({ maxWidth: 480 })
    .padding(24)
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private Question() {
    Column({ space: 14 }) {
      this.Copy((): string => this.view.question?.title ?? '');
      this.Copy((): string => this.view.question?.text ?? '');
      YuyuButton({
        text: this.view.question?.yes ?? '', palette: this.palette, buttonStyle: 'danger', textSizeIndex: this.textSizeIndex,
        onTap: (): void => this.onPress('yes', ''),
      });
      YuyuButton({
        text: this.view.question?.no ?? '', palette: this.palette, buttonStyle: 'subtle', textSizeIndex: this.textSizeIndex,
        onTap: (): void => this.onPress('no', ''),
      });
    }
    .width('100%')
    .constraintSize({ maxWidth: 420 })
    .padding(24)
    .backgroundColor(this.palette.app)
    .borderRadius(20);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        if (!this.view.isCard) {
          PageTitleBar({
            title: '', backLabel: yuyuInstanceCopy(this.language).serverCancel,
            leadingIcon: this.view.hasBack ? 'back' : 'close',
            palette: this.palette, isDark: this.isDark, textStep: this.textSizeIndex,
            topInset: this.topInset, onBack: (): void => this.onBack(),
          });
        }
        Scroll() {
          this.Body();
        }
        .width('100%')
        .layoutWeight(this.view.isCard ? 0 : 1)
        .padding({ bottom: this.view.isCard ? 0 : this.bottomInset });
      }
      .width('100%')
      .constraintSize({ maxWidth: this.view.isCard ? 420 : 4096 })
      .constraintSize({ maxHeight: this.view.isCard ? '85%' : '100%' })
      .backgroundColor(this.palette.app)
      .borderRadius(this.view.isCard ? 20 : 0)
      .enabled(this.view.question === null);

      if (this.view.question !== null) {
        Column() {
          this.Question();
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.palette.scrim);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.scrim);
  }
}
