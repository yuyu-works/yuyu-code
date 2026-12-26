import {
  ASR_RESOURCE, AsrFailure, defaultPolish, maskVoiceSecret, normalizeVoiceCredentials,
  VoiceCredentials, VoicePolish,
} from '@yuyu/kit';
import { YuyuButton } from '../components/YuyuControls';
import { APP_INACTIVE_PRIVACY_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { showAppAlert } from '../state/AppAlert';
import { SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot } from '../state/SecurityLockStore';
import { supportsVoiceInput } from '../state/SystemVoiceInput';
import { VOLCENGINE_SELECTED, VOICE_OWNER_REVISION, voiceVault, VoiceRecord } from '../state/VoiceVault';
import { allowsVolcengine, VolcengineVoiceInput } from '../state/VolcengineVoiceInput';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { voiceFailure, voiceText } from '../yuyu/YuyuVoiceText';

type Feedback = '' | 'readError' | 'saveError' | 'clearError' | 'invalid' | 'saved' | 'cleared' | 'verified' | AsrFailure;
const resources: string[] = [ASR_RESOURCE, 'volc.seedasr.sauc.concurrent', 'volc.bigasr.sauc.duration',
  'volc.bigasr.sauc.concurrent'];

@Component
export struct VoiceSettings {
  @Prop language: string;
  @Prop isDark: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @StorageProp(VOLCENGINE_SELECTED) selected: boolean = false;
  @StorageProp(VOICE_OWNER_REVISION) @Watch('reload') revision: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('visibilityChanged') foreground: boolean = true;
  @StorageProp(APP_INACTIVE_PRIVACY_KEY) @Watch('visibilityChanged') inactive: boolean = false;
  @State private editing: boolean = false;
  @State private legacy: boolean = false;
  @State private apiKey: string = '';
  @State private appId: string = '';
  @State private token: string = '';
  @State private maskedKey: string = '';
  @State private maskedId: string = '';
  @State private maskedToken: string = '';
  @State private resource: string = ASR_RESOURCE;
  @State private polish: VoicePolish = defaultPolish();
  @State private notice: Feedback = '';
  @State private testing: boolean = false;
  @State private unavailable: boolean = false;
  @State private retryClear: boolean = false;
  private probe?: VolcengineVoiceInput;
  private alive: boolean = false;
  private owner: number = 0;
  private attempt: number = 0;

  aboutToAppear(): void {
    this.alive = true;
    this.reload();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.resetInputs();
  }

  visibilityChanged(): void {
    if (!this.foreground || this.inactive) this.changed();
  }

  private current(): boolean {
    return this.alive && this.owner === voiceVault.revision &&
      AppStorage.get<boolean>(HOST_FOREGROUND_KEY) === true &&
      AppStorage.get<boolean>(APP_INACTIVE_PRIVACY_KEY) === false &&
      AppStorage.get<SecurityLockSnapshot>(SECURITY_LOCK_STATE_KEY)?.locked === false;
  }

  private changed(): void {
    this.attempt++;
    this.probe?.cancel();
    this.probe = undefined;
    this.testing = false;
    this.notice = '';
  }

  private resetInputs(): void {
    this.changed();
    this.apiKey = '';
    this.appId = '';
    this.token = '';
  }

  private reload(): void {
    this.resetInputs();
    this.owner = voiceVault.revision;
    this.unavailable = false;
    let saved: VoiceRecord | null = null;
    try {
      saved = voiceVault.load();
    } catch {
      this.unavailable = !voiceVault.needsRemoval;
      this.notice = 'readError';
    }
    this.retryClear = voiceVault.needsRemoval;
    if (this.retryClear) this.notice = 'clearError';
    this.editing = saved?.selected === true;
    this.legacy = saved?.auth.legacy ?? false;
    this.maskedKey = maskVoiceSecret(saved?.auth.apiKey ?? '');
    this.maskedId = maskVoiceSecret(saved?.auth.appId ?? '');
    this.maskedToken = maskVoiceSecret(saved?.auth.accessToken ?? '');
    this.resource = saved?.auth.resourceId ?? ASR_RESOURCE;
    this.polish = saved?.polish ?? defaultPolish();
  }

  private useSystem(): void {
    if (!this.current()) return;
    try {
      const record = voiceVault.load();
      if (record?.selected) voiceVault.save(record, false);
      this.reload();
    } catch {
      this.notice = 'saveError';
    }
  }

  private useCloud(): void {
    if (!this.current() || this.unavailable || !allowsVolcengine()) return;
    try {
      const record = voiceVault.load();
      if (record && !record.selected) voiceVault.save(record, true);
      this.editing = true;
      this.changed();
    } catch {
      this.notice = 'saveError';
    }
  }

  private submit(testing: boolean): void {
    if (!this.current() || this.unavailable || this.testing || !allowsVolcengine()) return;
    let saved: VoiceRecord | null;
    try {
      saved = voiceVault.load();
    } catch {
      this.notice = 'readError';
      return;
    }
    let auth: VoiceCredentials;
    try {
      auth = normalizeVoiceCredentials({
        legacy: this.legacy, apiKey: this.apiKey.trim() || saved?.auth.apiKey || '',
        appId: this.appId.trim() || saved?.auth.appId || '', accessToken: this.token.trim() || saved?.auth.accessToken || '',
        resourceId: this.resource,
      });
    } catch {
      this.notice = 'invalid';
      return;
    }
    const id = ++this.attempt;
    const current = (): boolean => id === this.attempt && this.current() && allowsVolcengine();
    const approved = (): void => {
      if (!current()) return;
      if (testing) {
        this.test(auth, id);
        return;
      }
      try {
        voiceVault.save({ auth, polish: this.polish, consent: true }, true);
        this.reload();
        this.notice = 'saved';
      } catch {
        this.notice = 'saveError';
      }
    };
    if (saved?.consent) {
      approved();
      return;
    }
    const copy = voiceText(this.language);
    showAppAlert(this.getUIContext(), {
      title: copy.consentTitle, message: copy.consent + (testing ? '\n\n' + copy.clip : ''),
      primaryButton: { value: copy.cancel, action: (): void => {} },
      secondaryButton: { value: copy.agree, action: approved },
    }, current, (): void => this.submit(testing));
  }

  private test(auth: VoiceCredentials, id: number): void {
    this.notice = '';
    this.testing = true;
    const current = (): boolean => id === this.attempt && this.current();
    const done = (notice: Feedback): void => {
      if (id !== this.attempt) return;
      this.notice = current() ? notice : '';
      this.testing = false;
      this.probe = undefined;
    };
    this.probe = new VolcengineVoiceInput({ auth, polish: this.polish, consent: true }, this.owner, true);
    this.probe.start({
      current, started: (): void => {}, result: (): void => {},
      cancelled: (): void => done(''), complete: (): void => done('verified'),
      failed: (reason?: AsrFailure): void => done(reason ?? 'network'),
    });
  }

  private confirmClear(): void {
    if (!this.current()) return;
    this.changed();
    const id = this.attempt;
    const copy = voiceText(this.language);
    showAppAlert(this.getUIContext(), {
      title: copy.clear, message: copy.clearPrompt,
      primaryButton: { value: copy.cancel, action: (): void => {} },
      secondaryButton: { value: copy.clear, fontColor: this.palette.dangerStrong, action: (): void => {
        try {
          voiceVault.clear();
          this.reload();
          this.notice = 'cleared';
        } catch {
          this.reload();
          this.notice = 'clearError';
        }
      } },
    }, (): boolean => id === this.attempt && this.current(), (): void => this.confirmClear());
  }

  private get feedback(): string {
    const copy = voiceText(this.language);
    switch (this.notice) {
      case '': return '';
      case 'invalid': return copy.invalid;
      case 'saved': return copy.saved;
      case 'cleared': return copy.cleared;
      case 'verified': return copy.verified;
      case 'readError': return copy.readError;
      case 'saveError': return copy.saveError;
      case 'clearError': return copy.clearError;
      default: return voiceFailure(this.language, this.notice);
    }
  }

  private resourceOptions(): SelectOption[] {
    const copy = voiceText(this.language);
    return [
      { value: 'Doubao 2.0 · ' + copy.hourly }, { value: 'Doubao 2.0 · ' + copy.concurrent },
      { value: 'Doubao 1.0 · ' + copy.hourly }, { value: 'Doubao 1.0 · ' + copy.concurrent },
      { value: copy.custom },
    ];
  }

  @Builder
  private Secret(field: string) {
    TextInput({
      text: field === 'API Key' ? this.apiKey : field === 'App ID' ? this.appId : this.token,
      placeholder: field + '  ' + (field === 'API Key' ? this.maskedKey : field === 'App ID' ? this.maskedId : this.maskedToken),
    })
      .placeholderColor(this.palette.ink2)
      .type(InputType.Password).showPasswordIcon(false).enableAutoFill(false).copyOption(CopyOptions.None)
      .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
      .onChange((value: string): void => {
        this.changed();
        if (field === 'API Key') this.apiKey = value;
        else if (field === 'App ID') this.appId = value;
        else this.token = value;
      });
  }

  @Builder
  private PolishOption(index: number) {
    Row({ space: 8 }) {
      Text(index === 0 ? voiceText(this.language).punctuation : index === 1 ? voiceText(this.language).numbers :
        index === 2 ? voiceText(this.language).fillers : voiceText(this.language).refine)
        .layoutWeight(1).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink);
      Toggle({ type: ToggleType.Switch, isOn: index === 0 ? this.polish.punctuation : index === 1 ? this.polish.numbers :
        index === 2 ? this.polish.fillers : this.polish.refine })
        .selectedColor(this.palette.control)
        .onChange((value: boolean): void => {
          this.changed();
          if (index === 0) this.polish.punctuation = value;
          else if (index === 1) this.polish.numbers = value;
          else if (index === 2) this.polish.fillers = value;
          else this.polish.refine = value;
        });
    }.width('100%');
  }

  build() {
    WithTheme({ colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      this.VoiceContent();
    }
  }

  @Builder
  private VoiceContent() {
    Column({ space: 14 }) {
      Column({ space: 10 }) {
        YuyuButton({
          text: voiceText(this.language).system, palette: this.palette, textSizeIndex: this.textSizeIndex,
          buttonStyle: this.selected ? 'ghost' : 'primary', onTap: (): void => this.useSystem(),
        });
        Text(supportsVoiceInput() ? voiceText(this.language).supported : voiceText(this.language).unsupported)
          .width('100%').fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
        YuyuButton({
          text: voiceText(this.language).cloud, palette: this.palette, textSizeIndex: this.textSizeIndex,
          buttonStyle: this.selected ? 'primary' : 'ghost', enabledState: !this.unavailable && allowsVolcengine(),
          onTap: (): void => this.useCloud(),
        });
        Text(allowsVolcengine() ? voiceText(this.language).consent : voiceText(this.language).unavailable)
          .width('100%').fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
      }.padding(14).backgroundColor(this.palette.card).borderRadius(16);
      if (this.editing && !this.unavailable && allowsVolcengine()) {
        Column({ space: 12 }) {
          Text(voiceText(this.language).auth).width('100%')
            .fontSize(scaledFont(16, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
          Select([{ value: 'API Key' }, { value: 'App ID + Token' }])
            .selected(this.legacy ? 1 : 0).value(this.legacy ? 'App ID + Token' : 'API Key')
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).width('100%')
            .onSelect((index: number): void => { this.resetInputs(); this.legacy = index === 1; });
          if (this.legacy) {
            this.Secret('App ID');
            this.Secret('Access Token');
          } else {
            this.Secret('API Key');
          }
          Text(voiceText(this.language).resource).width('100%')
            .fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink);
          Select(this.resourceOptions())
            .selected(resources.includes(this.resource) ? resources.indexOf(this.resource) : 4)
            .value(this.resourceOptions()[resources.includes(this.resource) ? resources.indexOf(this.resource) : 4].value)
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).width('100%')
            .onSelect((index: number): void => { this.changed(); this.resource = resources[index] ?? ''; });
          if (!resources.includes(this.resource)) {
            TextInput({ text: this.resource, placeholder: ASR_RESOURCE })
              .placeholderColor(this.palette.ink2)
              .enableAutoFill(false).fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .onChange((value: string): void => { this.changed(); this.resource = value; });
          }
          Text(voiceText(this.language).storage)
            .width('100%').fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
        }.padding(14).backgroundColor(this.palette.card).borderRadius(16);
        Column({ space: 10 }) {
          Text(voiceText(this.language).polish).width('100%')
            .fontSize(scaledFont(16, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
          this.PolishOption(0);
          this.PolishOption(1);
          this.PolishOption(2);
          this.PolishOption(3);
        }.padding(14).backgroundColor(this.palette.card).borderRadius(16);
        YuyuButton({
          text: voiceText(this.language).save, palette: this.palette, textSizeIndex: this.textSizeIndex,
          enabledState: !this.testing, onTap: (): void => this.submit(false),
        });
        YuyuButton({
          text: this.testing ? voiceText(this.language).testing : voiceText(this.language).test,
          palette: this.palette, textSizeIndex: this.textSizeIndex, buttonStyle: 'subtle',
          enabledState: !this.testing, onTap: (): void => this.submit(true),
        });
        Text(voiceText(this.language).clip).width('100%')
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
      if (this.maskedKey || this.maskedToken || this.unavailable || this.retryClear) {
        YuyuButton({
          text: voiceText(this.language).clear, palette: this.palette, textSizeIndex: this.textSizeIndex,
          buttonStyle: 'danger', onTap: (): void => this.confirmClear(),
        });
      }
      if (this.notice) {
        Text(this.feedback).width('100%').fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink).padding(12).backgroundColor(this.palette.subtle).borderRadius(12);
      }
    }.width('100%');
  }
}
