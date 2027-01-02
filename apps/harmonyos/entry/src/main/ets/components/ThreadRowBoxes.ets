import type { HostModelProvider, ModelChoiceOptionEntry } from '@yuyu/kit';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';

/** Stable reference box holding the current ThemePalette for thread rows without @Prop deep copying. */
export interface ThreadPaletteBox {
  current: ThemePalette;
}

/** Stable reference box holding the current YuyuStrings for thread rows without @Prop deep copying. */
export interface ThreadStringsBox {
  current: YuyuStrings;
}

/** Stable reference box holding host agent/provider tables for notice and step-check rows. */
export interface ThreadHostMetaBox {
  agentOptions: ModelChoiceOptionEntry[];
  providers: HostModelProvider[];
  hostAgents: LiveAgent[];
  providersRevision: number;
}
