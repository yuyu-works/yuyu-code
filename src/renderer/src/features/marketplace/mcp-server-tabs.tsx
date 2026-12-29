import type { MarketServer } from '@shared/marketplace'
import { ProjectsChoice } from './projects-choice'

export function McpProjectsChoice({ server }: { server: MarketServer }) {
  return <ProjectsChoice kind="mcp" item={server} />
}
