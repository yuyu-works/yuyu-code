import { publishedArtifactShortUrl } from '@yuyu/kit';
import type { ShareAccess } from '@yuyu/kit';
import { TurnDots } from '../../components/TurnDots';
import { YuyuButton } from '../../components/YuyuControls';
import { YuyuIcon } from '../../components/YuyuIcon';
import { SYSTEM_FONT_SCALE_KEY, WINDOW_HEIGHT_KEY, WINDOW_WIDTH_KEY } from '../../entryability/EntryAbility';
import { showAppAlert } from '../../state/AppAlert';
import { DrawerSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { accessChange, actionLevel, canSend } from './SharePage';
import type { Destination, ShareAction, Sub } from './SharePage';
import { buttonName, explanation, heading, levelHint, levelName, notice, readProblem, subtitle } from './SharePageText';
import { caption, showPicture } from './ShareLayout';
import type { Caption } from './ShareLayout';
import { ShareLevels } from './ShareLevels';
import { ShareMotion } from './ShareMotion';
import { SharePicture } from './SharePicture';
import type { ShareItemKind, ShareSnapshot } from './ShareSession';

@Component
export struct SharePageView {
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop @Watch('resize') step: number = 2;
  @Prop @Watch('resize') zh: boolean = false;
  @Prop @Watch('resize') still: boolean = false;
  @Prop title: string = '';
  @Prop computer: string = '';
  @Prop kind: string = 'page';
  @Prop now: number = 0;
  @Prop @Watch('snapshotChanged') snapshot: ShareSnapshot;
  @StorageProp(WINDOW_WIDTH_KEY) @Watch('resize') screen: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) @Watch('resize') room: number = 800;
  @StorageProp(SYSTEM_FONT_SCALE_KEY) @Watch('resize') systemScale: number = 1;
  @State @Watch('resize') private widthVp: number = 390;
  @State private pictureInk: string = '';
  @State private passwordHeight: number = 0;
  @State private copied: number = -1;
  @State private copiedSensitive: boolean = false;
  @State private problem: string = '';
  private targetHeight: number = 0;
  private disclosure: ShareMotion = new ShareMotion();
  private previousSerial: number = -1;
  private pressed: number = -1;
  private timer: number = -1;
  private visible: boolean = true;
  private asking: boolean = false;
  onClose: () => void = () => {};
  onRefresh: () => void = () => {};
  onSettings: () => void = () => {};
  onOpen: (serial: number) => void = () => {};
  onChoose: (serial: number, choice: ShareAccess | Destination) => void = () => {};
  onAct: (serial: number, action: ShareAction, confirmed: boolean) => void = () => {};
  onItem: (serial: number, kind: ShareItemKind) => Promise<boolean> = async (): Promise<boolean> => false;

  aboutToAppear(): void {
    this.previousSerial = this.snapshot.serial;
    this.resize();
  }

  private snapshotChanged(): void {
    if (this.previousSerial !== this.snapshot.serial) this.problem = '';
    this.previousSerial = this.snapshot.serial;
    if (!this.painted()) this.pictureInk = '';
    const next = this.codeHeight();
    if (next === this.targetHeight) return;
    if (this.still || this.snapshot.plan.levels === 'none') {
      this.resize();
      return;
    }
    this.targetHeight = next;
    const start = this.passwordHeight;
    this.disclosure.play(this.getUIContext(), 350, (progress: number): void => {
      this.passwordHeight = start + (next - start) * progress;
    });
  }

  private resize(): void {
    if (!this.painted()) this.pictureInk = '';
    this.disclosure.stop();
    this.targetHeight = this.codeHeight();
    this.passwordHeight = this.targetHeight;
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.disclosure.stop();
    if (this.timer >= 0) clearTimeout(this.timer);
  }

  private token(): number {
    const id = this.pressed < 0 ? this.snapshot.serial : this.pressed;
    this.pressed = -1;
    return id;
  }

  private act(action: ShareAction, serial: number): void {
    if (serial !== this.snapshot.serial || this.asking || !this.visible) return;
    this.problem = '';
    const level = actionLevel(action);
    if (!this.snapshot.plan.link && level) {
      this.onChoose(serial, level);
      return;
    }
    const stop = action === 'unpublish';
    if (!stop && action !== 'access:public') {
      this.onAct(serial, action, false);
      return;
    }
    this.asking = true;
    showAppAlert(this.getUIContext(), {
      title: stop ? (this.zh ? '取消发布？' : 'Unpublish this page?') : (this.zh ? '改为公开？' : 'Make this page public?'),
      message: stop ? (this.zh ? '取消发布会删除网上的页面，之前的链接将失效。' :
        'The published page will be deleted and its link will stop working.') : levelHint('public', this.zh),
      primaryButton: { value: this.zh ? '取消' : 'Cancel', action: (): void => { this.asking = false; } },
      secondaryButton: { value: stop ? (this.zh ? '取消发布' : 'Unpublish') : (this.zh ? '改为公开' : 'Make public'),
        action: (): void => { this.asking = false; this.onAct(serial, action, true); } }
    }, (): boolean => this.visible && this.snapshot.serial === serial,
    (): void => { this.asking = false; this.act(action, serial); });
  }

  private async transfer(kind: ShareItemKind, token: number): Promise<void> {
    if (token !== this.snapshot.serial) return;
    const sensitive = kind === 'code' || (kind === 'copy' && this.snapshot.plan.buttons[0] === 'copyLinkAndCode');
    const ok = await this.onItem(token, kind);
    if (!this.visible || token !== this.snapshot.serial) return;
    this.problem = '';
    if (!ok) {
      this.problem = kind === 'send' ? (this.zh ? '没能打开系统分享。' : 'Couldn’t open the share panel.') :
        (this.zh ? '复制失败，请再试一次。' : 'Couldn’t copy. Try again.');
    } else if (kind !== 'send') {
      if (this.timer >= 0) clearTimeout(this.timer);
      this.copiedSensitive = sensitive;
      this.copied = token;
      this.timer = setTimeout((): void => { this.copied = -1; }, sensitive ? 4000 : 2000);
    }
  }

  private primary(): void {
    const token = this.token();
    if (token !== this.snapshot.serial) return;
    switch (this.snapshot.plan.buttons[0]) {
      case 'publish': this.act('publish', token); break;
      case 'retry': if (this.snapshot.data.failed) this.act(this.snapshot.data.failed.what, token); break;
      case 'openSharingSettings': this.onSettings(); break;
      case 'refresh': this.onRefresh(); break;
      case 'copyLink':
      case 'copyLinkAndCode': void this.transfer('copy', token); break;
    }
  }

  private scaleFactor(): number {
    return scaledFont(100, this.step) * this.systemScale / 100;
  }

  private inset(): number { return this.widthVp < 400 ? 16 : 20; }
  private inner(): number { return this.widthVp - this.inset() * 2; }
  private large(): boolean { return this.scaleFactor() > 1.22 || this.inner() < 305; }

  private painted(): boolean {
    return !!this.snapshot.plan.scene && showPicture(this.widthVp, this.screen, this.room, this.step, this.scaleFactor());
  }

  private metrics(): Caption {
    return caption(this.widthVp, this.scaleFactor(), this.zh, this.snapshot.plan.head, this.snapshot.plan.sub.length);
  }

  private ink(): string {
    return this.painted() && this.pictureInk ? this.pictureInk : this.palette.ink;
  }

  private row(index: number): Sub[] {
    return this.snapshot.plan.sub[index] ?? [];
  }

  private line(index: number, compact: boolean): string {
    return this.row(index).map((part: Sub): string =>
      subtitle(part, this.snapshot.data, this.now, this.zh, compact)).join('  ');
  }

  private compact(index: number): boolean {
    if (!this.painted() || this.row(index)[0] !== 'version') return false;
    return this.row(index).length > 1 || this.line(index, false).length * (this.zh ? 0.89 : 0.51) *
      this.metrics().small > this.metrics().subWidth;
  }

  private fitted(): boolean {
    return this.painted() && (this.snapshot.plan.head === 'code' || this.snapshot.plan.head === 'public');
  }

  @Builder
  private Subtitle(index: number) {
    if (this.row(index).length > 0) {
      Row({ space: this.painted() ? 4 : 6 }) {
        if (this.row(index)[0] !== 'watching') {
          Text(subtitle(this.row(index)[0], this.snapshot.data, this.now, this.zh, this.compact(index)))
            .fontColor(this.painted() ? this.ink() : this.palette.ink2)
            .fontSize(this.painted() ? this.metrics().small / this.systemScale : scaledFont(15, this.step))
            .minFontSize(this.fitted() ? 8 / this.systemScale : undefined)
            .maxFontSize(this.fitted() ? this.metrics().small / this.systemScale : undefined)
            .maxLines(this.fitted() ? 1 : undefined).flexShrink(1);
        }
        if (this.row(index).includes('watching')) {
          YuyuIcon({ icon: 'eye', iconSize: this.painted() ? Math.min(16, this.metrics().subLine * 0.82) : 16,
            tint: this.painted() ? this.ink() : this.palette.ink2 });
        }
        if (this.row(index)[0] === 'watching' || this.row(index).length > 1) {
          Text(subtitle(this.row(index).includes('watching') ? 'watching' : 'auto',
            this.snapshot.data, this.now, this.zh, this.compact(index)))
            .fontColor(this.painted() ? this.ink() : this.palette.ink2)
            .fontSize(this.painted() ? this.metrics().small / this.systemScale : scaledFont(15, this.step))
            .minFontSize(this.fitted() ? 8 / this.systemScale : undefined)
            .maxFontSize(this.fitted() ? this.metrics().small / this.systemScale : undefined)
            .maxLines(this.fitted() ? 1 : undefined).flexShrink(1);
        }
      }
      .width(this.painted() ? this.metrics().subWidth : '100%')
      .height(this.fitted() ? this.metrics().subLine : undefined)
      .constraintSize({ minHeight: this.painted() ? this.metrics().subLine : 0 })
      .accessibilityGroup(true).accessibilityText(this.line(index, false));
    }
  }

  @Builder
  private CaptionBlock() {
    Column() {
      Text(heading(this.snapshot.plan.head, this.snapshot.data, this.zh))
        .fontColor(this.ink())
        .fontSize(this.painted() ? this.metrics().size / this.systemScale : scaledFont(26, this.step))
        .fontWeight(FontWeight.Bold)
        .lineHeight(this.painted() ? this.metrics().line : undefined)
        .minFontSize(this.painted() ? this.metrics().size * 0.65 / this.systemScale : undefined)
        .maxFontSize(this.painted() ? this.metrics().size / this.systemScale : undefined)
        .maxLines(this.painted() ? (heading(this.snapshot.plan.head, this.snapshot.data, this.zh).includes('\n') ? 2 : 1) : undefined)
        .width(this.painted() ? this.metrics().titleWidth : '100%')
        .accessibilityText(heading(this.snapshot.plan.head, this.snapshot.data, this.zh))
        .margin({ bottom: this.painted() ? this.metrics().gap : 6 });
      this.Subtitle(0);
      this.Subtitle(1);
      this.Subtitle(2);
    }
    .alignItems(HorizontalAlign.Start)
    .padding(this.painted() ? { left: this.metrics().left, top: this.metrics().top } :
      { left: this.inset(), right: this.inset(), top: 74, bottom: 18 });
  }

  @Builder
  private Header() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.painted()) {
        SharePicture({ dark: this.dark, still: this.still, scene: this.snapshot.plan.scene!,
          sunset: this.snapshot.plan.sub.length > 1, onInk: (color: string): void => { this.pictureInk = color; } });
      }
      if (this.snapshot.plan.head) {
        this.CaptionBlock();
      } else if (this.snapshot.availability === 'loading') {
        Row() {
          TurnDots({ phase: 'read', dotGridSize: 30, color: this.palette.ink2, reduceMotion: this.still });
        }.width('100%').height(180).justifyContent(FlexAlign.Center)
        .accessibilityGroup(true).accessibilityText(this.zh ? '正在加载' : 'Loading');
      } else {
        Text(readProblem(this.snapshot, this.zh)).fontColor(this.palette.ink)
          .fontSize(scaledFont(16, this.step)).width('100%')
          .padding({ left: this.inset(), right: this.inset(), top: 76 });
      }
      Row().width(36).height(5).borderRadius(3).backgroundColor(this.painted() ? '#D9FFFFFF' : this.palette.lineStrong)
        .position({ x: '50%', y: 7 }).markAnchor({ x: 18 });
      Row() {
        YuyuIcon({ icon: 'close', iconSize: 17, tint: this.painted() ? '#1f1f1f' : this.palette.ink });
      }.width(44).height(44).borderRadius(22).justifyContent(FlexAlign.Center)
      .backgroundColor(this.painted() ? '#EBFFFFFF' : this.palette.subtle).position({ x: 16, y: 18 })
      .responseRegion({ x: -2, y: -2, width: 48, height: 48 })
      .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.zh ? '关闭' : 'Close')
      .onClick((): void => this.onClose());
    }.width('100%').margin({ bottom: this.painted() ? (this.snapshot.plan.link ? -26 : -4) : 0 });
  }

  @Builder
  private Link() {
    Row({ space: 12 }) {
      Row() {
        YuyuIcon({ icon: this.kind === 'document' ? 'doc' : this.kind === 'page' ? 'artifacts' : 'file',
          iconSize: 24, tint: this.palette.ink2 });
      }.width(46).height(46).borderRadius(11).backgroundColor(this.palette.subtle)
      .justifyContent(FlexAlign.Center).accessibilityLevel('no');
      Column({ space: 3 }) {
        Text(this.title).fontSize(scaledFont(17, this.step)).fontWeight(600).fontColor(this.palette.ink)
          .maxLines(this.large() ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(publishedArtifactShortUrl(this.snapshot.data.page?.url ?? ''))
          .fontSize(scaledFont(14, this.step)).fontColor(this.palette.ink3)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER)
          .accessibilityDescription(buttonName('copyLink', this.zh))
          .gesture(LongPressGesture().onAction((): void => { void this.transfer('link', this.token()); }));
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      if (this.snapshot.plan.open) {
        Text(this.zh ? '打开' : 'Open').fontSize(scaledFont(14, this.step)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
          .padding({ top: 7, bottom: 7, left: 13, right: 13 }).borderRadius(10)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.onOpen(this.token()));
      }
    }.width('100%');
  }

  private messageAction(): string {
    if (this.snapshot.plan.notice === 'failed') return buttonName('retry', this.zh);
    if (this.snapshot.plan.notice === 'newer') return this.zh ? '更新' : 'Update';
    if (this.snapshot.plan.notice === 'accessUnconfirmed' ||
      (this.snapshot.plan.refreshProblem && !this.snapshot.plan.buttons.includes('refresh'))) return buttonName('refresh', this.zh);
    return '';
  }

  private noticeAction(): void {
    const token = this.token();
    if (token !== this.snapshot.serial) return;
    if (this.snapshot.plan.notice === 'newer') this.act('update', token);
    else if (this.snapshot.plan.notice === 'failed' && this.snapshot.data.failed) this.act(this.snapshot.data.failed.what, token);
    else this.onRefresh();
  }

  @Builder
  private NoticeBlock() {
    Flex({ direction: this.large() ? FlexDirection.Column : FlexDirection.Row, alignItems: this.large() ? ItemAlign.Start : ItemAlign.Center }) {
      Column({ space: 3 }) {
        Text(this.problem || notice(this.snapshot, this.computer, this.zh).title)
          .fontSize(scaledFont(15, this.step)).fontColor(this.palette.ink);
        if (!this.problem && notice(this.snapshot, this.computer, this.zh).detail) {
          Text(notice(this.snapshot, this.computer, this.zh).detail ?? '')
            .fontSize(scaledFont(13, this.step)).fontColor(this.palette.ink2);
        }
        if (!this.problem && this.snapshot.plan.refreshProblem &&
          (this.snapshot.plan.notice === 'newer' || this.snapshot.plan.notice === 'failed')) {
          Text(buttonName('refresh', this.zh)).fontSize(scaledFont(14, this.step)).fontColor(this.palette.control)
            .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.onRefresh());
        }
      }.alignItems(HorizontalAlign.Start).flexShrink(1).flexGrow(this.large() ? 0 : 1);
      if (!this.problem && this.messageAction()) {
        Text(this.messageAction()).fontSize(scaledFont(14, this.step)).fontColor(this.palette.onFill)
          .backgroundColor(this.palette.inkFill).borderRadius(10).padding({ top: 7, bottom: 7, left: 13, right: 13 })
          .margin({ left: this.large() ? 0 : 10, top: this.large() ? 8 : 0 }).flexShrink(0)
          .enabled(!this.snapshot.data.doing).accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => this.noticeAction());
      }
    }.width('100%').backgroundColor(this.palette.subtle).borderRadius(14).padding(12).margin({ top: 16 })
    .transition(TransitionEffect.OPACITY.animation({ duration: this.still ? 0 : 200 }));
  }

  @Builder
  private Target(value: Destination) {
    Text(value === 'cloudflare' ? 'Cloudflare' : this.zh ? '鱼鱼 Code' : 'Yuyu Code')
      .fontSize(scaledFont(13, this.step)).fontWeight(FontWeight.Medium)
      .fontColor(this.snapshot.data.target === value ? this.palette.ink : this.palette.ink2)
      .padding({ top: 8, bottom: 8, left: 8, right: 8 }).textAlign(TextAlign.Center)
      .backgroundColor(this.snapshot.data.target === value ? this.palette.raised : Color.Transparent)
      .borderRadius(9).layoutWeight(1).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilitySelected(this.snapshot.data.target === value)
      .onClick((): void => this.onChoose(this.token(), value));
  }

  @Builder
  private Targets() {
    Flex({ direction: this.large() ? FlexDirection.Column : FlexDirection.Row,
      justifyContent: FlexAlign.SpaceBetween, alignItems: this.large() ? ItemAlign.Start : ItemAlign.Center }) {
      Text(this.zh ? '发布到' : 'Publish to').fontSize(scaledFont(14, this.step)).fontColor(this.palette.ink2);
      Row() {
        this.Target('kettu');
        this.Target('cloudflare');
      }.width(this.large() ? '100%' : 194 * this.scaleFactor()).margin({ top: this.large() ? 9 : 0 })
      .borderRadius(11).padding(2).backgroundColor(this.palette.subtle)
      .enabled(!this.snapshot.data.doing && !this.snapshot.data.checkFailed);
    }.width('100%').margin({ top: 12 });
  }

  private wideCode(): boolean {
    return ((this.snapshot.data.page?.code?.length ?? 0) * 18 + (this.zh ? 146 : 178)) *
      this.scaleFactor() > this.inner() - 12;
  }

  private codeHeight(): number {
    if (!this.snapshot.plan.code) return 0;
    if (!this.wideCode()) return Math.max(48, 44 * this.scaleFactor());
    const lines = Math.ceil((this.snapshot.data.page?.code?.length ?? 0) * 21 * this.scaleFactor() / this.inner());
    return Math.max(80, (30 + lines * 30) * this.scaleFactor() + 12);
  }

  @Builder
  private CodeValue() {
    Text((this.snapshot.data.page?.code ?? '').toUpperCase())
      .fontSize(scaledFont(20, this.step)).fontWeight(600).letterSpacing(4).fontColor(this.palette.ink)
      .wordBreak(WordBreak.BREAK_ALL).padding({ top: 6, bottom: 6 })
      .enabled(this.snapshot.plan.buttons[0] === 'copyLinkAndCode')
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(levelName('code', this.zh) + ' ' + (this.snapshot.data.page?.code ?? '').toUpperCase().split('').join(' '))
      .accessibilityDescription(this.zh ? '复制访问密码' : 'Copy the access code')
      .onClick((): void => { void this.transfer('code', this.token()); });
  }

  @Builder
  private Password() {
    Column() {
      if (this.snapshot.plan.code) {
        Row({ space: 14 }) {
          Text(levelName('code', this.zh)).layoutWeight(1).fontSize(scaledFont(15, this.step))
            .fontColor(this.palette.ink2);
          if (!this.wideCode()) {
            this.CodeValue();
          }
          if (this.snapshot.data.doing === 'newCode') {
            Row() {
              TurnDots({ dotGridSize: 20, color: this.palette.ink2, reduceMotion: this.still });
            }.accessibilityGroup(true).accessibilityText(this.zh ? '正在换访问密码' : 'Changing access code');
          } else {
            Text(this.zh ? '换一个' : 'Change').fontSize(scaledFont(15, this.step)).fontColor(this.palette.control)
              .padding({ top: 8, bottom: 8 }).enabled(this.snapshot.plan.levels === 'on')
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => this.act('newCode', this.token()));
          }
        }.width('100%').flexShrink(0);
        if (this.wideCode()) {
          this.CodeValue();
        }
      }
    }
    .width('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
    .clip(true).height(this.passwordHeight);
  }

  private mainLabel(): string {
    if (this.copied === this.snapshot.serial) {
      if (this.copiedSensitive) {
        return this.zh ? '✓ 已复制，60 秒后清除' : '✓ Copied, clears in 60 seconds';
      }
      return this.zh ? '✓ 已复制' : '✓ Copied';
    }
    if (this.snapshot.data.doing === 'publish' && this.snapshot.data.failed) return this.zh ? '正在核实' : 'Checking status';
    return buttonName(this.snapshot.plan.buttons[0], this.zh);
  }

  private stacked(): boolean {
    return this.large() || this.step >= 4 || (!this.zh && this.inner() < 350);
  }

  @Builder
  private Primary() {
    Stack() {
      if (this.snapshot.plan.buttons[0] === 'publishing' || this.snapshot.data.doing === 'update') {
        Row({ space: 8 }) {
          TurnDots({ dotGridSize: 18, color: this.palette.onFill, reduceMotion: this.still });
          Text(this.snapshot.data.doing === 'update' ? (this.zh ? '正在更新' : 'Updating') : this.mainLabel())
            .fontColor(this.palette.onFill).fontSize(scaledFont(16, this.step));
        }
      } else if (this.scaleFactor() > 1.25 || this.copied === this.snapshot.serial ||
        (!this.zh && this.snapshot.plan.buttons[0] === 'copyLinkAndCode' && this.scaleFactor() > 1) ||
        this.snapshot.plan.buttons[0] === 'openSharingSettings') {
        Text(this.mainLabel()).fontSize(scaledFont(this.copied >= 0 ? 14 : 16, this.step))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.onFill)
          .textAlign(TextAlign.Center).padding(8).width('100%')
          .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => this.primary());
      } else {
        YuyuButton({ text: this.mainLabel(), buttonStyle: 'inkFill', textSizeIndex: this.step,
          palette: this.palette, onTap: (): void => this.primary() });
      }
    }.width('100%').constraintSize({ minHeight: 48 }).borderRadius(15).backgroundColor(this.palette.inkFill)
    .opacity(this.snapshot.data.doing === 'publish' || this.snapshot.data.doing === 'update' ? 0.55 : 1);
  }

  @Builder
  private Send() {
    Text(buttonName('send', this.zh)).fontSize(scaledFont(16, this.step)).fontWeight(FontWeight.Medium)
      .width('100%').constraintSize({ minHeight: 48 }).padding(8).textAlign(TextAlign.Center)
      .fontColor(this.palette.ink).borderRadius(15).backgroundColor(this.palette.subtle)
      .opacity(canSend(this.snapshot.plan) ? 1 : 0.5).enabled(canSend(this.snapshot.plan))
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => { void this.transfer('send', this.token()); });
  }

  @Builder
  private Unpublish() {
    if (this.snapshot.plan.unpublish !== 'none') {
      Text(this.zh ? '取消发布' : 'Unpublish').fontSize(scaledFont(15, this.step))
        .fontColor(this.palette.dangerStrong).textAlign(TextAlign.Center).width('100%')
        .padding({ top: 15, bottom: 12 }).enabled(this.snapshot.plan.unpublish === 'on')
        .opacity(this.snapshot.plan.unpublish === 'on' ? 1 : 0.45)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => this.act('unpublish', this.token()));
    }
  }

  @Builder
  private Actions() {
    // Only the outer column moves as the password row resizes. Replace Unpublish with
    // its buttons so it never interpolates from the previous layout's local offset.
    Column() {
      if (this.snapshot.plan.buttons.includes('send')) {
        if (this.stacked()) {
          Column({ space: 10 }) {
            this.Primary();
            this.Send();
          }.width('100%');
        } else {
          Row({ space: 10 }) {
            Column() { this.Primary(); }.layoutWeight(5);
            Column() { this.Send(); }.layoutWeight(4);
          }.width('100%');
        }
        this.Unpublish();
      } else {
        if (this.snapshot.plan.buttons.length > 0) {
          this.Primary();
        }
        this.Unpublish();
      }
    }.width('100%').margin({ top: this.snapshot.plan.buttons.length > 0 ? 22 : 0 });
    if (this.snapshot.plan.note === 'cdn' || this.snapshot.plan.note === 'cloudflarePublic') {
      Text(explanation('cdn', this.computer, this.zh)).fontSize(scaledFont(13, this.step))
        .fontColor(this.palette.ink3).textAlign(TextAlign.Center).width('100%').margin({ top: 12 });
    }
  }

  @Builder
  private Controls() {
    Column() {
      if (this.snapshot.plan.link) {
        this.Link();
      }
      if (this.snapshot.plan.notice || this.problem) {
        this.NoticeBlock();
      }
      if (this.snapshot.plan.publishTo) {
        this.Targets();
      }
      if (this.snapshot.plan.levels !== 'none') {
        Text(this.zh ? '谁能打开' : 'Who can open it').fontSize(scaledFont(14, this.step))
          .fontColor(this.palette.ink2).width('100%').margin({ top: 22, bottom: 9 });
        ShareLevels({ palette: this.palette, step: this.step, zh: this.zh, still: this.still,
          scaleFactor: this.scaleFactor(), selected: this.snapshot.plan.selected ?? 'private',
          enabledState: this.snapshot.plan.levels === 'on', pending: this.snapshot.plan.spinner,
          serial: this.snapshot.serial, live: this.snapshot.plan.link,
          onPick: (serial: number, level: ShareAccess): void => {
            const action = accessChange(this.snapshot.plan, level, true);
            if (action) this.act(action, serial);
          } });
        this.Password();
      }
      if (this.snapshot.plan.note && this.snapshot.plan.note !== 'cdn') {
        Text(explanation(this.snapshot.plan.note, this.computer, this.zh))
          .fontSize(scaledFont(15, this.step)).fontColor(this.palette.ink2).width('100%').margin({ top: 16 });
      }
      this.Actions();
      if (this.snapshot.availability === 'failed' || this.snapshot.availability === 'pending' ||
        this.snapshot.availability === 'unreached') {
        YuyuButton({ text: buttonName('refresh', this.zh), palette: this.palette, buttonStyle: 'inkFill',
          textSizeIndex: this.step, onTap: (): void => this.onRefresh() }).margin({ top: 16 });
      }
    }.width('100%').padding({ left: this.inset(), right: this.inset(), bottom: 20 });
  }

  private availableHeight(): number {
    return Math.max(160, this.room - 80);
  }

  private bottomSheet(): boolean {
    // Wider windows use the system's centered or anchored sheet.
    return this.screen < 600;
  }

  build() {
    // FIT_CONTENT otherwise moves the native bottom sheet on a different clock
    // from the password row. Keep its bounds fixed and lay out the card from the bottom.
    Column() {
      if (this.bottomSheet()) {
        Row().width('100%').layoutWeight(1).accessibilityLevel('no').onClick((): void => this.onClose());
      }
      Scroll() {
        Column() {
          this.Header();
          this.Controls();
        }.width('100%').onTouch((event: TouchEvent): void => {
          if (event.type === TouchType.Down) this.pressed = this.snapshot.serial;
          if (event.type === TouchType.Cancel) this.pressed = -1;
        });
      }
      .width('100%').constraintSize({ maxHeight: this.availableHeight() })
      .align(Alignment.Top).backgroundColor(this.palette.card)
      .borderRadius(this.bottomSheet() ? { topLeft: DrawerSize.cardRadius, topRight: DrawerSize.cardRadius } : 0)
      .clip(true)
      .onAreaChange((_old: Area, next: Area): void => { this.widthVp = Number(next.width); });
    }
    .width('100%').height(this.bottomSheet() ? this.availableHeight() : undefined).justifyContent(FlexAlign.End);
  }
}
