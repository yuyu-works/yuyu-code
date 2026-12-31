// Effective agent, options, and Bot-following state of a Bot-bound routine.
// Pure ArkTS-strict TypeScript matching host `resolveRoutineExecution`.

import { decodeProviderModelChoice, providerEffortOptionId } from './AgentProviderModels';
import type { ModelChoiceOptionEntry } from './AgentProviderModels';
import type { BotView } from './BotModels';
import type { SessionConfig } from './DomainModels';
import type { Routine, RoutineOption } from './RoutineModels';

export interface RoutineRunAgent {
  agentId: string;
  options: RoutineOption[];
  followsBot: boolean;
}

const ROUTINE_EFFORT_OPTION_IDS: string[] = [
  'thought_level',
  'effort',
  'reasoning_effort',
  'thinking',
];

function cleanRoutineText(text: string | undefined): string | null {
  if (text === undefined) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function setRoutineOption(list: RoutineOption[], id: string, value: string | boolean): void {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) {
      list[i] = { id, value };
      return;
    }
  }
  list.push({ id, value });
}

function levelOptionFor(
  levels: Record<string, SessionConfig> | undefined,
  model: string,
): SessionConfig | undefined {
  if (levels === undefined || model.length === 0) return undefined;
  const keys = Object.keys(levels);
  if (!keys.includes(model)) return undefined;
  return levels[model];
}

export function routineRunAgent(
  botAgentId: string,
  botModel: string | undefined,
  botEffort: string | undefined,
  routineAgentId: string,
  routineOptions: RoutineOption[],
  inheritBotAgent: boolean | undefined,
  agentOptions: ModelChoiceOptionEntry | undefined,
): RoutineRunAgent {
  const inheritsAgent = inheritBotAgent === true;
  const agentId = inheritsAgent ? botAgentId : routineAgentId;

  const knownOptions: SessionConfig[] = [];
  if (agentOptions !== undefined) {
    for (let i = 0; i < agentOptions.config.length; i++) {
      knownOptions.push(agentOptions.config[i]);
    }
    if (agentOptions.levels !== undefined) {
      const levelKeys = Object.keys(agentOptions.levels);
      for (let i = 0; i < levelKeys.length; i++) {
        const entry = agentOptions.levels[levelKeys[i]];
        if (entry !== undefined) knownOptions.push(entry);
      }
    }
  }

  const options: RoutineOption[] = [];
  if (!inheritsAgent) {
    for (let i = 0; i < routineOptions.length; i++) {
      setRoutineOption(options, routineOptions[i].id, routineOptions[i].value);
    }
  }

  const isModelOpt = (opt: RoutineOption): boolean => {
    if (opt.id === 'model') return true;
    if (typeof opt.value === 'string' && decodeProviderModelChoice(opt.value) !== null) return true;
    for (let i = 0; i < knownOptions.length; i++) {
      if (knownOptions[i].id === opt.id && knownOptions[i].category === 'model') return true;
    }
    return false;
  };

  const isEffortOpt = (opt: RoutineOption): boolean => {
    if (ROUTINE_EFFORT_OPTION_IDS.includes(opt.id)) return true;
    for (let i = 0; i < knownOptions.length; i++) {
      if (knownOptions[i].id === opt.id && knownOptions[i].category === 'thought_level') return true;
    }
    return false;
  };

  const hasExplicitModel = !inheritsAgent && routineOptions.some(isModelOpt);
  const hasExplicitEffort = !inheritsAgent && routineOptions.some(isEffortOpt);

  let modelKey = 'model';
  if (agentOptions !== undefined) {
    for (let i = 0; i < agentOptions.config.length; i++) {
      const cfg = agentOptions.config[i];
      if (cfg.category === 'model' && cfg.id.length > 0) {
        modelKey = cfg.id;
        break;
      }
    }
  }

  const cleanedBotModel = cleanRoutineText(botModel);
  let model: string | null = null;
  if (hasExplicitModel) {
    let explicitVal: string | boolean | undefined = undefined;
    for (let i = 0; i < routineOptions.length; i++) {
      if (routineOptions[i].id === modelKey) {
        explicitVal = routineOptions[i].value;
        break;
      }
    }
    if (explicitVal === undefined) {
      for (let i = 0; i < routineOptions.length; i++) {
        if (routineOptions[i].id === 'model') {
          explicitVal = routineOptions[i].value;
          break;
        }
      }
    }
    if (explicitVal === undefined) {
      for (let i = 0; i < routineOptions.length; i++) {
        if (isModelOpt(routineOptions[i])) {
          explicitVal = routineOptions[i].value;
          break;
        }
      }
    }
    if (typeof explicitVal === 'string') model = explicitVal;
  } else if (agentId === botAgentId && cleanedBotModel !== null) {
    setRoutineOption(options, modelKey, cleanedBotModel);
    model = cleanedBotModel;
  }

  if (!hasExplicitEffort && agentId === botAgentId && (!hasExplicitModel || model === cleanedBotModel)) {
    const cleanedBotEffort = cleanRoutineText(botEffort);
    if (cleanedBotEffort !== null) {
      const providerChoice = model !== null ? decodeProviderModelChoice(model) : null;
      const providerKey = providerChoice !== null ? providerEffortOptionId(agentId) : null;
      const levelOpt = model !== null ? levelOptionFor(agentOptions?.levels, model) : undefined;
      const levelKey = levelOpt !== undefined && levelOpt.id.length > 0 ? levelOpt.id : null;
      let configKey: string | null = null;
      if (agentOptions !== undefined) {
        for (let i = 0; i < agentOptions.config.length; i++) {
          const cfg = agentOptions.config[i];
          if (cfg.category === 'thought_level' && cfg.id.length > 0) {
            configKey = cfg.id;
            break;
          }
        }
      }
      let knownKey: string | null = null;
      for (let i = 0; i < knownOptions.length; i++) {
        const cfg = knownOptions[i];
        if (cfg.category === 'thought_level' && cfg.id.length > 0) {
          knownKey = cfg.id;
          break;
        }
      }
      const effortKey = providerKey ?? levelKey ?? configKey ?? knownKey ?? 'thought_level';
      setRoutineOption(options, effortKey, cleanedBotEffort);
    }
  }

  const followsBot = inheritsAgent || (agentId === botAgentId && !hasExplicitModel && !hasExplicitEffort);
  return { agentId, options, followsBot };
}

/** The agent its next run uses: its Bot's while it follows the Bot, else its own. */
export function routineRunAgentId(routine: Routine, bot: BotView | undefined): string {
  return routine.inheritBotAgent === true ? bot?.agentId ?? routine.agentId : routine.agentId;
}
