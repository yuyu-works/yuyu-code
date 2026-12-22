import { AGENT_ICON_PX, type AgentPicture as Picture } from '@shared/agent-icon'

/** An `AgentPicture`'s place in the `<svg>` a mark is drawn in. */
export const PICTURE_VIEW_BOX = `0 0 ${AGENT_ICON_PX} ${AGENT_ICON_PX}`

/** A picture the user picked as an agent's icon. It has no one-color version, so it is as it is. */
export function AgentPicture({ src }: { src: Picture }) {
  return <image href={src} width={AGENT_ICON_PX} height={AGENT_ICON_PX} />
}
