// Tells the system whether the app is light or dark, so that what the system draws for it (alerts,
// menus, pickers) has the colors of the app. While the system is told a mode, it reports that mode
// back as the phone's own, so what it says counts only while the app follows the phone.

export type ToldColorMode = 'light' | 'dark';

/** What the system offers for this; `EntryAbility` is the one that has it. */
export interface ColorModePort {
  /** Null follows the phone. */
  tell(mode: ToldColorMode | null): void;
  phoneIsDark(): boolean;
  publishPhoneIsDark(isDark: boolean): void;
}

/** How long the system gets to take back a mode it was told, before the phone's is read. */
export const FOLLOW_SETTLE_MS = 300;

export class SystemColorMode {
  private port: ColorModePort | undefined = undefined;
  private wanted: ToldColorMode | null = null;
  private told: ToldColorMode | null = null;

  /** The system takes a mode only once the page is loaded: what the app wanted before is told now. */
  attach(port: ColorModePort): void {
    this.port = port;
    this.apply();
  }

  /** The mode the app shows by its Appearance setting or its theme, or null while it follows the phone. */
  show(mode: ToldColorMode | null): void {
    this.wanted = mode;
    this.apply();
  }

  /** Whether what the system says now is the phone's own mode. */
  saysPhoneMode(): boolean {
    return this.told === null;
  }

  private apply(): void {
    const port = this.port;
    if (port === undefined || this.wanted === this.told) return;
    try {
      port.tell(this.wanted);
    } catch {
      return;
    }
    this.told = this.wanted;
    if (this.told !== null) return;
    // The phone may have changed meanwhile, and nothing is said when it has the mode that was told.
    setTimeout((): void => {
      if (this.told === null) port.publishPhoneIsDark(port.phoneIsDark());
    }, FOLLOW_SETTLE_MS);
  }
}

export const systemColorMode: SystemColorMode = new SystemColorMode();
