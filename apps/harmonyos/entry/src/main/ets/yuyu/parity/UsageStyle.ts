export class UsageStyle {
  desk: string;
  card: string;
  rail: string;
  thumb: string;
  smallRail: string;
  smallThumb: string;
  blue: string;
  gray: string;
  line: string;
  border: string;
  shadow: string;
  chart: string[];
  rings: string[];
  heat: string[];
  warning: string;
  danger: string;
  shades: number[] = [0.15, 0.32, 0.52, 0.74, 1];
  parts: string[] = ['#2878DB', '#80B1F2', '#13B482', '#F36A2D', '#8037FA'];

  constructor(dark: boolean) {
    this.desk = dark ? '#0E0E10' : '#F6F6F7';
    this.card = dark ? '#212124' : '#FFFFFF';
    this.rail = dark ? '#17FFFFFF' : '#11141A22';
    this.thumb = dark ? '#56565B' : this.card;
    this.smallRail = dark ? '#13FFFFFF' : '#0D141A22';
    this.smallThumb = dark ? '#4B4B50' : this.card;
    this.blue = dark ? '#5B9AFF' : '#0060E2';
    this.gray = dark ? '#4C4D53' : '#D5D7DC';
    this.line = dark ? '#24FFFFFF' : '#1A141A22';
    this.border = dark ? '#00000000' : '#0D141A22';
    this.shadow = dark ? '#00000000' : '#07000000';
    this.chart = dark ? ['#5B7BFA', '#D9805A', '#12A594', '#C48F2A', this.gray] :
      ['#5B7BFA', '#E08A63', '#119FA0', '#E2A93B', this.gray];
    this.rings = dark ? ['#3987E5', '#D4A017', '#E5605A'] : ['#2A78D6', '#E5A000', '#DC3F3A'];
    this.warning = dark ? '#E0B04A' : '#A96F00';
    this.danger = dark ? '#EE7A74' : '#CF352F';
    this.heat = dark ? ['#323235', '#5D3929', '#8F4626', '#C9521D', '#FF702E'] :
      ['#F0F1F2', '#FFE0D2', '#FFB99B', '#FF8651', '#FF5A0A'];
  }
}

const lightStyle = new UsageStyle(false);
const darkStyle = new UsageStyle(true);

export function usageStyle(dark: boolean): UsageStyle {
  return dark ? darkStyle : lightStyle;
}
