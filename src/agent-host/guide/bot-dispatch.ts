export const BOT_DISPATCH_PERMISSIONS =
  'To dispatch outside its workspace, a Bot needs an active target grant. ' +
  'When the owner dispatches directly from a personal Bot chat, the host takes the higher of ' +
  'the current chat level and the target grant, then applies explicit mode and source limits. ' +
  "External requests and restricted handoffs cannot inherit the owner's chat level. " +
  'A revoked grant cannot authorize new work.'
