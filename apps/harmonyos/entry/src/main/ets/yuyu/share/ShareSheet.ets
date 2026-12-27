import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { systemShare } from '@kit.ShareKit';
import type { ArtifactSummary, ShareAccess, SharingStatus } from '@yuyu/kit';
import { askLinkConfirmation } from '../../components/LinkConfirmationSheet';
import { HostSharingSettingsPage } from '../../pages/HostSharingSettingsPage';
import type { AppStore } from '../../state/AppStore';
import { backSteps } from '../../state/BackSteps';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import type { ThemePalette } from '../../theme/Palette';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { artifactCopy } from '../../theme/ArtifactStrings';
import { SharePage } from './SharePage';
import type { Destination, ShareAction } from './SharePage';
import { SharePageView } from './SharePageView';
import { countVisitors, ShareSession } from './ShareSession';
import type { ShareClient, ShareInput, ShareItem, ShareItemKind, ShareSnapshot } from './ShareSession';

// The expiry belongs to the copy, even if the sheet has since closed. Never inspect the user's text.
function copyItem(item: ShareItem): void {
  const board = pasteboard.getSystemPasteboard();
  const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, item.text);
  if (item.sensitive) {
    const prop = data.getProperty();
    prop.shareOption = pasteboard.ShareOption.LOCALDEVICE;
    data.setProperty(prop);
  }
  const before = item.sensitive ? board.getChangeCount() : 0;
  board.setDataSync(data);
  if (item.sensitive) {
    const after = board.getChangeCount();
    if (after !== before + 1) return;
    setTimeout((): void => {
      try {
        if (board.getChangeCount() === after) board.clearDataSync();
      } catch {
        // The device can revoke pasteboard access while the app is in the background.
      }
    }, 60000);
  }
}

@Component
export struct ArtifactShareSheet {
  @ObjectLink store: AppStore;
  @Prop @Watch('checkTarget') art: ArtifactSummary;
  @Prop @Watch('draw') headVersion: number = 1;
  @Prop @Watch('draw') shownVersion: number = 0;
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop language: AppLanguage = 'en';
  @StorageLink(INSTANCE_STATE_KEY) @Watch('draw') instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @State private snapshot: ShareSnapshot = {
    serial: 0, availability: 'loading', data: { cloudEnabled: false, choice: 'private' }, plan: new SharePage()
  };
  @State private now: number = 0;
  private session?: ShareSession;
  private events?: () => void;
  private connections?: () => void;
  private host: string = '';
  private artifact: string = '';
  private connection: number = -1;
  private polling: boolean = false;
  private generation: number = 0;
  private timer: number = -1;
  private visitors?: number;
  onClose: () => void = () => {};
  onSettings: () => void = () => {};

  aboutToAppear(): void {
    this.host = this.art.hostId;
    this.artifact = this.art.id;
    const client: ShareClient = {
      input: (): ShareInput => this.input(),
      publishes: (): Promise<boolean> => this.store.hostPublishes(this.host),
      refresh: (): Promise<SharingStatus | undefined> => this.store.refreshHostSharing(this.host),
      write: (method: string, params: Object, current: () => boolean): Promise<SharingStatus | undefined> =>
        this.store.changeSharedPage(this.host, method, params, current),
      changed: (): void => this.draw()
    };
    this.session = new ShareSession(this.artifact, client, this.store, this.store.hostPairingKey(this.host));
    this.events = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id !== this.host) return;
      if (event.type === 'sharing.changed') {
        if (event.sharingStatus) this.session?.receive(event.sharingStatus);
      } else if (event.type === 'settings.changed') {
        this.draw();
      }
    });
    this.connections = this.store.onHostConnectionChange((id: string): void => {
      if (!id || id === this.host) this.followConnection();
    });
    this.followConnection(true);
  }

  aboutToDisappear(): void {
    this.session?.close();
    this.session = undefined;
    this.events?.();
    this.connections?.();
    this.stopPolling();
  }

  private checkTarget(): void {
    if (this.session && (this.host !== this.art.hostId || this.artifact !== this.art.id)) {
      this.session.close();
      this.onClose();
    }
  }

  private input(): ShareInput {
    return {
      head: this.headVersion, shown: this.shownVersion || this.headVersion,
      companyOff: !this.instanceState.policy.allowPublicSharing,
      cloudEnabled: this.store.isHostCloudEnabled(this.host),
      connection: this.store.hostOnline(this.host) && this.host === this.art.hostId && this.artifact === this.art.id ?
        this.store.hostConnectionGeneration(this.host) : -1
    };
  }

  private followConnection(force: boolean = false): void {
    const current = this.input().connection;
    if (force || current !== this.connection) {
      this.connection = current;
      void this.session?.open();
    } else {
      this.draw();
    }
  }

  private draw(): void {
    if (!this.session) return;
    this.now = this.store.hostClockNow(this.host);
    const next = this.session.snapshot(this.visitors);
    const count = this.store.inForeground && countVisitors(next);
    if (!count && this.polling) {
      this.stopPolling();
      next.data.visitors = undefined;
    }
    this.snapshot = count ? next : this.session.snapshot();
    if (count && !this.polling) {
      this.polling = true;
      void this.poll(++this.generation);
    }
  }

  private stopPolling(): void {
    this.generation++;
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = -1;
    this.polling = false;
    this.visitors = undefined;
  }

  private async poll(generation: number): Promise<void> {
    if (this.generation !== generation || !this.session) return;
    if (!this.store.inForeground || !countVisitors(this.session.snapshot())) {
      this.stopPolling();
      return;
    }
    let count: number | undefined = undefined;
    try {
      count = await this.store.shareVisitors(this.host, this.artifact);
    } catch {
      // Counts are optional, including on older computers.
    }
    if (generation !== this.generation) return;
    this.visitors = count;
    this.draw();
    if (generation === this.generation) this.timer = setTimeout((): void => { void this.poll(generation); }, 15000);
  }

  private async openLink(serial: number): Promise<void> {
    const address = this.session?.item(serial, 'link', '');
    if (!address) return;
    let url = address.text;
    try {
      url = await this.store.openHostSharedLink(this.host, this.artifact);
    } catch {
      // Older hosts and externally hosted pages can still open their published URL.
    }
    if (this.session?.item(serial, 'link', '') && this.store.inForeground) {
      this.onClose();
      askLinkConfirmation(url);
    }
  }

  private async transfer(serial: number, kind: ShareItemKind): Promise<boolean> {
    if (!this.store.inForeground) return false;
    const item = this.session?.item(serial, kind, artifactCopy(this.language).accessCode);
    if (!item) return false;
    try {
      if (kind !== 'send') {
        copyItem(item);
        return true;
      }
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (!ctx || !canIUse('SystemCapability.Collaboration.SystemShare')) return false;
      const record: systemShare.SharedRecord = { utd: 'general.plain-text', content: item.text };
      await new systemShare.ShareController(new systemShare.SharedData(record)).show(ctx, {
        previewMode: systemShare.SharePreviewMode.DEFAULT, selectionMode: systemShare.SelectionMode.SINGLE
      });
      return true;
    } catch {
      return false;
    }
  }

  build() {
    SharePageView({
      snapshot: this.snapshot, palette: this.palette, dark: this.dark, zh: this.language === 'zh-CN',
      still: this.store.reduceMotion, step: this.store.textSizeIndex, computer: this.art.hostName, title: this.art.title,
      kind: this.art.kind, now: this.now, onClose: this.onClose, onSettings: this.onSettings,
      onRefresh: (): void => this.followConnection(true),
      onOpen: (serial: number): void => { void this.openLink(serial); },
      onChoose: (serial: number, value: ShareAccess | Destination): void => this.session?.select(serial, value),
      onAct: (serial: number, action: ShareAction, confirmed: boolean): void => {
        void this.session?.perform(serial, action, confirmed);
      },
      onItem: (serial: number, kind: ShareItemKind): Promise<boolean> => this.transfer(serial, kind)
    });
  }
}

// Keep the presentation alive until the sheet's dismissal finishes, including a swipe back.
@Component
export struct ShareSheetHost {
  @ObjectLink store: AppStore;
  @Link visible: boolean;
  @Prop art: ArtifactSummary;
  @Prop headVersion: number = 1;
  @Prop shownVersion: number = 0;
  @Prop palette: ThemePalette;
  @Prop dark: boolean = false;
  @Prop language: AppLanguage = 'en';
  @State private settings: boolean = false;
  private settingsHost: string = '';
  onClosed: () => void = () => {};

  @Builder
  private Sheet() {
    ArtifactShareSheet({
      store: this.store, art: this.art, headVersion: this.headVersion, shownVersion: this.shownVersion,
      language: this.language, dark: this.dark, palette: this.palette,
      onClose: (): void => { this.visible = false; },
      onSettings: (): void => {
        this.settingsHost = this.art.hostId;
        this.visible = false;
      }
    });
  }

  @Builder
  private Settings() {
    HostSharingSettingsPage({
      store: this.store, hostId: this.settingsHost, palette: this.palette, isDark: this.dark,
      strings: stringsFor(this.language), onBack: (): void => { this.settings = false; }
    });
  }

  build() {
    Column().width(0).height(0)
      .bindSheet($$this.visible, this.Sheet, {
        height: SheetSize.FIT_CONTENT, showClose: false, dragBar: false, backgroundColor: this.palette.card,
        onDisappear: (): void => {
          this.onClosed();
          if (this.settingsHost.length > 0 && this.settingsHost === this.art.hostId) this.settings = true;
        }
      })
      .bindContentCover(this.settings, this.Settings, {
        onWillAppear: (): void => backSteps.notifyCover(),
        onDisappear: (): void => { this.settings = false; this.settingsHost = ''; }
      });
  }
}
