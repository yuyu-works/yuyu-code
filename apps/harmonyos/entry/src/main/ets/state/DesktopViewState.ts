import { RemoteDesktopPrivacy } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  DataLaneFailure, DataLaneRoute, DesktopMediaOptions, RdNode, RemoteDesktopCursorImage,
  RemoteDesktopQuality, RemoteDesktopVideoPacket, ViewerNetwork,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopImageRead } from './DesktopClipboardImage';
import type { DesktopAudioOutput } from './DesktopListening';
import type { DesktopMuteNotice } from './DesktopMuteThere';
import type { DesktopCursorShape } from './RemoteDesktopPointer';

export type DesktopIssue = 'offline' | 'unsupported' | 'install' | 'enable' | 'permission' | 'restricted' |
  'owner' | 'disconnected' | 'timeout' | 'resolution' | 'paused';
export type DesktopPhase = 'checking' | 'opening' | 'live' | 'stopped';

export class DesktopViewState {
  sessionReady = false;
  checkingPermission = false;
  hasPicture = false;
  waitingForSurface = false;
  awaitingWake = false;
  /** Displays are listed again after a loss, but the computer has not said which one it shares. */
  confirmingDisplay = false;
  phase: DesktopPhase = 'checking';
  issue: DesktopIssue = 'offline';
  /** The connection failed, and neither side chose to end the desktop. */
  lost = false;
  cut = false;
  askingHost = false;
  stoppedPlugin = false;
  /** The computer has said whether it can share its desktop. */
  answered = false;
  route?: DataLaneRoute;
  media = false;
  failure?: DataLaneFailure;
  control = false;
  screenLocked = false;
  numberedLock = false;
  lockCover = false;
  owner = '';
  nodeName = '';
  previousNode?: RdNode;
  approval = '';
  operator = false;
  screens: number[] = [];
  canSwitchDisplay = false;
  screen = 0;
  /** How wide that screen is in its own points, or 0 if the computer did not say. */
  screenWidth = 0;
  quality?: RemoteDesktopQuality;
  rtt = 0;
  poor = false;
  fps = 0;
  bitrate = 0;
  dropped = 0;
  codec = '';
  notice = '';
  privacy = new RemoteDesktopPrivacy();
  canListen = false;
  listening = false;
  canMuteThere = false;
  mutedThere = false;
  canPasteImage = false;
  imageWritable = false;
  imagePercent?: number;
  imageRevision?: number;
  cursorIncluded = false;
  /** The computer takes which click in a row one is, so that none has to wait for the next. */
  countsClicks = false;
  /** The computer accepts back and forward mouse buttons. */
  sideButtons = false;
  /** The computer keeps Ctrl literal on key events marked literal. */
  literalKeys = false;
}

export interface DesktopPaste {
  text: string;
  shareable: boolean;
  change?: number;
  image?: DesktopImageRead;
  keyboardDenied?: boolean;
  notice?: DesktopClipboardNotice;
}

export type DesktopPasteReader = (active: () => boolean) => Promise<DesktopPaste | undefined>;
export type DesktopClipboardNotice = 'tooLong' | 'writeFailed' | 'readFailed' | 'localOnly' | 'inputDropped' | 'pasteButton' | 'large' | 'stored' | 'imageFailed';

export interface DesktopOutput {
  watching?(): boolean;
  media?: DesktopMediaOptions;
  discardPictures?: () => void;
  audio?: DesktopAudioOutput;
  writeClipboard(text: string): Promise<void>;
  clipboardChange?(): number | undefined;
  watchClipboard?(changed: () => void): () => void;
  writeImage?(bytes: Uint8Array, current: () => boolean, written: (change: number) => void): Promise<number | undefined>;
  clipboardNotice(notice: DesktopClipboardNotice): void;
  muteNotice?(notice: DesktopMuteNotice): void;
  network?: ViewerNetwork;
  log?: (line: string) => void;
  language?: string;
  update(state: DesktopViewState): void;
  cursor(x: number, y: number, visible: boolean, shape: DesktopCursorShape, image?: string): void;
  cursorImage?(image: RemoteDesktopCursorImage): void;
  cursorImagesReady?(viewerId: string, supported: boolean): void;
  cursorImagesReset?(): void;
  video(packet: RemoteDesktopVideoPacket): void;
  resetDisplay(presented: () => void, waking?: boolean): void;
  depth(): number;
  nowMs(): number;
}
