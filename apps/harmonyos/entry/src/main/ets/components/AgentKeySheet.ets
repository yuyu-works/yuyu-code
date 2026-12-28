// Agent & Harness modal sheets (1:1 port of AgentKeySheet.swift & HarnessLogPage.swift):
// - AgentKeySheet: enter & save API key for an agent or provider
// - HarnessLogSheet: inspect live install/update task output lines & cancel

import { pasteboard } from '@kit.BasicServicesKit';
import type { AgentTaskInfo, RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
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
        .placeholderColor(this.palette.faint)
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
        .fontColor(this.draft.trim().length > 0 ? this.palette.onFill : '#FFFFFF')
        .backgroundColor(this.draft.trim().length > 0 ? this.palette.control : this.palette.disabled)
        .enabled(this.draft.trim().length > 0 && !this.saving)
        .onClick((): void => { void this.submit(); });
    }
    .padding(16)
    .backgroundColor(this.palette.desk)
    .width('100%');
  }
}

/** Runs a failed install or update again the way it ran: an update with a method is the user's own program's. */
export function retryAgentTask(store: AppStore, hostId: string, agent: RichAgentStatus): Promise<void> {
  const method = agent.task?.method;
  if (!agent.installed || agent.task?.kind !== 'update') return store.installHostAgentMethod(hostId, agent.id, method);
  return method !== undefined ? store.updateHostAgentCli(hostId, agent.id) : store.updateHostAgent(hostId, agent.id);
}

@Component
export struct HarnessLogSheet {
  @Prop agentName: string = '';
  /** Undefined once the computer is done with it. */
  @Prop task?: AgentTaskInfo;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onCancelTask: () => Promise<void> = async () => {};
  onRetry?: () => Promise<void>;
  onClose: () => void = () => {};

  @State errorText: string = '';
  // What the task had printed when it was last seen. It stays up once the task is done.
  private printed: string[] = [];

  private lines(): string[] {
    if (this.task !== undefined) this.printed = this.task.lines;
    return this.printed;
  }

  private async run(request: () => Promise<void>): Promise<void> {
    this.errorText = '';
    try {
      await request();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.language);
      // This sheet covers the toast, which is for a request that fails after the sheet is closed.
      showAppToast(this.errorText);
    }
  }

  private copyLog(): void {
    const content = this.lines().join('\n').trim();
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
        if (this.task?.status === 'running') {
          TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16 });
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

      if (this.task?.message !== undefined && this.task.message.length > 0) {
        Text(this.task?.message)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.task?.status === 'failed' ? this.palette.dangerStrong : this.palette.ink2)
          .width('100%');
      }

      Scroll() {
        Column({ space: 2 }) {
          ForEach(this.lines(), (line: string, idx: number) => {
            Text(line)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .width('100%');
          }, (line: string, idx: number): string => `${idx}:${line}`);
        }
        .alignItems(HorizontalAlign.Start)
        .padding(12)
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .backgroundColor(this.palette.codeBlock)
      .borderRadius(12)
      .border({ width: 0.5, color: this.palette.line });

      if (this.errorText.length > 0 && this.errorText !== this.task?.message) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .width('100%');
      }

      Row({ space: 10 }) {
        if (this.lines().length > 0) {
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
        if (this.task?.status === 'running') {
          Button(hostAdminStrings(this.language).agentCancelTask)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.dangerStrong)
            .backgroundColor(this.palette.dangerTint)
            .onClick((): void => { void this.run(this.onCancelTask); });
        } else if (this.task?.status === 'failed' && this.onRetry !== undefined) {
          Button(providersThemesStrings(this.language).harnessRetryInstall)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => { void this.run(this.onRetry!); });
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
