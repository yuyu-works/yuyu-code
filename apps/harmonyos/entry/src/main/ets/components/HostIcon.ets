// System logos for computers (macOS, Linux, Windows) and their rounded MarkTile container,
// ported from Kettu for iOS (HostIcon.swift and KitParts.swift).
// Apple and Tux paths are from Simple Icons (https://simpleicons.org, CC0).

import { LengthMetricsUnit } from '@kit.ArkUI';
import type { ThemePalette } from '../theme/Palette';
import { YuyuIcon } from './YuyuIcon';

export type HostSystemKind = 'macOS' | 'linux' | 'windows' | 'other';

const APPLE_PATH: string =
  'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701';

const LINUX_PATH: string =
  'M12.504 0c-.155 0-.315.008-.48.021-4.226.333-3.105 4.807-3.17 6.298-.076 1.092-.3 1.953-1.05 3.02-.885 1.051-2.127 2.75-2.716 4.521-.278.832-.41 1.684-.287 2.489a.424.424 0 00-.11.135c-.26.268-.45.6-.663.839-.199.199-.485.267-.797.4-.313.136-.658.269-.864.68-.09.189-.136.394-.132.602 0 .199.027.4.055.536.058.399.116.728.04.97-.249.68-.28 1.145-.106 1.484.174.334.535.47.94.601.81.2 1.91.135 2.774.6.926.466 1.866.67 2.616.47.526-.116.97-.464 1.208-.946.587-.003 1.23-.269 2.26-.334.699-.058 1.574.267 2.577.2.025.134.063.198.114.333l.003.003c.391.778 1.113 1.132 1.884 1.071.771-.06 1.592-.536 2.257-1.306.631-.765 1.683-1.084 2.378-1.503.348-.199.629-.469.649-.853.023-.4-.2-.811-.714-1.376v-.097l-.003-.003c-.17-.2-.25-.535-.338-.926-.085-.401-.182-.786-.492-1.046h-.003c-.059-.054-.123-.067-.188-.135a.357.357 0 00-.19-.064c.431-1.278.264-2.55-.173-3.694-.533-1.41-1.465-2.638-2.175-3.483-.796-1.005-1.576-1.957-1.56-3.368.026-2.152.236-6.133-3.544-6.139zM8.1 15.6a3.9 5.4 0 1 1 7.8 0a3.9 5.4 0 1 1 -7.8 0zM9.55 6.1a0.95 1.1875 0 1 1 1.9 0a0.95 1.1875 0 1 1 -1.9 0zM12.55 6.1a0.95 1.1875 0 1 1 1.9 0a0.95 1.1875 0 1 1 -1.9 0z';

const WINDOWS_PATH: string =
  'M0 0h11.4v11.4H0zM12.6 0H24v11.4H12.6zM0 12.6h11.4V24H0zM12.6 12.6H24V24H12.6z';

const LINUX_DISTRO_TOKENS: string[] = [
  'linux', 'ubuntu', 'debian', 'fedora', 'arch', 'alpine', 'almalinux', 'centos', 'deepin',
  'elementary', 'endeavouros', 'gentoo', 'kali', 'kubuntu', 'manjaro', 'mint', 'nixos',
  'opensuse', 'pop!_os', 'raspbian', 'rhel', 'rocky', 'slackware', 'solus', 'steamos',
  'suse', 'void', 'xubuntu', 'zorin', 'red hat',
];

export function resolveHostSystem(platform: string | undefined): HostSystemKind {
  if (platform === undefined || platform.length === 0) {
    return 'other';
  }
  const lower = platform.trim().toLowerCase();
  if (lower === 'darwin' || lower.startsWith('mac')) {
    return 'macOS';
  }
  if (lower === 'win32' || lower.startsWith('win')) {
    return 'windows';
  }
  for (let i = 0; i < LINUX_DISTRO_TOKENS.length; i++) {
    if (lower.includes(LINUX_DISTRO_TOKENS[i])) {
      return 'linux';
    }
  }
  return 'other';
}

export function platformDisplayName(platform: string | undefined): string {
  const kind = resolveHostSystem(platform);
  if (kind === 'macOS') {
    return 'macOS';
  }
  if (kind === 'windows') {
    return 'Windows';
  }
  if (kind === 'linux') {
    return 'Linux';
  }
  return platform !== undefined ? platform.trim() : '';
}

@Component
export struct HostIcon {
  @Prop @Watch('redraw') platform: string = '';
  @Prop @Watch('redraw') iconSize: number = 20;
  @Prop @Watch('redraw') tint: string = '#5C5C5C';
  private settings: RenderingContextSettings = new RenderingContextSettings(true);
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.settings, LengthMetricsUnit.PX);
  private ready: boolean = false;

  redraw(): void {
    if (!this.ready) {
      return;
    }
    const kind = resolveHostSystem(this.platform);
    if (kind === 'other') {
      return;
    }
    const ctx = this.ctx;
    const sizePx = this.getUIContext().vp2px(this.iconSize);
    ctx.resetTransform();
    ctx.clearRect(0, 0, sizePx, sizePx);
    // Match iOS HostIcon padding so the 4-square Windows logo has the same visual weight as Apple/Tux.
    const pad = kind === 'windows' ? 3.2 : 2.4;
    const span = 24 + 2 * pad;
    const scaleFactor = sizePx / span;
    ctx.scale(scaleFactor, scaleFactor);
    ctx.translate(pad, pad);
    ctx.fillStyle = this.tint;
    if (kind === 'macOS') {
      ctx.fill(new Path2D(APPLE_PATH));
    } else if (kind === 'linux') {
      // Tux belly & eyes are cut out with the even-odd rule.
      ctx.fill(new Path2D(LINUX_PATH), 'evenodd');
    } else {
      ctx.fill(new Path2D(WINDOWS_PATH));
    }
  }

  build() {
    if (resolveHostSystem(this.platform) === 'other') {
      YuyuIcon({ icon: 'computer', iconSize: this.iconSize, tint: this.tint });
    } else {
      Canvas(this.ctx)
        .width(this.iconSize)
        .height(this.iconSize)
        .onReady(() => {
          this.ready = true;
          this.redraw();
        });
    }
  }
}

@Component
export struct HostMarkTile {
  @Prop platform: string = '';
  @Prop palette: ThemePalette;
  @Prop tileSize: number = 40;
  @Prop tileRadius: number = 11;
  @Prop iconSize: number = 20;
  @Prop dimmed: boolean = false;
  @Prop raised: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      HostIcon({
        platform: this.platform,
        iconSize: this.iconSize,
        tint: this.raised ? this.palette.ink : this.palette.ink2,
      });
    }
    .width(this.tileSize)
    .height(this.tileSize)
    .borderRadius(this.tileRadius)
    .backgroundColor(this.raised ? this.palette.card : this.palette.subtle)
    .border({ width: 0.5, color: this.raised ? this.palette.line : this.palette.lineSubtle })
    .shadow(this.raised ? { radius: 8, color: '#14000000', offsetY: 2 } : { radius: 0, color: Color.Transparent })
    .opacity(this.dimmed ? 0.45 : 1)
    .accessibilityLevel('no');
  }
}
