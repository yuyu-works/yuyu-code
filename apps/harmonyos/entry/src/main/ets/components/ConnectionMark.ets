import type { HostSignal } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';

export function signalColor(signal: HostSignal, palette: ThemePalette): string {
  switch (signal) {
    case 'connected': return palette.online;
    case 'connecting': return palette.control;
    case 'reconnecting': return palette.attDot;
    case 'unreachable': return palette.limitBad;
    default: return palette.faint;
  }
}

@Component
export struct ConnectionMark {
  @Prop @Watch('updatePulse') signal: HostSignal = 'offline';
  @Prop palette: ThemePalette;
  @Prop dotSize: number = 6;
  @State pulseOpacity: number = 1;
  private pulseTimer: number = -1;

  aboutToAppear(): void { this.updatePulse(); }
  aboutToDisappear(): void { clearInterval(this.pulseTimer); }

  updatePulse(): void {
    clearInterval(this.pulseTimer);
    this.pulseOpacity = 1;
    if (this.signal === 'connecting' || this.signal === 'reconnecting') {
      this.pulseTimer = setInterval((): void => {
        this.pulseOpacity = 0.6 + Math.sin(Date.now() * Math.PI / 700) * 0.4;
      }, 100);
    }
  }

  build() {
    Column()
      .width(this.dotSize).height(this.dotSize).borderRadius(this.dotSize / 2)
      .backgroundColor(this.signal === 'offline' ? Color.Transparent : signalColor(this.signal, this.palette))
      .border({ width: this.signal === 'offline' ? Math.max(1.2, this.dotSize * 0.2) : 0, color: signalColor(this.signal, this.palette) })
      .opacity(this.pulseOpacity)
      .accessibilityLevel('no');
  }
}
