export class UsageStyle {
  rail: string;
  smallRail: string;
  smallThumb: string;
  blue: string;
  gray: string;
  line: string;
  rings: string[];
  warning: string;
  danger: string;
  shades: number[] = [0.15, 0.32, 0.52, 0.74, 1];

  constructor(dark: boolean) {
    if (dark) this.shades = [0.14, 0.29, 0.47, 0.69, 1];
    this.rail = dark ? '#17FFFFFF' : '#11141A22';
    this.smallRail = dark ? '#13FFFFFF' : '#0D141A22';
    this.smallThumb = dark ? '#4B4B50' : '#FFFFFF';
    this.blue = dark ? '#5B9AFF' : '#0060E2';
    this.gray = dark ? '#4C4D53' : '#D5D7DC';
    this.line = dark ? '#24FFFFFF' : '#1A141A22';
    this.rings = dark ? ['#3987E5', '#D4A017', '#E5605A'] : ['#2A78D6', '#E5A000', '#DC3F3A'];
    this.warning = dark ? '#E0B04A' : '#A96F00';
    this.danger = dark ? '#EE7A74' : '#CF352F';
  }
}

const lightStyle = new UsageStyle(false);
const darkStyle = new UsageStyle(true);

export function usageStyle(dark: boolean): UsageStyle {
  return dark ? darkStyle : lightStyle;
}
