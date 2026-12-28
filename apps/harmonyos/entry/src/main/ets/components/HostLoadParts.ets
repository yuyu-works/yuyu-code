// Host live load & power visual building blocks (1:1 port of LoadParts.swift, iOS PR #1):
// - HostLoadLine: compact 1-line summary for HostsView & HostViewPage
// - HostLoadTiles: CPU, Memory, Disk, I/O, Network tiles
// - HostLoadPowerCard: System/CPU power watts & Battery gauge
// - HostLoadSparkline: Canvas rolling sparkline for CPU & Memory history

import {
  formatBatteryFlowWatts,
  formatByteRate,
  formatDiskBytes,
  formatLoadPercent,
  formatMemoryOf,
  formatWatts,
  hostBatteryLevel,
  hostDiskLevel,
  hostDiskUsedShare,
  hostMemoryLevel,
  hostMemoryPercent,
  primaryPowerReading,
} from '@yuyu/kit';
import type { HostLoad, LiveLoadReading, LoadLevel } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

function levelColor(level: LoadLevel, palette: ThemePalette): string {
  if (level === 'critical') return palette.dangerStrong;
  if (level === 'warn') return palette.warning;
  return palette.ink;
}

function levelTint(level: LoadLevel, palette: ThemePalette): string {
  if (level === 'critical') return palette.dangerTint;
  if (level === 'warn') return palette.warningTint;
  return palette.subtle;
}

@Component
export struct HostLoadLine {
  @Prop load: HostLoad;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private summaryParts(): string {
    const parts: string[] = [];
    parts.push(`CPU ${formatLoadPercent(this.load.cpu.percent)}`);
    parts.push(`${this.language === 'zh-CN' ? '内存' : 'Mem'} ${formatLoadPercent(hostMemoryPercent(this.load.memory))}`);
    const power = primaryPowerReading(this.load.power);
    if (power !== undefined) {
      parts.push(formatWatts(power.watts));
    }
    if (this.load.battery?.percent !== undefined) {
      const pct = Math.round(this.load.battery.percent);
      parts.push(this.load.battery.charging ? `⚡${pct}%` : `${pct}%`);
    }
    return parts.join(' · ');
  }

  build() {
    Row({ space: 6 }) {
      YuyuIcon({ icon: 'activity', iconSize: 13, tint: this.palette.ink3 });
      Text(this.summaryParts())
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .alignItems(VerticalAlign.Center);
  }
}

@Component
export struct HostLoadTiles {
  @Prop load: HostLoad;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private memStateLabel(): string {
    const s = hostAdminStrings(this.language);
    if (this.load.memory.state === 'critical') return s.loadMemCritical;
    if (this.load.memory.state === 'tight') return s.loadMemTight;
    return s.loadMemPlenty;
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        // CPU Tile
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'activity', iconSize: 15, tint: this.palette.control });
            Text(hostAdminStrings(this.language).loadCpu)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .fontWeight(FontWeight.Medium);
          }
          Text(formatLoadPercent(this.load.cpu.percent))
            .fontSize(scaledFont(22, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.load.cpu.percent >= 90 ? this.palette.dangerStrong :
              this.load.cpu.percent >= 70 ? this.palette.warning : this.palette.ink);
          Text(`${this.load.cpu.cores} ${hostAdminStrings(this.language).loadCores}`)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .layoutWeight(1);

        // Memory Tile
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'layers', iconSize: 15, tint: this.palette.violet });
            Text(hostAdminStrings(this.language).loadMemory)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .fontWeight(FontWeight.Medium);
          }
          Text(formatLoadPercent(hostMemoryPercent(this.load.memory)))
            .fontSize(scaledFont(22, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(levelColor(hostMemoryLevel(this.load.memory), this.palette));
          Text(`${formatMemoryOf(this.load.memory, this.language === 'zh-CN')} · ${this.memStateLabel()}`)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .layoutWeight(1);
      }
      .width('100%');

      if (this.load.disk !== undefined) {
        Column({ space: 8 }) {
          Row() {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'database', iconSize: 15, tint: this.palette.ink2 });
              Text(this.load.disk.name.length > 0 ? this.load.disk.name : hostAdminStrings(this.language).loadDisk)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            Blank();
            Text(`${formatDiskBytes(this.load.disk.free)} ${hostAdminStrings(this.language).loadDiskFree}`)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(600)
              .fontColor(levelColor(hostDiskLevel(this.load.disk), this.palette));
          }
          .width('100%');

          Stack({ alignContent: Alignment.Start }) {
            Row()
              .width('100%')
              .height(6)
              .borderRadius(3)
              .backgroundColor(this.palette.subtle);
            Row()
              .width(`${Math.round(hostDiskUsedShare(this.load.disk) * 100)}%`)
              .height(6)
              .borderRadius(3)
              .backgroundColor(hostDiskLevel(this.load.disk) === 'critical' ? this.palette.dangerStrong :
                hostDiskLevel(this.load.disk) === 'warn' ? this.palette.warning : this.palette.control);
          }
          .width('100%');
        }
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
        .width('100%');
      }

      if (this.load.io !== undefined || this.load.network !== undefined) {
        Row({ space: 10 }) {
          if (this.load.io !== undefined) {
            Column({ space: 4 }) {
              Text(hostAdminStrings(this.language).loadIo)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(`${hostAdminStrings(this.language).loadRead} ${formatByteRate(this.load.io.readPerSecond)}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink);
              Text(`${hostAdminStrings(this.language).loadWrite} ${formatByteRate(this.load.io.writePerSecond)}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2);
            }
            .alignItems(HorizontalAlign.Start)
            .padding(12)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .layoutWeight(1);
          }

          if (this.load.network !== undefined) {
            Column({ space: 4 }) {
              Text(hostAdminStrings(this.language).loadNetwork)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(`${hostAdminStrings(this.language).loadDown} ${formatByteRate(this.load.network.receivePerSecond)}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink);
              Text(`${hostAdminStrings(this.language).loadUp} ${formatByteRate(this.load.network.sendPerSecond)}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2);
            }
            .alignItems(HorizontalAlign.Start)
            .padding(12)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .layoutWeight(1);
          }
        }
        .width('100%');
      }
    }
    .width('100%');
  }
}

@Component
export struct HostLoadPowerCard {
  @Prop load: HostLoad;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private batteryStateText(): string {
    const s = hostAdminStrings(this.language);
    const bat = this.load.battery;
    if (bat === undefined) return '';
    if (bat.charging) return s.loadBatteryCharging;
    if (bat.onBattery) {
      if (bat.minutesLeft !== undefined && bat.minutesLeft > 0) {
        const hrs = Math.floor(bat.minutesLeft / 60);
        const mins = Math.round(bat.minutesLeft % 60);
        const dur = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
        return `${s.loadBatteryOnBattery} · ${dur}`;
      }
      return s.loadBatteryOnBattery;
    }
    return s.loadBatteryPlugged;
  }

  build() {
    if (this.load.power !== undefined || this.load.battery !== undefined) {
      Column({ space: 10 }) {
        Row({ space: 10 }) {
          if (primaryPowerReading(this.load.power) !== undefined) {
            Column({ space: 4 }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'bolt', iconSize: 15, tint: this.palette.ink3 });
                Text(primaryPowerReading(this.load.power)?.kind === 'cpu'
                  ? hostAdminStrings(this.language).loadCpuPower
                  : hostAdminStrings(this.language).loadSystemPower)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              Text(formatWatts(primaryPowerReading(this.load.power)?.watts ?? 0))
                .fontSize(scaledFont(20, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink);
              if (this.load.power?.cpuWatts !== undefined && this.load.power?.systemWatts !== undefined) {
                Text(`CPU ${formatWatts(this.load.power.cpuWatts)}`)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
          }

          if (this.load.battery !== undefined) {
            Column({ space: 4 }) {
              Row({ space: 6 }) {
                YuyuIcon({
                  icon: 'power',
                  iconSize: 15,
                  tint: levelColor(hostBatteryLevel(this.load.battery), this.palette),
                });
                Text(hostAdminStrings(this.language).loadBattery)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              Text(this.load.battery.percent !== undefined ? `${Math.round(this.load.battery.percent)}%` : '–')
                .fontSize(scaledFont(20, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(levelColor(hostBatteryLevel(this.load.battery), this.palette));
              Text(this.batteryStateText())
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
              if (formatBatteryFlowWatts(this.load.battery, this.load.power) !== undefined) {
                Text(formatBatteryFlowWatts(this.load.battery, this.load.power) ?? '')
                  .fontSize(scaledFont(11, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink3);
              }
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(10)
            .backgroundColor(levelTint(hostBatteryLevel(this.load.battery), this.palette))
            .layoutWeight(1);
          }
        }
        .width('100%');
      }
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .width('100%');
    }
  }
}

@Component
export struct HostLoadSparkline {
  @Prop @Watch('redraw') readings: LiveLoadReading[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings);
  private canvasW: number = 300;
  private canvasH: number = 96;

  private redraw(): void {
    const ctx = this.ctx;
    const w = this.canvasW;
    const h = this.canvasH;
    if (w <= 0 || h <= 0) return;
    ctx.clearRect(0, 0, w, h);

    // Subtle horizontal guide lines at 25%, 50%, 75%
    ctx.strokeStyle = this.palette.lineSubtle;
    ctx.lineWidth = 1;
    const guides: number[] = [0.25, 0.5, 0.75];
    for (let i = 0; i < guides.length; i++) {
      const y = h * (1 - guides[i]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const pts = this.readings.slice(-60);
    if (pts.length < 2) return;

    const drawSeries = (pick: (r: LiveLoadReading) => number, color: string): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = (i / (pts.length - 1)) * w;
        const pct = Math.min(100, Math.max(0, pick(pts[i])));
        const y = h - 4 - (pct / 100) * (h - 8);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries((r: LiveLoadReading): number => r.memory, this.palette.violet);
    drawSeries((r: LiveLoadReading): number => r.cpu, this.palette.control);
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        Text(hostAdminStrings(this.language).loadHistoryTitle)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Blank();
        Row({ space: 4 }) {
          Column().width(8).height(8).borderRadius(4).backgroundColor(this.palette.control);
          Text(hostAdminStrings(this.language).loadCpu)
            .fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
        Row({ space: 4 }) {
          Column().width(8).height(8).borderRadius(4).backgroundColor(this.palette.violet);
          Text(hostAdminStrings(this.language).loadMemory)
            .fontSize(scaledFont(11.5, this.textSizeIndex)).fontColor(this.palette.ink3);
        }
      }
      .width('100%');

      Canvas(this.ctx)
        .width('100%')
        .height(96)
        .onReady((): void => {
          this.canvasW = this.ctx.width;
          this.canvasH = this.ctx.height;
          this.redraw();
        })
        .onAreaChange((_old: Area, next: Area): void => {
          this.canvasW = Number(next.width);
          this.canvasH = Number(next.height);
          this.redraw();
        });
    }
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .width('100%');
  }
}
