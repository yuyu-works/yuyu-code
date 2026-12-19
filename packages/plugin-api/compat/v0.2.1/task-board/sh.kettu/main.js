// @ts-check
/// <reference path="../../../../index.d.ts" />

/** @typedef {{ id: string, title: string, done: boolean }} Task */

/** @returns {Promise<Task[]>} */
async function tasks() {
  const keys = await kettu.call('storage.keys')
  const kept = await Promise.all(
    keys.filter((key) => key.startsWith('task:')).map((key) => kettu.call('storage.get', key)),
  )
  return /** @type {Task[]} */ (kept)
}

/** @param {string} title */
async function add(title) {
  const id = await kettu.call('random.bytes', 4)
  await kettu.call('storage.set', `task:${id}`, { id, title, done: false })
  await kettu.call('status.set', `${(await tasks()).length} tasks`)
  return id
}

/** @param {{ title: string, urgent?: boolean }} input */
exports.add_task = async ({ title, urgent }) => {
  await add(urgent ? `${title}!` : title)
  return `Added ${title}`
}

/** @param {{ text: string }} input */
exports.sign = async ({ text }) => {
  const key = (await kettu.call('settings.secret', 'signingKey')) ?? 'unset'
  const { hex } = await kettu.call('crypto.hmacSha256', { key, data: text })
  const digest = await kettu.call('crypto.sha256', { data: text })
  const packed = await kettu.call('encoding.base64Encode', { data: text, urlSafe: true })
  const back = await kettu.call('encoding.base64Decode', { data: packed.base64 })
  return { hmac: hex.length, sha256: digest.base64.length, same: back.text === text }
}

/** @param {unknown} input */
exports.about = async (input) => ({
  api: await kettu.call('api.version'),
  locale: await kettu.call('app.locale'),
  color: await kettu.call('app.colorMode'),
  order: await kettu.call('settings.get', 'order'),
  input,
  seen,
})

/** @type {string[]} */
const seen = []
kettu.on('app.locale', ({ locale }) => void seen.push(locale))
kettu.on('app.colorMode', ({ colorMode }) => void seen.push(colorMode))
kettu.on('settings.changed', ({ key, secret, value }) => {
  seen.push(`${key}=${secret ? 'secret' : value}`)
})

kettu.on('view.data', async ({ view, params }) => {
  if (view === 'tasks') {
    const list = await tasks()
    return {
      scope: ['All projects'],
      rows: list.map((task) => ({
        id: task.id,
        title: task.title,
        icon: 'check',
        badges: [{ text: task.done ? 'Done' : 'Open', tone: 'info' }],
        actions: [
          { id: 'open', label: 'Open', open: { view: 'task', params: { id: task.id } } },
          { id: 'remove', label: 'Remove', destructive: true, confirm: 'Remove this task?' },
        ],
      })),
      empty: { title: 'No tasks', description: 'Add one to begin.' },
      actions: [{ id: 'new', label: 'New task', primary: true, open: { view: 'edit' } }],
    }
  }
  if (view === 'task') {
    return {
      title: `Task ${params.id}`,
      fields: [{ label: 'Id', value: String(params.id), mono: true }],
      body: 'A **task** of the board.',
    }
  }
  if (view === 'edit') {
    return {
      fields: [
        { type: 'text', key: 'title', label: 'Title', required: true, maxLength: 80 },
        { type: 'switch', key: 'urgent', label: 'Urgent', value: false },
        {
          type: 'choice',
          key: 'size',
          label: 'Size',
          options: [{ value: 'small', label: 'Small' }],
          value: 'small',
        },
      ],
      submit: { id: 'save', label: 'Save', primary: true },
    }
  }
  return { text: 'Remove every task.', actions: [{ id: 'clear', label: 'Clear' }] }
})

kettu.on('view.action', async ({ action, row, values }) => {
  if (action === 'save') {
    await add(String(values?.title))
    return { notice: 'Saved', open: { view: 'tasks' } }
  }
  if (action === 'remove' && row) {
    await kettu.call('storage.delete', `task:${row}`)
    return
  }
  return { error: 'Nothing to clear' }
})

kettu.on('action.run', () => ({ open: { view: 'tasks' } }))
