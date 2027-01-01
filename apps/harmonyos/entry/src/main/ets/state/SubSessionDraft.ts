// Persistent draft key and option conversion for NewSubSessionPage.

import type { SessionProviderView } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { DraftOptions } from './ComposerDrafts';

/** With the drafts of its computer, which go when that is removed, and apart for each account that uses it. */
export function subSessionDraftId(hostId: string, parentId: string, owner: string): string {
  return `${hostId}/sub-session/${parentId}/${owner}`;
}

export interface SubSessionChoices {
  agentId: string;
  picks: Map<string, string | boolean>;
  providerSet: boolean;
  provider: SessionProviderView | null;
}

/** Converts explicit sub-session choices to DraftOptions; returns undefined when nothing was chosen. */
export function subSessionToDraftOptions(hostId: string, choices: SubSessionChoices): DraftOptions | undefined {
  const picksRecord: Record<string, string | boolean> = {};
  let hasPicks = false;
  choices.picks.forEach((value: string | boolean, key: string): void => {
    picksRecord[key] = value;
    hasPicks = true;
  });
  const hasAgent = choices.agentId.length > 0;
  if (!hasAgent && !hasPicks && !choices.providerSet) return undefined;
  const options: DraftOptions = { hostId };
  if (hasAgent) options.agentId = choices.agentId;
  if (hasPicks) options.picks = picksRecord;
  if (choices.providerSet) options.provider = choices.provider;
  return options;
}

/** Restores explicit sub-session choices from DraftOptions saved for the same computer. */
export function subSessionFromDraftOptions(
  hostId: string,
  options: DraftOptions | undefined,
): SubSessionChoices {
  const picks: Map<string, string | boolean> = new Map();
  if (options === undefined || (options.hostId !== undefined && options.hostId !== hostId)) {
    return { agentId: '', picks, providerSet: false, provider: null };
  }
  if (options.picks !== undefined) {
    const keys = Object.keys(options.picks);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      picks.set(k, options.picks[k]);
    }
  }
  const providerSet = options.provider !== undefined;
  return {
    agentId: options.agentId ?? '',
    picks,
    providerSet,
    provider: providerSet ? (options.provider ?? null) : null,
  };
}
