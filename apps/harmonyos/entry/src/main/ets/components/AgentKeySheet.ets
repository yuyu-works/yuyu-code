// Agent & Harness modal sheets (1:1 port of AgentKeySheet.swift & HarnessLogPage.swift):
// - AgentKeySheet: enter & save API key for an agent or provider
// - HarnessLogSheet: inspect live install/update task output lines & cancel
// - AddCustomAgentSheet: register a custom CLI agent on the host

import { pasteboard } from '@kit.BasicServicesKit';
import { AGENT_DOT_COLORS } from '@yuyu/kit';
import type { AgentDotColor, AgentTaskInfo } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

@Component
export struct AgentKeySheet {
  @Prop title: string = '';
  @Prop envName: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSave: (key: string) => Promise<void> = async () => {};
  onClose: () => void = () => {};

  @State draft: string = '';
  @State saving: boolean = false;
  @State errorText: string = '';

  private async submit(): Promise<void> {
    const clean = this.draft.trim();
    if (clean.length === 0 || this.saving) return;
    this.saving = true;
    this.errorText = '';
    try {
      await this.onSave(clean);
      this.onClose();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.language, yuyuUiCopy(this.language).saveKeyFailed);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Row() {
        Text(this.title || hostAdminStrings(this.language).agentSetApiKey)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Blank();
        Button(hostAdminStrings(this.language).cancel)
          .height(32).padding({ left: 12, right: 12 })
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).borderRadius(16)
          .onClick((): void => this.onClose());
      }
      .width('100%');

      if (this.envName.length > 0) {
        Text(this.envName)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .width('100%');
      }

      TextInput({ text: this.draft, placeholder: hostAdminStrings(this.language).agentKeyPlaceholder })
        .type(InputType.Password)
        .fontSize(scaledFont(14.5, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.card)
        .borderRadius(12)
        .border({ width: 0.75, color: this.palette.line })
        .height(44)
        .padding({ left: 12, right: 12 })
        .onChange((val: string): void => { this.draft = val; });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Button(this.saving ? hostAdminStrings(this.language).loading : hostAdminStrings(this.language).save)
        .width('100%')
        .height(44)
        .borderRadius(14)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(600)
        .fontColor('#FFFFFF')
        .backgroundColor(this.draft.trim().length > 0 ? this.palette.control : this.palette.disabled)
        .enabled(this.draft.trim().length > 0 && !this.saving)
        .onClick((): void => { void this.submit(); });
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%');
  }
}

@Component
export struct HarnessLogSheet {
  @Prop agentName: string = '';
  @Prop task: AgentTaskInfo;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onCancelTask: () => void = () => {};
  onRetry?: () => void;
  onClose: () => void = () => {};

  private copyLog(): void {
    const content = this.task.lines.join('\n').trim();
    if (content.length === 0) return;
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, content);
      void board.setData(data).then((): void => {
        showAppToast(hostAdminStrings(this.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Ignore clipboard failure.
    }
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        if (this.task.status === 'running') {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
        }
        Text(this.agentName.length > 0
          ? `${this.agentName} · ${hostAdminStrings(this.language).agentTaskLogTitle}`
          : hostAdminStrings(this.language).agentTaskLogTitle)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .maxLines(1);
        Button(hostAdminStrings(this.language).close)
          .height(30).padding({ left: 10, right: 10 })
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).borderRadius(15)
          .onClick((): void => this.onClose());
      }
      .width('100%');

      if (this.task.message !== undefined && this.task.message.length > 0) {
        Text(this.task.message)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.task.status === 'failed' ? this.palette.dangerStrong : this.palette.ink2)
          .width('100%');
      }

      Scroll() {
        Column({ space: 2 }) {
          ForEach(this.task.lines, (line: string, idx: number) => {
            Text(line)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .width('100%');
          }, (_line: string, idx: number): string => `${idx}`);
        }
        .alignItems(HorizontalAlign.Start)
        .padding(12)
        .width('100%');
      }
      .layoutWeight(1)
      .backgroundColor(this.palette.codeBlock)
      .borderRadius(12)
      .border({ width: 0.5, color: this.palette.line });

      Row({ space: 10 }) {
        if (this.task.lines.length > 0) {
          Button(providersThemesStrings(this.language).harnessCopyLog)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => this.copyLog());
        }
        if (this.task.status === 'running') {
          Button(hostAdminStrings(this.language).agentCancelTask)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.dangerStrong)
            .backgroundColor(this.palette.dangerTint)
            .onClick((): void => this.onCancelTask());
        } else if (this.task.status === 'failed' && this.onRetry !== undefined) {
          Button(providersThemesStrings(this.language).harnessRetryInstall)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              if (this.onRetry !== undefined) this.onRetry();
            });
        }
      }
      .width('100%');
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%')
    .height('100%');
  }
}

@Component
export struct AddCustomAgentSheet {
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onAdd: (name: string, command: string, args: string[], color: string) => Promise<void> = async () => {};
  onClose: () => void = () => {};

  @State name: string = '';
  @State command: string = '';
  @State argsText: string = '';
  @State selectedColor: string = AGENT_DOT_COLORS[1].hex;
  @State saving: boolean = false;
  @State errorText: string = '';

  private async submit(): Promise<void> {
    const cleanName = this.name.trim();
    const cleanCmd = this.command.trim();
    if (cleanName.length === 0 || cleanCmd.length === 0 || this.saving) return;
    this.saving = true;
    this.errorText = '';
    const args = this.argsText.trim().length > 0 ? this.argsText.trim().split(/\s+/) : [];
    try {
      await this.onAdd(cleanName, cleanCmd, args, this.selectedColor);
      this.onClose();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.language, yuyuUiCopy(this.language).addAgentFailed);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 12 }) {
      Row() {
        Text(hostAdminStrings(this.language).agentAddCustom)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Blank();
        Button(hostAdminStrings(this.language).cancel)
          .height(32).padding({ left: 12, right: 12 })
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle).borderRadius(16)
          .onClick((): void => this.onClose());
      }
      .width('100%');

      TextInput({ text: this.name, placeholder: hostAdminStrings(this.language).agentCustomName })
        .height(44).borderRadius(12).backgroundColor(this.palette.card)
        .fontColor(this.palette.ink).fontSize(scaledFont(14.5, this.textSizeIndex))
        .onChange((v: string): void => { this.name = v; });

      TextInput({ text: this.command, placeholder: hostAdminStrings(this.language).agentCustomCommand })
        .height(44).borderRadius(12).backgroundColor(this.palette.card)
        .fontColor(this.palette.ink).fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(14, this.textSizeIndex))
        .onChange((v: string): void => { this.command = v; });

      TextInput({ text: this.argsText, placeholder: hostAdminStrings(this.language).agentCustomArgs })
        .height(44).borderRadius(12).backgroundColor(this.palette.card)
        .fontColor(this.palette.ink).fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(14, this.textSizeIndex))
        .onChange((v: string): void => { this.argsText = v; });

      Row({ space: 10 }) {
        ForEach(AGENT_DOT_COLORS, (c: AgentDotColor) => {
          Stack() {
            Column().width(24).height(24).borderRadius(12).backgroundColor(c.hex);
            if (this.selectedColor === c.hex) {
              YuyuIcon({ icon: 'check', iconSize: 13, tint: '#FFFFFF' });
            }
          }
          .width(28).height(28).borderRadius(14)
          .border({ width: this.selectedColor === c.hex ? 2 : 0, color: this.palette.ink })
          .onClick((): void => { this.selectedColor = c.hex; });
        }, (c: AgentDotColor): string => c.id);
      }
      .width('100%');

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Button(this.saving ? hostAdminStrings(this.language).loading : hostAdminStrings(this.language).add)
        .width('100%').height(44).borderRadius(14)
        .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(600)
        .fontColor('#FFFFFF')
        .backgroundColor(this.name.trim().length > 0 && this.command.trim().length > 0 ? this.palette.control : this.palette.disabled)
        .enabled(this.name.trim().length > 0 && this.command.trim().length > 0 && !this.saving)
        .onClick((): void => { void this.submit(); });
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%');
  }
}
