import type { PermissionScopeLevel, Routine } from '@yuyu/kit';
import { YuyuIcon } from '../../components/YuyuIcon';
import { hasRoutineFullAccess, standaloneRoutinePermissionMode } from '../../state/RoutineProtocol';
import { routineCopy, routineScopeDetail } from '../../theme/RoutineStrings';
import type { AppLanguage } from '../../theme/Strings';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { routinePermissionModeLabel, yuyuRoutineText } from '../YuyuRoutineText';
import { RoutineCardSize } from './YuyuRoutineCards';
import { RoutineSheetHeader } from './YuyuRoutineTimeSheet';

export type RoutineLevel = PermissionScopeLevel | 'full' | 'preset';

export function levelTitle(level: string, lang: AppLanguage): string {
  const zh = lang === 'zh-CN';
  if (level === 'full') return yuyuRoutineText(lang).fullAccess;
  if (level === 'read') return zh ? '只读' : 'Read only';
  if (level === 'edit') return zh ? '可以改项目' : 'Edit the project';
  if (level === 'commands') return zh ? '可以改项目并运行命令' : 'Edit the project and run commands';
  return zh ? '未知权限' : 'Unknown permission';
}

@Component
export struct YuyuRoutineLevelSheet {
  @Prop initial: Routine;
  @Prop showFull: boolean = false;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop sizeIndex: number = 2;
  @Prop error: string = '';
  onCancel: () => void = () => {};
  onSave: (value: RoutineLevel) => void = () => {};
  @State private selected: RoutineLevel | undefined = undefined;

  private preset(): string | undefined {
    return standaloneRoutinePermissionMode(this.initial);
  }

  aboutToAppear(): void {
    if (this.preset() !== undefined) {
      this.selected = 'preset';
    } else if (!this.initial.unknownScope) {
      this.selected = hasRoutineFullAccess(this.initial) ? 'full' : this.initial.scope.level;
    }
  }

  private levels(): RoutineLevel[] {
    const out: RoutineLevel[] = this.showFull ? ['read', 'edit', 'commands', 'full'] : ['read', 'edit', 'commands'];
    if (this.preset() !== undefined) out.push('preset');
    return out;
  }

  private rowTitle(level: RoutineLevel): string {
    if (level === 'preset') {
      const mode = this.preset();
      return routinePermissionModeLabel(mode, this.lang) ?? levelTitle('', this.lang);
    }
    return levelTitle(level, this.lang);
  }

  private font(n: number): number {
    return scaledFont(n, this.sizeIndex);
  }

  private save(): void {
    if (this.usable && this.selected !== undefined && this.levels().includes(this.selected)) this.onSave(this.selected);
  }

  build() {
    Column() {
      RoutineSheetHeader({ palette: this.palette, lang: this.lang, title: routineCopy(this.lang).sectionPermissions,
        sizeIndex: this.sizeIndex, usable: this.usable && this.selected !== undefined && this.levels().includes(this.selected),
        onCancel: this.onCancel, onSave: (): void => this.save() });
      Scroll() {
        Column({ space: 10 }) {
          Column() {
            ForEach(this.levels(), (level: RoutineLevel) => {
              if (level !== 'read') {
                Divider().color(this.palette.lineSubtle).margin({ left: 16 });
              }
              Row({ space: 12 }) {
                Column({ space: 3 }) {
                  Text(this.rowTitle(level)).fontSize(this.font(16)).fontWeight(this.selected === level ? 600 : 400)
                    .fontColor(this.selected === level ? this.palette.control : this.palette.ink);
                  if (level !== 'preset') {
                    Text(level === 'full' ? yuyuRoutineText(this.lang).fullAccessDetail : routineScopeDetail(level, this.lang))
                      .fontSize(this.font(13)).fontColor(this.palette.ink3);
                  }
                  if (level === 'full' && this.selected === 'full') {
                    Text(yuyuRoutineText(this.lang).fullAccessWarning).fontSize(this.font(13))
                      .fontColor(this.palette.dangerStrong);
                  }
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                if (this.selected === level) {
                  YuyuIcon({ icon: 'check', tint: this.palette.control, iconSize: 18 });
                }
              }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 16, right: 16, top: 9, bottom: 9 })
              .accessibilityGroup(true).accessibilitySelected(this.selected === level)
              .enabled(this.usable).onClick((): void => { this.selected = level; });
            }, (level: RoutineLevel): string => level);
          }.width('100%').backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(22);
          if (this.error) {
            Text(this.error).fontSize(this.font(14)).fontColor(this.palette.danger);
          }
          if (this.showFull) {
            Text(yuyuRoutineText(this.lang).fullAccessLimits).fontSize(this.font(13)).fontColor(this.palette.ink2)
              .width('100%').padding({ left: 8, right: 8 });
          }
          if (this.selected === 'preset' && this.preset() === 'full-access') {
            Text(yuyuRoutineText(this.lang).fullAccessWarning).fontSize(this.font(13))
              .fontColor(this.palette.dangerStrong).width('100%').padding({ left: 8, right: 8 });
            Text(routineCopy(this.lang).sectionLimits).fontSize(this.font(13)).fontColor(this.palette.ink3)
              .width('100%').padding({ left: 8, right: 8 }).margin({ bottom: 32 });
          } else {
            Text(this.lang === 'zh-CN' ? '除此之外的事，运行时都会先问你。' : 'Anything else needs your approval during the run.')
              .fontSize(this.font(13)).fontColor(this.palette.ink3).margin({ bottom: 32 });
          }
        }.width('100%');
      }.width('100%').align(Alignment.Top).flexShrink(1);
    }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width }).padding({ top: 6, left: 12, right: 12 });
  }
}
