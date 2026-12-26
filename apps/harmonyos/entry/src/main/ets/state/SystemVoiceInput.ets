import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { commonEventManager } from '@kit.BasicServicesKit';
import { speechRecognizer } from '@kit.CoreSpeechKit';
import type { VoiceEngine, VoiceListener } from './VoiceInputController';

export function supportsVoiceInput(): boolean {
  return canIUse('SystemCapability.AI.SpeechRecognizer');
}

export async function requestMicrophone(context: common.Context): Promise<boolean> {
  const result = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(context,
    ['ohos.permission.MICROPHONE']);
  return result.authResults[0] === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
}

export async function createVoiceEngine(): Promise<VoiceEngine> {
  const engine = await speechRecognizer.createEngine({
    language: 'zh-CN', online: 1, extraParams: { 'recognizerMode': 'long' },
  });
  return new SystemVoiceEngine(engine);
}

let sequence = 0;

class SystemVoiceEngine implements VoiceEngine {
  private engine: speechRecognizer.SpeechRecognitionEngine;
  private screens?: commonEventManager.CommonEventSubscriber;
  private id: string = 'voice_' + (++sequence);

  constructor(engine: speechRecognizer.SpeechRecognitionEngine) {
    this.engine = engine;
  }

  start(listener: VoiceListener): void {
    const id = this.id;
    this.screens = commonEventManager.createSubscriberSync({
      events: [commonEventManager.Support.COMMON_EVENT_SCREEN_OFF, commonEventManager.Support.COMMON_EVENT_SCREEN_LOCKED],
    });
    commonEventManager.subscribe(this.screens, (): void => listener.interrupted());
    this.engine.setListener({
      onStart: (session: string): void => {
        if (session === id) listener.started();
      },
      onEvent: (): void => {},
      onResult: (session: string, result: speechRecognizer.SpeechRecognitionResult): void => {
        if (session === id && result.isFinal) listener.result(result.result);
      },
      onComplete: (session: string): void => {
        if (session === id) listener.complete();
      },
      onError: (session: string): void => {
        if (session === id) listener.failed();
      },
    });
    this.engine.startListening({
      sessionId: id,
      audioInfo: { audioType: 'pcm', sampleRate: 16000, soundChannel: 1, sampleBit: 16 },
      extraParams: { 'recognitionMode': 0, 'maxAudioDuration': 60000 },
    });
  }

  finish(): void { this.engine.finish(this.id); }
  cancel(): void { this.engine.cancel(this.id); }
  shutdown(): void {
    try {
      if (this.screens) commonEventManager.unsubscribe(this.screens);
    } finally {
      this.engine.shutdown();
    }
  }
}
