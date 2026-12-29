// DevEco Code keeps one OpenCode message for each model request, including tool steps.
import { createOpenCodeStoreReader, type OpenCodeStore } from './opencode'

export const DEVECO: OpenCodeStore = {
  agentId: 'deveco',
  folder: 'deveco',
  variable: 'DEVECO_DB',
  file: 'deveco.db',
  skipCopied: true,
}

export const devecoReader = createOpenCodeStoreReader(DEVECO)
