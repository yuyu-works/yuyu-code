// External web link confirmation modal ported 1:1 from Kettu for iOS LinkConfirmation.swift.
// Displays the registrable site prominently, highlights the real host in bold inside the full URL,
// warns when userinfo before `@` makes the URL look like a different host, supports one-tap copy,
// and adapts to a centered dialog on foldable/tablet viewports (>= 600 vp).

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { COMPACT_SPLIT_MIN_VP, visibleInlineText } from '@yuyu/kit';
import { BOTTOM_INSET_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { showAppToast } from './ToastOverlay';
import { YuyuIcon } from './YuyuIcon';
import { Scrim } from './Scrim';

export const LINK_CONFIRM_KEY: string = 'kettu.pendingLinkUrl';
export const LINK_CONFIRM_BLOCKED_KEY: string = 'kettu.pendingLinkBlocked';

const MAX_LINK_DISPLAY_CHARS: number = 280;
const MAX_LINK_PREFIX_CHARS: number = 64;
const MAX_LINK_HOST_CHARS: number = 253;
const LINK_HOST_HEAD_CHARS: number = 40;
const LINK_HOST_TAIL_CHARS: number = 200;
const LINK_WARNING_SITE_HEAD_CHARS: number = 20;
const LINK_WARNING_SITE_TAIL_CHARS: number = 40;
const MAX_LOOKALIKE_DISPLAY_CHARS: number = 64;
const LRI: string = '\u2066';
const PDI: string = '\u2069';

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function sliceHead(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  let end = maxLen;
  if (isHighSurrogate(value.charCodeAt(end - 1)) && isLowSurrogate(value.charCodeAt(end))) {
    end--;
  }
  return value.substring(0, end);
}

function sliceTail(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  let start = value.length - maxLen;
  if (isHighSurrogate(value.charCodeAt(start - 1)) && isLowSurrogate(value.charCodeAt(start))) {
    start++;
  }
  return value.substring(start);
}

function clipMiddle(value: string, head: number, tail: number, limit: number = head + tail + 1): string {
  if (value.length <= limit) return value;
  return sliceHead(value, head) + '…' + sliceTail(value, tail);
}

function isolateLtr(value: string): string {
  return LRI + value + PDI;
}

export function displayLinkPrefix(info: ParsedLinkInfo): string {
  const visible = visibleInlineText(info.prefix);
  if (visible.length <= MAX_LINK_PREFIX_CHARS) return visible;
  const schemeEnd = visible.indexOf('://');
  if (schemeEnd >= 0 && visible.endsWith('@')) {
    const keep = Math.max(schemeEnd + 3, MAX_LINK_PREFIX_CHARS - 2);
    return sliceHead(visible, keep) + '…@';
  }
  return sliceHead(visible, MAX_LINK_PREFIX_CHARS - 1) + '…';
}

export function displayLinkHost(info: ParsedLinkInfo): string {
  return clipMiddle(visibleInlineText(info.host), LINK_HOST_HEAD_CHARS, LINK_HOST_TAIL_CHARS, MAX_LINK_HOST_CHARS);
}

export function displayLinkSite(info: ParsedLinkInfo): string {
  return clipMiddle(visibleInlineText(info.site), LINK_HOST_HEAD_CHARS, LINK_HOST_TAIL_CHARS, MAX_LINK_HOST_CHARS);
}

export function displayLinkWarningSite(info: ParsedLinkInfo): string {
  return clipMiddle(visibleInlineText(info.site), LINK_WARNING_SITE_HEAD_CHARS, LINK_WARNING_SITE_TAIL_CHARS);
}

export function displayLinkSuffix(info: ParsedLinkInfo): string {
  const visible = visibleInlineText(info.suffix);
  const prefixLen = displayLinkPrefix(info).length;
  const hostLen = displayLinkHost(info).length;
  const budget = Math.max(24, MAX_LINK_DISPLAY_CHARS - prefixLen - hostLen);
  if (visible.length <= budget) return visible;
  return sliceHead(visible, budget - 1) + '…';
}

export function displayLinkLookalike(info: ParsedLinkInfo): string {
  return clipMiddle(
    visibleInlineText(info.lookalike),
    LINK_WARNING_SITE_HEAD_CHARS,
    LINK_WARNING_SITE_TAIL_CHARS,
    MAX_LOOKALIKE_DISPLAY_CHARS,
  );
}

export interface ParsedLinkInfo {
  valid: boolean;
  url: string;
  site: string;
  host: string;
  lookalike: string;
  prefix: string;
  suffix: string;
}

/** Parses an http(s) URL into site, raw host, optional lookalike userinfo, and highlight spans. */
export function parseLinkConfirmation(raw: string): ParsedLinkInfo {
  const trimmed = raw.trim();
  const match = /^(https?:\/\/)([^/?#]*)(.*)$/i.exec(trimmed);
  if (match === null) {
    return { valid: false, url: trimmed, site: '', host: '', lookalike: '', prefix: trimmed, suffix: '' };
  }
  const schemePrefix = match[1];
  const authority = match[2];
  const rest = match[3];
  const atIndex = authority.lastIndexOf('@');
  let lookalike = '';
  let hostPort = authority;
  let beforeHost = schemePrefix;
  if (atIndex >= 0) {
    const userInfo = authority.substring(0, atIndex);
    const colon = userInfo.indexOf(':');
    const rawUser = colon >= 0 ? userInfo.substring(0, colon) : userInfo;
    try {
      lookalike = decodeURIComponent(rawUser);
    } catch {
      lookalike = rawUser;
    }
    hostPort = authority.substring(atIndex + 1);
    beforeHost = schemePrefix + authority.substring(0, atIndex + 1);
  }
  let host = hostPort;
  let portPart = '';
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close > 0) {
      host = hostPort.substring(0, close + 1);
      portPart = hostPort.substring(close + 1);
    }
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon >= 0) {
      host = hostPort.substring(0, colon);
      portPart = hostPort.substring(colon);
    }
  }
  if (host.length === 0) {
    return { valid: false, url: trimmed, site: '', host: '', lookalike: '', prefix: trimmed, suffix: '' };
  }
  let decodedHost = host;
  try {
    decodedHost = decodeURIComponent(host);
  } catch {
    decodedHost = host;
  }
  const site = decodedHost.toLowerCase().startsWith('www.') ? decodedHost.substring(4) : decodedHost;
  return {
    valid: true,
    url: trimmed,
    site,
    host,
    lookalike,
    prefix: beforeHost,
    suffix: portPart + rest,
  };
}

/** Asks the user before opening an http(s) web link. Returns false for non-http(s) URLs. */
export function askLinkConfirmation(url: string): boolean {
  const info = parseLinkConfirmation(url);
  if (!info.valid) {
    return false;
  }
  AppStorage.setOrCreate<boolean>(LINK_CONFIRM_BLOCKED_KEY, false);
  AppStorage.setOrCreate<string>(LINK_CONFIRM_KEY, info.url);
  return true;
}

/** Shows the link sheet in public-link-blocked mode (Copy link only, never opens browser). */
export function askBlockedPublicLink(url: string): boolean {
  const info = parseLinkConfirmation(url);
  if (!info.valid) {
    return false;
  }
  AppStorage.setOrCreate<boolean>(LINK_CONFIRM_BLOCKED_KEY, true);
  AppStorage.setOrCreate<string>(LINK_CONFIRM_KEY, info.url);
  return true;
}

export function dismissLinkConfirmation(): void {
  AppStorage.setOrCreate<boolean>(LINK_CONFIRM_BLOCKED_KEY, false);
  AppStorage.setOrCreate<string>(LINK_CONFIRM_KEY, '');
}

@Component
export struct LinkConfirmationOverlay {
  @StorageLink(LINK_CONFIRM_KEY) pendingUrl: string = '';
  @StorageLink(LINK_CONFIRM_BLOCKED_KEY) blockedPublic: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State copied: boolean = false;

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.language);
  }

  private isWideDialog(): boolean {
    return this.windowWidthVp >= COMPACT_SPLIT_MIN_VP;
  }

  private openConfirmed(url: string): void {
    this.copied = false;
    dismissLinkConfirmation();
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    openGuardedExternalLink(ctx, url, this.language);
  }

  private copyAndMaybeDismiss(url: string, closeAfter: boolean): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      void pasteboard.getSystemPasteboard().setData(data);
      if (closeAfter) {
        this.copied = false;
        dismissLinkConfirmation();
        showAppToast(yuyuInstanceCopy(this.language).actionCopied);
      } else {
        this.copied = true;
        setTimeout((): void => {
          this.copied = false;
        }, 1800);
      }
    } catch {
      // Ignore pasteboard errors.
    }
  }

  private copyUrl(url: string): void {
    this.copyAndMaybeDismiss(url, false);
  }

  @Builder
  private Card(info: ParsedLinkInfo) {
    Column({ space: 0 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: this.blockedPublic ? 'shield' : 'globe', iconSize: 18, tint: this.palette.ink2 });
        }
        .width(40)
        .height(40)
        .borderRadius(10)
        .backgroundColor(this.palette.codeBlock);

        Column({ space: 2 }) {
          Text(displayLinkSite(info))
            .fontSize(scaledFont(19, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .direction(Direction.Ltr)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .ellipsisMode(EllipsisMode.CENTER);
          Text(
            this.blockedPublic
              ? yuyuInstanceCopy(this.language).publicLinkBlockedToast
              : this.st().linkConfirmTitle,
          )
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.copied ? 'check' : 'copy',
            iconSize: 16,
            tint: this.copied ? this.palette.ok : this.palette.ink2,
          });
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(this.copied ? this.palette.successTint : this.palette.subtle)
        .accessibilityText(this.copied ? this.st().linkCopied : this.st().linkCopyUrl)
        .onClick((): void => this.copyUrl(info.url));
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text() {
        Span(displayLinkPrefix(info)).fontColor(this.palette.ink2);
        Span(displayLinkHost(info)).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Span(displayLinkSuffix(info)).fontColor(this.palette.ink2);
      }
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontFamily(MONO_FONT_FAMILY)
      .lineHeight(scaledFont(18, this.textSizeIndex))
      .direction(Direction.Ltr)
      .wordBreak(WordBreak.BREAK_ALL)
      .copyOption(CopyOptions.LocalDevice)
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .backgroundColor(this.palette.codeBlock)
      .borderRadius(10)
      .margin({ top: 14 });

      if (info.lookalike.length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
          Text(
            this.st().linkLookalikeWarning
              .replace('{site}', (): string => isolateLtr(displayLinkWarningSite(info)))
              .replace('{lookalike}', (): string => isolateLtr(displayLinkLookalike(info))),
          )
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .margin({ top: 10 });
      }

      Row({ space: 10 }) {
        Button(this.st().linkCancelAction, { type: ButtonType.Normal })
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(14)
          .height(46)
          .layoutWeight(1)
          .onClick((): void => {
            this.copied = false;
            dismissLinkConfirmation();
          });

        if (this.blockedPublic) {
          Button(yuyuInstanceCopy(this.language).actionCopyLink, { type: ButtonType.Normal })
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .borderRadius(14)
            .height(46)
            .layoutWeight(1)
            .onClick((): void => this.copyAndMaybeDismiss(info.url, true));
        } else {
          Button(this.st().linkOpenAction, { type: ButtonType.Normal })
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .borderRadius(14)
            .height(46)
            .layoutWeight(1)
            .onClick((): void => this.openConfirmed(info.url));
        }
      }
      .width('100%')
      .margin({ top: 16 });
    }
    .width('100%')
    .constraintSize({ maxWidth: this.isWideDialog() ? 460 : '100%' })
    .margin(this.isWideDialog() ? { left: 24, right: 24 } : 0)
    .padding({
      left: 18,
      right: 18,
      top: 20,
      bottom: this.isWideDialog() ? 20 : 22 + this.bottomInset,
    })
    .backgroundColor(this.palette.card)
    .borderRadius(this.isWideDialog() ? 22 : { topLeft: 24, topRight: 24 })
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 24, color: '#33000000', offsetY: this.isWideDialog() ? 8 : -4 });
  }

  build() {
    if (this.pendingUrl.length > 0 && parseLinkConfirmation(this.pendingUrl).valid) {
      Stack({ alignContent: this.isWideDialog() ? Alignment.Center : Alignment.Bottom }) {
        Scrim({ tint: '#55000000', onBack: (): void => {
            this.copied = false;
            dismissLinkConfirmation();
          } });
        this.Card(parseLinkConfirmation(this.pendingUrl));
      }
      .width('100%')
      .height('100%');
    }
  }
}
