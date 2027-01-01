import { audio } from '@kit.AudioKit';
import { BusinessError, commonEventManager } from '@kit.BasicServicesKit';
import { call, observer } from '@kit.TelephonyKit';
import { RemoteDesktopAudioBuffer } from '@yuyu/kit';
import type { DesktopAudioError, RemoteDesktopAudioPacket } from '@yuyu/kit';
import { createOpusDecoder, OpusDecoder, supportsOpus } from 'libyuyu_rd_native.so';
import type { DesktopAudioEvents, DesktopAudioOutput, DesktopAudioPlayer } from './DesktopListening';
import { desktopMuteKey, desktopSoundKey, loadStoredStringPref, writeAppearancePref, deleteAppearancePref } from './AppearancePrefs';
import { currentHostStorageScope, LiveHost } from './LiveHost';

function media(): audio.AudioRendererInfo {
  return { usage: audio.StreamUsage.STREAM_USAGE_MOVIE, rendererFlags: 0 };
}

function headphones(devices: audio.AudioDeviceDescriptors): boolean {
  return devices.some((device: audio.AudioDeviceDescriptor): boolean => {
    const type = device.deviceType;
    return type === audio.DeviceType.WIRED_HEADSET || type === audio.DeviceType.WIRED_HEADPHONES ||
      type === audio.DeviceType.USB_HEADSET || type === audio.DeviceType.BLUETOOTH_A2DP ||
      type === audio.DeviceType.BLUETOOTH_SCO || type === audio.DeviceType.NEARLINK ||
      type === audio.DeviceType.HEARING_AID;
  });
}

function usingHeadphones(): boolean {
  const routing = audio.getAudioManager().getRoutingManager();
  return headphones(routing.getPreferredOutputDeviceForRendererInfoSync(media()));
}

// The recording bar and the player receive separate screen notifications.
// Whichever arrives first must block reopening the stream before a microphone exits.
const screenObservers = new Set<() => void>();
let screenSubscription: commonEventManager.CommonEventSubscriber | undefined;
let physicalLock = false;

export function lockDesktopPlayback(): void {
  if (!screenSubscription || physicalLock) return;
  physicalLock = true;
  screenObservers.forEach(sync => sync());
}

function stopScreenWatch(): void {
  // A backgrounded viewer is destroyed. Keep only the unlock subscription,
  // without retaining its page, until a subsequent viewer can safely listen.
  if (screenObservers.size || physicalLock || !screenSubscription) return;
  const subscription = screenSubscription;
  screenSubscription = undefined;
  try { commonEventManager.unsubscribe(subscription); } catch { /* Already removed. */ }
}

function watchPhysicalLock(): void {
  if (screenSubscription) return;
  const subscription = commonEventManager.createSubscriberSync({
    events: [commonEventManager.Support.COMMON_EVENT_SCREEN_OFF, commonEventManager.Support.COMMON_EVENT_SCREEN_LOCKED,
      commonEventManager.Support.COMMON_EVENT_SCREEN_UNLOCKED],
  });
  commonEventManager.subscribe(subscription, (error, data): void => {
    if (subscription !== screenSubscription || (error && error.code !== 0)) return;
    if (data.event !== commonEventManager.Support.COMMON_EVENT_SCREEN_UNLOCKED) {
      lockDesktopPlayback();
      return;
    }
    if (!physicalLock) return;
    physicalLock = false;
    screenObservers.forEach(sync => sync());
    players.forEach(player => player.focusChanged());
    stopScreenWatch();
  });
  screenSubscription = subscription;
}

export class DesktopSound implements DesktopAudioOutput {
  private readonly scope: string = currentHostStorageScope();
  private readonly show: (code: DesktopAudioError) => void;
  private readonly visible: () => boolean;
  private changed?: () => void;
  private host = '';
  private pairing = '';
  private headphonesOnly = false;

  constructor(show: (code: DesktopAudioError) => void, visible: () => boolean = (): boolean => true) {
    this.show = show;
    this.visible = visible;
  }

  watchScreen(sync: () => void): () => void {
    watchPhysicalLock();
    this.changed = sync;
    screenObservers.add(sync);
    return (): void => {
      if (this.changed === sync) this.changed = undefined;
      screenObservers.delete(sync);
      stopScreenWatch();
    };
  }

  screenBlocked(): boolean { return physicalLock || !this.visible(); }

  visibilityChanged(): void { this.changed?.(); }

  supported(): boolean {
    return canIUse('SystemCapability.Multimedia.Media.AudioCodec') &&
      canIUse('SystemCapability.Multimedia.Audio.Renderer') && supportsOpus();
  }

  load(hostId: string): boolean {
    this.host = hostId;
    this.pairing = LiveHost.pairingKey(hostId);
    const key = desktopSoundKey(this.scope, hostId);
    const saved = loadStoredStringPref(key);
    this.headphonesOnly = saved === 'headphones:' + this.pairing;
    if (!this.headphonesOnly) return saved === 'on:' + this.pairing;
    // The device may have disconnected while the page was in the background.
    try {
      if (usingHeadphones()) return true;
    } catch { /* Do not resume on an unknown route. */ }
    this.save(hostId, false);
    return false;
  }

  save(hostId: string, on: boolean): void {
    if (this.pairing !== LiveHost.pairingKey(hostId)) return;
    const key = desktopSoundKey(this.scope, hostId);
    if (!on) {
      this.headphonesOnly = false;
      deleteAppearancePref(key);
      return;
    }
    try {
      this.headphonesOnly = this.headphonesOnly || usingHeadphones();
    } catch {
      // Avoid restoring to a speaker if the original route is unknown.
      this.headphonesOnly = true;
    }
    writeAppearancePref(key, (this.headphonesOnly ? 'headphones:' : 'on:') + this.pairing);
  }

  loadMute(hostId: string): boolean {
    if (this.host !== hostId || !this.pairing) {
      this.host = hostId;
      this.pairing = LiveHost.pairingKey(hostId);
    }
    return loadStoredStringPref(desktopMuteKey(this.scope, hostId)) === 'on:' + this.pairing;
  }

  saveMute(hostId: string, on: boolean): void {
    if (this.pairing !== LiveHost.pairingKey(hostId)) return;
    const key = desktopMuteKey(this.scope, hostId);
    if (!on) {
      deleteAppearancePref(key);
      return;
    }
    writeAppearancePref(key, 'on:' + this.pairing);
  }

  notice(code: DesktopAudioError): void { this.show(code); }

  create(events: DesktopAudioEvents): DesktopAudioPlayer {
    // Keep the last route across the retry interval when no player is watching.
    return new DesktopPlayer(events, this.headphonesOnly, (): void => {
      this.headphonesOnly = true;
      if (this.pairing === LiveHost.pairingKey(this.host)) {
        writeAppearancePref(desktopSoundKey(this.scope, this.host), 'headphones:' + this.pairing);
      }
    });
  }
}

// The mix policy belongs to the app. Order activation and release across
// viewers so that an old asynchronous close cannot deactivate the new player.
let transition: Promise<void> = Promise.resolve();
let mixOwner: DesktopPlayer | undefined;
const players = new Set<DesktopPlayer>();
const unconfirmed = new Set<audio.AudioRenderer>();
let recordings: number = 0;

export interface DesktopPlaybackHold {
  ready: Promise<void>;
  release: () => void;
}

async function releaseOutput(renderer: audio.AudioRenderer): Promise<void> {
  try {
    if (renderer.state !== audio.AudioState.STATE_RELEASED) await renderer.release();
    unconfirmed.delete(renderer);
  } catch {
    // Rotate failures so that another renderer can also be retried next time.
    unconfirmed.delete(renderer);
    unconfirmed.add(renderer);
  }
}

// The deadline only ends the microphone request. The actual system calls stay
// serialized across pages even if a release takes longer than the deadline.
async function waitForSilence(current: () => boolean): Promise<void> {
  transition = transition.then(async (): Promise<void> => {
    // At most one retry per renderer and three releases per microphone request.
    const pending = Array.from(unconfirmed).slice(0, 3);
    for (const renderer of pending) {
      if (!current()) return;
      await releaseOutput(renderer);
    }
  });
  let pending: Promise<void>;
  do {
    pending = transition;
    await pending;
  } while (pending !== transition);
  unconfirmed.forEach((renderer: audio.AudioRenderer): void => {
    if (renderer.state === audio.AudioState.STATE_RELEASED) unconfirmed.delete(renderer);
  });
  if (unconfirmed.size) throw new Error('Playback did not stop');
}

export function holdDesktopPlayback(): DesktopPlaybackHold {
  let active = true;
  if (++recordings === 1) players.forEach(player => player.focusChanged());
  let expired = false;
  let timer = -1;
  const deadline = new Promise<void>((_resolve, reject) => {
    timer = setTimeout((): void => {
      expired = true;
      reject(new Error('Playback did not stop'));
    }, 3000);
  });
  const quiet = waitForSilence((): boolean => active && !expired);
  return {
    ready: Promise.race([quiet, deadline]).finally((): void => { clearTimeout(timer); }),
    release: (): void => {
      if (!active) return;
      active = false;
      if (--recordings === 0) players.forEach(player => player.focusChanged());
    },
  };
}

class AudioSegment {
  decoder?: OpusDecoder;
  done?: () => void;

  complete(): void {
    const done = this.done;
    this.done = undefined;
    done?.();
  }

  close(): void {
    try { this.decoder?.close(); } catch { /* Still release the renderer and route listeners. */ }
    this.decoder = undefined;
  }
}

// A system STOP cancels output, but the pending start can still report a real
// error. Only the listener leaving or suspending discards the result entirely.
class PlaybackStart {
  stopped: boolean = false;
}

class DesktopPlayer implements DesktopAudioPlayer {
  private readonly events: DesktopAudioEvents;
  private readonly privateRoute: () => void;
  private readonly pcm: RemoteDesktopAudioBuffer = new RemoteDesktopAudioBuffer();
  private readonly manager: audio.AudioManager = audio.getAudioManager();
  private readonly routing: audio.AudioRoutingManager = this.manager.getRoutingManager();
  private readonly focus: audio.AudioSessionManager = this.manager.getSessionManager();
  private readonly streams: audio.AudioStreamManager = this.manager.getStreamManager();
  private renderer?: audio.AudioRenderer;
  private segment?: AudioSegment;
  private retiring?: AudioSegment;
  private starting?: PlaybackStart;
  private playing: boolean = false;
  private closed: boolean = false;
  private calling: boolean = false;
  private held: boolean = false;
  private probeTimer: number = -1;
  private external: boolean = false;
  private watchesCalls: boolean = false;

  constructor(events: DesktopAudioEvents, headphonesOnly: boolean, privateRoute: () => void) {
    this.events = events;
    this.privateRoute = privateRoute;
    try {
      this.routing.on('deviceChange', audio.DeviceFlag.OUTPUT_DEVICES_FLAG, this.devices);
      this.focus.on('audioSessionStateChanged', this.sessionChanged);
      this.external = headphonesOnly || usingHeadphones();
      if (this.external) this.privateRoute();
      if (canIUse('SystemCapability.Telephony.StateRegistry')) {
        observer.on('callStateChangeEx', this.callChanged);
        this.watchesCalls = true;
      }
      players.add(this);
    } catch {
      this.close();
      throw new Error('Audio route unavailable');
    }
  }

  private devices = (change: audio.DeviceChangeAction): void => {
    if (!this.closed && change.type === audio.DeviceChangeType.DISCONNECT && headphones(change.deviceDescriptors)) {
      this.events.unplug();
    }
  };

  private route = (change: audio.AudioStreamDeviceChangeInfo): void => {
    if (this.closed) return;
    const privateOutput = headphones(change.devices);
    if ((this.external && !privateOutput) ||
      change.changeReason === audio.AudioStreamDeviceChangeReason.REASON_OLD_DEVICE_UNAVAILABLE) {
      this.events.unplug();
    } else if (privateOutput) {
      this.external = true;
      this.privateRoute();
    }
  };

  private callChanged = (state: call.TelCallState): void => {
    this.calling = state > call.TelCallState.TEL_CALL_STATE_IDLE;
    this.focusChanged();
  };

  private occupy(): void {
    if (this.closed) return;
    if (this.starting) this.starting.stopped = true;
    if (this.probeTimer === -1) {
      this.probeTimer = setInterval((): void => this.probe(), 3000);
      this.events.interrupt(true);
    }
    transition = transition.then((): Promise<void> => this.releaseRenderer());
  }

  private stopProbing(): void {
    if (this.probeTimer !== -1) clearInterval(this.probeTimer);
    this.probeTimer = -1;
  }

  private probe(): void {
    if (this.probeTimer !== -1 && !this.starting) this.startOutput();
  }

  // Session focus survives the renderer that received the interruption.
  private sessionChanged = (event: audio.AudioSessionStateChangedEvent): void => {
    const hint = event.stateChangeHint;
    if (hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_PAUSE ||
      hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_STOP ||
      hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_MUTE_SUGGESTION) this.occupy();
    else if (hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_RESUME ||
      hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_UNDUCK ||
      hint === audio.AudioSessionStateChangeHint.AUDIO_SESSION_STATE_CHANGE_HINT_UNMUTE_SUGGESTION) this.probe();
  };

  private blocked(): boolean {
    if (this.held || physicalLock || recordings > 0) return true;
    // Recheck a missed hangup. Devices without a call manager only have the observer.
    if (canIUse('SystemCapability.Telephony.CallManager')) this.calling = call.hasCallSync();
    if (this.calling) return true;
    // A stopped recorder may retain its descriptor. Query microphone focus without recording.
    if (canIUse('SystemCapability.Multimedia.Audio.Capturer') &&
      !this.streams.isRecordingAvailable({ source: audio.SourceType.SOURCE_TYPE_MIC, capturerFlags: 0 })) return true;
    return [audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION, audio.StreamUsage.STREAM_USAGE_VIDEO_COMMUNICATION,
      audio.StreamUsage.STREAM_USAGE_RINGTONE, audio.StreamUsage.STREAM_USAGE_ALARM]
      .some((usage: audio.StreamUsage): boolean => this.streams.isStreamActive(usage));
  }

  suspend(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    this.focusChanged();
  }

  focusChanged(): void {
    if (this.closed) return;
    if (this.held || recordings > 0) this.starting = undefined;
    if (this.held || recordings > 0 || this.calling) this.occupy();
    else this.probe();
  }

  private canPlay(start?: PlaybackStart): boolean {
    if (this.closed || (start && (start !== this.starting || start.stopped))) return false;
    if (this.blocked()) {
      if (this.probeTimer === -1 || this.renderer) this.occupy();
      return false;
    }
    if (this.external && !usingHeadphones()) { this.events.unplug(); return false; }
    return true;
  }

  start(): void {
    if (!this.canPlay()) return;
    this.segment = this.openSegment();
    if (!this.playing) this.startOutput();
  }

  private startOutput(): void {
    const start = new PlaybackStart();
    this.starting = start;
    transition = transition.then(async (): Promise<void> => {
      try { await this.play(start); }
      catch { if (this.starting === start) this.events.failed(); }
      finally { if (this.starting === start) this.starting = undefined; }
    });
  }

  private async play(start: PlaybackStart): Promise<void> {
    if (!this.canPlay(start)) return;
    // A probe gets one turn to retire a failed output. Only a later probe may allocate another.
    if (this.probeTimer !== -1 && unconfirmed.size > 0) {
      await releaseOutput(Array.from(unconfirmed)[0]);
      return;
    }
    try {
      await this.focus.activateAudioSession({ concurrencyMode: audio.AudioConcurrencyMode.CONCURRENCY_MIX_WITH_OTHERS });
    } catch {
      if (this.starting === start) this.occupy();
      return;
    }
    mixOwner = this;
    if (!this.canPlay(start)) return;
    if (!this.renderer) {
      this.renderer = await audio.createAudioRenderer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_48000, channels: audio.AudioChannel.CHANNEL_2,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
        },
        rendererInfo: media(), privacyType: audio.AudioPrivacyType.PRIVACY_TYPE_PRIVATE,
      });
      if (this.closed) return;
      const renderer = this.renderer;
      renderer.on('outputDeviceChangeWithInfo', change => {
        if (renderer === this.renderer) this.route(change);
      });
      renderer.on('audioInterrupt', event => {
        if (renderer !== this.renderer) return;
        const hint = event.hintType;
        if (hint === audio.InterruptHint.INTERRUPT_HINT_STOP || hint === audio.InterruptHint.INTERRUPT_HINT_PAUSE ||
          hint === audio.InterruptHint.INTERRUPT_HINT_MUTE) this.occupy();
        else if (hint === audio.InterruptHint.INTERRUPT_HINT_RESUME || hint === audio.InterruptHint.INTERRUPT_HINT_UNDUCK ||
          hint === audio.InterruptHint.INTERRUPT_HINT_UNMUTE) this.probe();
      });
      this.renderer.on('writeData', (buffer: ArrayBuffer): void => {
        const out = new Int16Array(buffer);
        if (this.playing && this.segment && renderer === this.renderer) this.pcm.pull(out);
        else out.fill(0);
      });
    }
    if (!this.canPlay(start)) return;
    try {
      await this.renderer.start();
    } catch (error) {
      if ((error as BusinessError)?.code !== 6800301) throw error as Error;
      if (this.starting === start) this.occupy();
      return;
    }
    if (!this.canPlay(start)) return;
    this.playing = true;
    if (this.probeTimer !== -1) {
      // The renderer supplies silence until the new lane opens its decoder.
      this.stopProbing();
      this.events.interrupt(false);
    }
  }

  private openSegment(): AudioSegment {
    const segment = new AudioSegment();
    segment.decoder = createOpusDecoder((seq: number, flags: number, arrival: number, pcm: Int16Array): void => {
      if (segment === this.retiring) {
        this.retiring = undefined;
        segment.close();
        segment.complete();
        return;
      }
      if (segment !== this.segment) return;
      if (pcm.length !== 1920) { this.events.failed(); return; }
      this.pcm.push(seq, flags, pcm, arrival);
      segment.complete();
    });
    return segment;
  }

  packet(packet: RemoteDesktopAudioPacket, receivedMs: number, done: () => void): void {
    if ((packet.flags & 1) !== 0) {
      this.pcm.reset();
      // An idle native decoder resets its codec on the flag. Never wait for a busy
      // one, and keep at most one retired worker even across repeated cuts.
      if (this.segment?.done) {
        const oldest = this.retiring;
        oldest?.close();
        this.retiring = this.segment;
        this.segment = this.openSegment();
        oldest?.complete();
      }
    }
    const segment = this.segment;
    if (!segment) return;
    segment.done = done;
    if (!segment.decoder?.submit(packet.seq, packet.flags, receivedMs, packet.payload)) this.events.failed();
  }

  private silence(): void {
    if (this.probeTimer === -1) this.starting = undefined;
    this.playing = false;
    this.pcm.reset();
    const current = this.segment;
    const retired = this.retiring;
    this.segment = undefined;
    this.retiring = undefined;
    current?.close();
    retired?.close();
  }

  pause(): Promise<void> {
    this.silence();
    transition = transition.then(async (): Promise<void> => {
      const renderer = this.renderer;
      if (!renderer) return;
      try {
        if (renderer.state === audio.AudioState.STATE_RUNNING) await renderer.pause();
        if (renderer.state === audio.AudioState.STATE_PAUSED || renderer.state === audio.AudioState.STATE_STOPPED) {
          await renderer.flush();
          return;
        }
        if (renderer.state === audio.AudioState.STATE_PREPARED) return;
      } catch { /* Await release below before admitting a microphone. */ }
      await this.releaseRenderer();
    });
    return transition;
  }

  private async releaseRenderer(): Promise<void> {
    const renderer = this.renderer;
    this.renderer = undefined;
    if (!renderer) return;
    await releaseOutput(renderer);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopProbing();
    players.delete(this);
    this.silence();
    try { this.routing.off('deviceChange', this.devices); } catch { /* Already removed. */ }
    try { this.focus.off('audioSessionStateChanged', this.sessionChanged); } catch { /* Already removed. */ }
    if (this.watchesCalls) {
      try { observer.off('callStateChangeEx', this.callChanged); } catch { /* Service already gone. */ }
    }
    transition = transition.then(async (): Promise<void> => {
      await this.releaseRenderer();
      if (mixOwner === this) {
        mixOwner = undefined;
        await this.focus.deactivateAudioSession();
      }
    }).catch((): void => {});
  }
}
