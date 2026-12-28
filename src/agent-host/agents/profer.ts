import type { AgentDefinition } from '../catalog'
import { packageCli } from '../installed-cli'

export const PROFER: AgentDefinition = {
  id: 'profer',
  name: 'Profer',
  registryId: 'profer',
  limitsReason: 'not-yet-supported',
  launch: { kind: 'binary', command: 'profer', args: ['acp'] },
  cli: { ...packageCli('profer'), versionProbe: 'profer' },
  install: { hint: 'yuyu:detect.hint.profer', url: '' },
}
