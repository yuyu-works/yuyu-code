import { evaluateAnswerOutcome } from '../main/ets/state/RequestAnswerFeedback.ts';
import { HostCallError, ownAnswers } from '../main/ets/state/HostSessions.ts';
// What a workflow's cards and pages are made of: their words, their rules and the small parts they share. A test
// loads a page with these, and gives its own stand-in for whatever it wants to look at or press.

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { mayHaveArrived } from '../main/ets/state/PendingSend.ts';
import { WorkflowStepOver } from '../main/ets/state/WorkflowNote.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import * as page from '../main/ets/yuyu/YuyuWorkflowPage.ts';
import * as record from '../main/ets/yuyu/YuyuWorkflowRecord.ts';
import * as returned from '../main/ets/yuyu/YuyuWorkflowReturnText.ts';
import * as run from '../main/ets/yuyu/YuyuWorkflowRun.ts';
import * as source from '../main/ets/yuyu/YuyuWorkflowSource.ts';
import * as suggestion from '../main/ets/yuyu/YuyuWorkflowSuggestion.ts';
import * as stopText from '../main/ets/yuyu/YuyuTaskStopText.ts';
import * as text from '../main/ets/yuyu/YuyuWorkflowText.ts';
import * as words from '../main/ets/yuyu/YuyuWorkflowWords.ts';

/** Each after what it is made of itself. */
const FILES = [
  'theme/Metrics', 'theme/PullColors', 'theme/Typography', 'theme/ArtifactStrings', 'theme/BotV2Strings', 'theme/DamagedPairingsStrings',
  'theme/HomeNewSessionStrings', 'theme/ProjectStrings', 'theme/RequestStrings', 'theme/SessionStrings', 'theme/Strings',
  'theme/PinStrings', 'theme/WorkflowStrings', 'theme/WorktreeStrings', 'components/GlassParts', 'components/TaskRing',
  'components/WorkflowCardParts', 'yuyu/YuyuTaskPauseDock',
];

/** Everything by its name. `given` takes the place of what has the same name, also inside the parts. */
export function workflowParts(given = {}) {
  const parts = {
    ...kit, HostCallError, HOST_FOREGROUND_KEY: 'kettu_host_foreground', APP_INACTIVE_PRIVACY_KEY: 'kettu_app_inactive_privacy', ownAnswers, evaluateAnswerOutcome, scaledFont: n => n, ANSWER_WAIT_OPACITY: 0.5,
    mayHaveArrived, WorkflowStepOver, partsWords, pendingErrorMessage, rpcFailureWords, yuyuUiCopy, ...page, ...record, ...returned, ...run, ...source, ...suggestion,
    ...stopText, ...text, ...words, agentMarkMedia: () => null, LengthMetrics: { vp: n => n },
    // The clock of a page that is drawn only for a test would keep the test from ending.
    setInterval: () => -1, clearInterval() {},
    ...given,
  };
  for (const file of FILES) Object.assign(parts, load(file + '.ets', parts), given);
  return parts;
}
