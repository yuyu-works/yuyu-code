// Parameters of `sessions.create` that a prepared session can satisfy without starting afresh.

export const PREPARED_CREATE_PARAMS: ReadonlySet<string> = new Set([
  'agentId',
  'projectPath',
  'projectOwner',
  'parentId',
  'provider',
  'options',
  'preparedId',
  'prompt',
  'source',
  'title',
  'language',
  'device',
  'requestId',
])

export function fitsPreparedSession(params: object): boolean {
  return Object.entries(params).every(
    ([name, value]) => PREPARED_CREATE_PARAMS.has(name) || value === undefined || value === null,
  )
}
