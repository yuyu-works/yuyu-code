// What a Bot's job handed back (#408): its artifacts, files and code changes, each opening its own
// view. A receipt, a result and a delivery all show it.

import { common } from '@kit.AbilityKit';
import { formatDeliverableSize, otherSourceHostId, rawSessionIdOf } from '@yuyu/kit';
import type {
  ArtifactSummary,
  BotDeliverable,
  BotDeliverableArtifact,
  BotDeliverableFile,
  BotHostTarget,
  BotRequest,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { botActionErrorWords } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { openLocalDeliverable, prepareDeliverables } from './ArtifactExportHelper';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

function targetOf(store: AppStore, hostId: string, otherHostId: string): BotHostTarget | undefined {
  return (store.botTargetsByHost[hostId] ?? [])
    .find((target: BotHostTarget): boolean => target.hostId === otherHostId);
}

/** Whether an item can be had now, as far as this device knows. */
export function deliverableReachable(store: AppStore, hostId: string, item: BotDeliverable): boolean {
  if (!store.isHostConnected(hostId)) return false;
  if (item.kind === 'code_change') return true;
  const other = otherSourceHostId(item.hostId, hostId);
  if (other === null) return true;
  // The Bot's computer fetches another one's artifacts, but not its files.
  return item.kind === 'artifact' && targetOf(store, hostId, other)?.online !== false;
}

/** The artifact as its viewer and the export take it, asked for through the Bot's computer. */
export function artifactOfDeliverable(
  store: AppStore,
  hostId: string,
  item: BotDeliverableArtifact,
  parentSessionId: string,
): ArtifactSummary {
  const other = otherSourceHostId(item.hostId, hostId);
  const hostName = other === null
    ? store.hostById(hostId)?.name
    : (targetOf(store, hostId, other)?.name ?? store.hostById(other)?.name);
  const sessionId = parentSessionId.length > 0 ? rawSessionIdOf(parentSessionId, hostId) : '';
  return {
    id: item.artifactId,
    title: item.title.length > 0 ? item.title : item.artifactId,
    hostId,
    hostName: hostName ?? '',
    kind: item.artifactType,
    version: item.version,
    project: item.projectPath,
    sessionId,
    writing: false,
    updatedAt: Date.now(),
    deliverableSourceHostId: other,
    deliverableSessionId: sessionId.length > 0 ? sessionId : undefined,
  };
}

/** The chat a job's work runs in, where this device has its computer; else empty. */
export function workChatId(
  store: AppStore,
  hostId: string,
  sessionId: string | undefined,
  sessionHostId: string | null | undefined,
): string {
  const owner = otherSourceHostId(sessionHostId, hostId) ?? hostId;
  return sessionId !== undefined && sessionId.length > 0 && store.hostById(owner) !== undefined
    ? `${owner}/${sessionId}` : '';
}

function endingOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

const IMAGE_ENDINGS: string[] = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic'];

function iconOf(item: BotDeliverable): string {
  if (item.kind === 'code_change') return 'pr';
  if (item.kind === 'file') {
    const ending = endingOf(item.name);
    if (IMAGE_ENDINGS.includes(ending)) return 'camera';
    return ['pdf', 'docx', 'md'].includes(ending) ? 'doc' : 'file';
  }
  switch (item.artifactType) {
    case 'sheet': return 'artifacts';
    case 'slides':
    case 'canvas': return 'layers';
    case 'page': return 'globe';
    default: return 'doc';
  }
}

function kindOf(item: BotDeliverableArtifact | BotDeliverableFile, c: YuyuPersonalAgentCopy): string {
  const kind = item.kind === 'artifact' ? item.artifactType : endingOf(item.name);
  switch (kind) {
    case 'sheet':
    case 'xlsx':
    case 'csv': return c.resultFileKindSheet;
    case 'document':
    case 'docx':
    case 'md': return c.resultFileKindDoc;
    case 'slides':
    case 'pptx': return c.resultFileKindSlides;
    case 'page': return c.resultFileKindPage;
    case 'canvas': return c.resultFileKindCanvas;
    case 'pdf': return c.resultFileKindPdf;
    default: return IMAGE_ENDINGS.includes(kind) ? c.resultFileKindImage : c.resultFileKindFile;
  }
}

@Component
export struct BotDeliverableList {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  /** The Bot whose workspace the files are in. */
  @Prop ownerBotId: string = '';
  @Prop parentSessionId: string = '';
  @Prop items: BotDeliverable[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private busyPath: string = '';

  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private reachable(item: BotDeliverable): boolean {
    return deliverableReachable(this.store, this.hostId, item);
  }

  /** The work behind a code change. */
  private workOf(item: BotDeliverable): BotRequest | undefined {
    return item.kind === 'code_change'
      ? this.store.botRequests.find((request: BotRequest): boolean =>
        request.hostId === this.hostId && request.id === item.requestId)
      : undefined;
  }

  private workChat(item: BotDeliverable): string {
    const work = this.workOf(item);
    return workChatId(this.store, this.hostId, work?.sessionId, work?.targetHostId);
  }

  private opens(item: BotDeliverable): boolean {
    return item.kind === 'code_change' ? this.workChat(item).length > 0 : this.reachable(item);
  }

  private nameOf(item: BotDeliverable): string {
    if (item.kind === 'file') return item.name;
    if (item.kind === 'artifact') return item.title.length > 0 ? item.title : item.artifactId;
    return this.copy().resultCodeChange;
  }

  private factsOf(item: BotDeliverable): string {
    if (item.kind === 'code_change') return this.workOf(item)?.projectName ?? '';
    const facts: string[] = [kindOf(item, this.copy())];
    if (item.kind === 'artifact') facts.push(`v${item.version}`);
    facts.push(formatDeliverableSize(item.bytes ?? 0));
    return facts.filter((fact: string): boolean => fact.length > 0).join(' · ');
  }

  private open(item: BotDeliverable): void {
    if (item.kind === 'code_change') {
      const chat = this.workChat(item);
      if (chat.length > 0) this.onOpenSession(chat);
    } else if (!this.reachable(item)) {
      this.store.showToast(this.copy().resultSourceOffline, '', undefined, 'wifi-off');
    } else if (item.kind === 'artifact') {
      this.onOpenArtifact(artifactOfDeliverable(this.store, this.hostId, item, this.parentSessionId));
    } else {
      void this.openFile(item);
    }
  }

  private async openFile(file: BotDeliverableFile): Promise<void> {
    if (this.busyPath.length > 0) return;
    this.busyPath = file.relativePath;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      const ready = await prepareDeliverables(
        this.store, context, this.hostId, this.ownerBotId, [{ file: file }], this.lang);
      await openLocalDeliverable(context, ready[0]);
    } catch (error) {
      this.store.showToast(botActionErrorWords(
        error instanceof Error ? error : new Error(''), '', this.copy().resultFileOpenFailed, this.lang,
        this.store.hostById(this.hostId)?.name), '', undefined, 'alert-circle');
    } finally {
      this.busyPath = '';
    }
  }

  build() {
    Column() {
      ForEach(this.items, (item: BotDeliverable, index: number) => {
        if (index > 0) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 49 });
        }
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            if (item.kind === 'file' && this.busyPath === item.relativePath) {
              TurnDots({
                phase: 'chase',
                color: this.palette.control,
                dotGridSize: 13,
                reduceMotion: this.store.reduceMotion,
              });
            } else {
              YuyuIcon({
                icon: iconOf(item),
                iconSize: 16,
                tint: this.opens(item) ? this.palette.control : this.palette.ink3,
              });
            }
          }
          .width(28)
          .height(28)
          .borderRadius(8)
          .backgroundColor(this.palette.card);

          Column({ space: 2 }) {
            Text(this.nameOf(item))
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .ellipsisMode(EllipsisMode.CENTER);
            if (this.factsOf(item).length > 0) {
              Text(this.factsOf(item))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (!this.reachable(item)) {
              Text(this.copy().resultSourceOffline)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.warning);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.opens(item)) {
            YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 44 })
        .padding({ left: 11, right: 11, top: 7, bottom: 7 })
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .onClick((): void => this.open(item));
      }, (item: BotDeliverable, index: number): string =>
        `${index}:${item.kind === 'artifact' ? `${item.artifactId}:${item.version}`
          : (item.kind === 'file' ? `${item.relativePath}:${item.bytes}` : item.requestId)}`);
    }
    .width('100%')
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .border({ width: 0.5, color: this.palette.line });
  }
}
