import { audio } from '@kit.AudioKit';
import {
  ASR_CHUNK, AsrError, AsrFailure, asrConfiguration, asrFrame, asrTestAudio, decodeAsr, redactVoiceSecrets,
  HarmonyAsrSocket, HarmonyChannelCompression,
} from '@yuyu/kit';
import { DEMO_LAUNCH_KEY } from '../entryability/EntryAbility';
import { instanceStore } from './InstanceStore';
import type { VoiceEngine, VoiceListener } from './VoiceInputController';
import { VoiceGrant, voiceVault } from './VoiceVault';

export function allowsVolcengine(): boolean {
  const policy = instanceStore.activePolicy();
  return !AppStorage.get<string>(DEMO_LAUNCH_KEY) && !policy.isPrivateInstance && !policy.policyBlocked &&
    !policy.onboardingPending && policy.allowOfficialAccount;
}

export class VolcengineVoiceInput implements VoiceEngine {
  readonly timeoutFailure: AsrFailure = 'network';
  private record: VoiceGrant;
  private revision: number;
  private testing: boolean;
  private listener?: VoiceListener;
  private socket?: HarmonyAsrSocket;
  private mic?: audio.AudioCapturer;
  private gzip: HarmonyChannelCompression = new HarmonyChannelCompression(true);
  private chunk: Uint8Array = new Uint8Array(ASR_CHUNK);
  private used: number = 0;
  private sequence: number = 2;
  private sends: Promise<void> = Promise.resolve();
  private queued: number = 0;
  private finishing: boolean = false;
  private stopped: boolean = false;
  private unwatch?: () => void;
  private timer: number = -1;

  constructor(record: VoiceGrant, revision: number, testing: boolean = false) {
    this.record = record;
    this.revision = revision;
    this.testing = testing;
  }

  private current(): boolean {
    if (this.stopped || !this.listener) return false;
    if (this.record.consent && this.revision === voiceVault.revision &&
      allowsVolcengine() && this.listener.current()) return true;
    this.abort();
    return false;
  }

  private abort(): void {
    const listener = this.listener;
    this.cancel();
    listener?.cancelled();
  }

  start(listener: VoiceListener): void {
    if (this.listener || this.stopped) return;
    this.listener = listener;
    if (!this.current()) return;
    if (this.testing) this.timer = setTimeout((): void => this.fail(new AsrError('network')), 12000);
    this.unwatch = voiceVault.watch((): void => this.abort());
    void this.begin().catch((error: Error): void => this.fail(error));
  }

  private async begin(): Promise<void> {
    const socket = new HarmonyAsrSocket();
    this.socket = socket;
    await socket.connect(this.record.auth, (): boolean => this.current());
    if (!this.current()) return;
    void this.receive(socket).catch((error: Error): void => this.fail(error));
    await this.send(1, asrConfiguration(this.record.polish));
    if (!this.current()) return;
    if (this.testing) {
      this.sample(asrTestAudio(), 0);
      return;
    }
    try {
      const mic = await audio.createAudioCapturer({
        streamInfo: {
          samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000, channels: audio.AudioChannel.CHANNEL_1,
          sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
        },
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_MIC, capturerFlags: 0 },
      });
      if (!this.current()) {
        await mic.release();
        return;
      }
      this.mic = mic;
      mic.on('readData', (buffer: ArrayBuffer): void => this.append(new Uint8Array(buffer)));
      mic.on('audioInterrupt', (): void => {
        if (this.finishing) return;
        if (this.listener?.interrupted) this.listener.interrupted();
        else this.abort();
      });
      await mic.start();
      if (this.current()) this.listener?.started();
    } catch {
      throw new AsrError('audio');
    }
  }

  private sample(pcm: Uint8Array, offset: number): void {
    if (!this.current()) return;
    if (offset === pcm.length) {
      this.finish();
      return;
    }
    this.append(pcm.subarray(offset, offset + ASR_CHUNK));
    setTimeout((): void => this.sample(pcm, offset + ASR_CHUNK), 200);
  }

  private async receive(socket: HarmonyAsrSocket): Promise<void> {
    while (this.current()) {
      const frame = await socket.read();
      if (!this.current()) return;
      const result = await decodeAsr(this.gzip, frame);
      if (!this.current()) return;
      if (result.isFinal && this.testing && !this.finishing) throw new AsrError('server');
      if (result.text && !this.testing) this.listener?.result(redactVoiceSecrets(result.text, this.record.auth), true);
      if (result.isFinal) {
        const listener = this.listener;
        this.cancel();
        listener?.complete();
        return;
      }
    }
  }

  private append(data: Uint8Array): void {
    if (this.finishing || !this.current()) return;
    let offset = 0;
    while (offset < data.length && !this.stopped) {
      const n = Math.min(ASR_CHUNK - this.used, data.length - offset);
      this.chunk.set(data.subarray(offset, offset + n), this.used);
      this.used += n;
      offset += n;
      if (this.used === ASR_CHUNK) {
        this.enqueue(this.sequence++, this.chunk);
        this.chunk = new Uint8Array(ASR_CHUNK);
        this.used = 0;
      }
    }
  }

  private enqueue(sequence: number, body: Uint8Array): void {
    if (++this.queued > 20) {
      this.fail(new AsrError('network'));
      return;
    }
    this.sends = this.sends.then(async (): Promise<void> => {
      if (this.current()) await this.send(sequence, body);
      this.queued--;
    }).catch((error: Error): void => this.fail(error));
  }

  private async send(sequence: number, body: Uint8Array): Promise<void> {
    const frame = await asrFrame(this.gzip, sequence, body);
    if (this.current()) await this.socket?.send(frame, (): boolean => this.current());
  }

  private fail(error: Object): void {
    if (!this.current()) return;
    const listener = this.listener;
    this.cancel();
    listener?.failed(error instanceof AsrError ? error.kind : 'network');
  }

  finish(): void {
    if (this.finishing || !this.current()) return;
    this.finishing = true;
    this.stopMic();
    this.enqueue(-this.sequence, this.chunk.slice(0, this.used));
  }

  private stopMic(): void {
    const mic = this.mic;
    if (!mic) return;
    this.mic = undefined;
    try { mic.off('readData'); } catch { /* Already stopped. */ }
    try { mic.off('audioInterrupt'); } catch { /* Already stopped. */ }
    void this.release(mic);
  }

  private async release(mic: audio.AudioCapturer): Promise<void> {
    try { await mic.stop(); } catch { /* May still be starting. */ }
    try { await mic.release(); } catch { /* Already released. */ }
  }

  cancel(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.listener = undefined;
    this.unwatch?.();
    clearTimeout(this.timer);
    this.stopMic();
    this.socket?.close();
    this.socket = undefined;
  }

  shutdown(): void { this.cancel(); }
}
