// @ts-check
/// <reference path="../../../../index.d.ts" />

/** @type {string[]} */
const log = []

kettu.on('session.started', ({ session }) => void log.push(`started ${session.id}`))
kettu.on('session.toolFinished', ({ kind, status }) => void log.push(`${kind} ${status}`))
kettu.on('session.turnEnded', ({ outcome, durationMs }) => {
  log.push(`${outcome} in ${durationMs}`)
})
kettu.on('session.needsUser', ({ reason }) => void log.push(`needs ${reason}`))

kettu.on('session.beforeSend', async ({ sessionId, text }) => {
  const { sessions } = await kettu.call('sessions.list', { limit: 10 })
  const other = sessions.filter((session) => session.id !== sessionId)
  return {
    attach: [
      {
        title: 'Context',
        text: `${other.length} other, ${text?.length ?? 0} typed, ${log.join()}`,
      },
    ],
  }
})

kettu.on('session.permissionRequested', ({ request }) => {
  if (request.kind === 'execute' && request.command?.startsWith('git push --force')) {
    return { deny: 'Force pushes are off here.' }
  }
})

/** @param {string} id */
async function ticket(id) {
  const url = `https://tickets.example.com/api/${id}`
  const { status, body } = await kettu.call('network.fetch', url, {
    headers: { accept: 'application/json' },
    timeoutMs: 2000,
  })
  if (status !== 200) throw new Error(`The tracker answered ${status}`)
  return /** @type {{ title: string }} */ (JSON.parse(body))
}

kettu.on('mention.search', ({ query }) => ({
  items: [{ id: '7', title: `Ticket 7 ${query}`.trim(), end: 'open', icon: 'tag', word: 'T-7' }],
}))
kettu.on('mention.content', async ({ item }) => ({
  title: `Ticket ${item}`,
  text: (await ticket(item)).title,
}))
kettu.on('link.card', async ({ match }) => ({
  template: 'reference',
  label: `#${match.id}`,
  title: (await ticket(String(match.id))).title,
  badges: [{ text: 'Open', tone: 'success' }],
  fields: [{ label: 'Project', value: String(match.project) }],
  footer: { text: 'Tickets', tag: 'example' },
}))
