import type { OwnRelayProblem } from '@shared/remote/own-relay'
import { RELAY_NOT_ALLOWED } from '@shared/yuyu/strings'

/** What a check of the owner's relay that did not pass says, by its problem. */
export const RELAY_PROBLEMS: Record<OwnRelayProblem, string> = {
  relay_not_allowed: `${RELAY_NOT_ALLOWED.en}.`,
  address: 'That is not a relay address. Paste the link the relay printed.',
  kettu: 'That is the Kettu relay. Run kettu relay kettu to use it.',
  http: 'Use https. Only a relay on this computer itself may use http.',
  key: 'The link has no access key. On the relay, kettu-relay link prints the link with its key.',
  unreachable: 'Cannot reach the relay. Check that it runs and that its port is open.',
  certificate: 'The relay showed a certificate that is not valid, or not the pinned one.',
  not_kettu: 'That address does not answer as a Kettu relay.',
  protocol: 'That relay speaks another protocol. Update the relay or this computer.',
  no_access_key: 'That relay takes no access key, so it is not a relay of your own.',
  key_refused:
    'The relay refused this key. On the relay, kettu-relay link prints the link with its current key.',
  duplicate: 'A self-hosted relay with that URL is already configured.',
  limit_reached: 'Maximum number of saved or enabled self-hosted relays reached.',
  not_found: 'No self-hosted relay with that ID exists.',
  invalid_name: 'Relay name must be at most 64 characters without control characters.',
}
