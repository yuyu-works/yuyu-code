import type { ArtifactSummary, MarkdownBlock } from '@yuyu/kit';
import { ArtifactViewerPage } from '../pages/ArtifactViewerPage';
import type { AppStore } from '../state/AppStore';
import type { RevisionTarget } from '../state/ArtifactRevision';
import { backSteps } from '../state/BackSteps';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MarkdownText } from './MarkdownText';

export interface LinkedArtifact {
  art: ArtifactSummary;
  inTrash: boolean;
  place: string;
}

/** A viewer inside a panel or sheet follows links in place, leaving the outer selection intact. */
@Component
export struct EmbeddedArtifactViewer {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop inTrash: boolean = false;
  @Prop initialPlace: string = '';
  @Prop initialSheet: string = '';
  @Prop openLatest: boolean = false;
  @Prop ownToasts: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onOpenSession?: (sessionId: string) => void;
  onRevise?: (target: RevisionTarget, prompt: string) => void;
  @State private linked: LinkedArtifact | undefined = undefined;
  private pending: number | undefined = undefined;

  aboutToDisappear(): void {
    if (this.pending !== undefined) this.store.dropArtifactLink(this.pending);
  }

  private source(): string {
    const art = this.linked?.art ?? this.art;
    return art.deliverableSourceHostId || art.hostId;
  }

  private follow(url: string): void {
    const hostId = this.source();
    if (hostId.length === 0) return;
    this.pending = this.store.openArtifactLink(url, hostId,
      (art: ArtifactSummary, inTrash: boolean, place: string): void => {
        this.linked = { art, inTrash, place };
      });
  }

  build() {
    ArtifactViewerPage({
      store: this.store,
      art: this.linked?.art ?? this.art,
      inTrash: this.linked?.inTrash ?? this.inTrash,
      initialPlace: this.linked?.place ?? this.initialPlace,
      initialSheet: this.linked === undefined ? this.initialSheet : '',
      openLatest: this.linked !== undefined || this.openLatest,
      ownToasts: this.ownToasts,
      palette: this.palette,
      language: this.language,
      isDark: this.isDark,
      onClose: this.onClose,
      onOpenSession: (session: string): void => this.onOpenSession?.(session),
      onRevise: this.onRevise,
      onOpenArtifactLink: this.source().length > 0 ? (url: string): void => this.follow(url) : undefined,
    });
  }
}

/** Markdown in an editor or preview has a computer but no session navigation stack. */
@Component
export struct HostMarkdownText {
  @ObjectLink store: AppStore;
  @Prop @Watch('reset') hostId: string = '';
  @Prop blocks: MarkdownBlock[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private linked: LinkedArtifact | undefined = undefined;
  @State private showing: boolean = false;
  private pending: number | undefined = undefined;

  private reset(): void {
    if (this.pending !== undefined) this.store.dropArtifactLink(this.pending);
    this.pending = undefined;
    this.showing = false;
    this.linked = undefined;
  }

  aboutToDisappear(): void {
    this.reset();
  }

  private follow(url: string): void {
    if (this.hostId.length === 0) return;
    this.pending = this.store.openArtifactLink(url, this.hostId,
      (art: ArtifactSummary, inTrash: boolean, place: string): void => {
        this.linked = { art, inTrash, place };
        this.showing = true;
      });
  }

  @Builder
  private Preview() {
    if (this.linked !== undefined) {
      EmbeddedArtifactViewer({
        store: this.store,
        art: this.linked.art,
        inTrash: this.linked.inTrash,
        initialPlace: this.linked.place,
        openLatest: true,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        onClose: (): void => { this.showing = false; },
      });
    }
  }

  build() {
    MarkdownText({
      blocks: this.blocks,
      palette: this.palette,
      language: this.language,
      textSizeIndex: this.textSizeIndex,
      isDark: this.isDark,
      onOpenArtifactLink: this.hostId.length > 0 ? (url: string): void => this.follow(url) : undefined,
    })
      .bindSheet($$this.showing, this.Preview, {
        height: SheetSize.LARGE,
        showClose: false,
        backgroundColor: this.palette.card,
        onWillAppear: (): void => backSteps.notifyCover(),
      });
  }
}
