import { heldSinceCall } from '../permission-gates'

class NeedsApproval extends Error {}

/** The sidebar and the Bot's grants have separate gates. Recheck the actual change under
 * the Bot's write lock, before touching either, and fall back to the ordinary card. */
export function projectPermission(sidebar: () => boolean, grant: () => boolean) {
  const canEdit = heldSinceCall(sidebar)
  const canGrant = heldSinceCall(grant)
  const passes = (changesGrant: boolean) => canGrant() || (!changesGrant && canEdit())
  return async <T>(
    changesGrant: boolean,
    apply: (check: (changesGrant: boolean) => void) => Promise<T>,
  ): Promise<T | null> => {
    if (!passes(changesGrant)) return null
    try {
      return await apply((changes) => {
        if (!passes(changes)) throw new NeedsApproval()
      })
    } catch (error) {
      if (error instanceof NeedsApproval) return null
      throw error
    }
  }
}
