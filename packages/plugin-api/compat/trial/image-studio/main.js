// @ts-check
async function canRunStudio() {
  const info = await kettu.call('yuyu.api.info').catch(() => null)
  return info?.platforms?.includes(2) && info.capabilities?.includes('yuyu.manifest@1')
}

kettu.on('view.data', async ({ params }) => {
  const ready = await canRunStudio()
  const image = ready && (await kettu.call('storage.get', 'preview'))
  const messages = new Map([
    ['loading', 'Preparing an image'],
    ['failure', 'Unable to generate an image'],
    ['denied', 'Permission denied'],
    ['full', 'Storage full'],
  ])
  const message = ready ? messages.get(params.state) : 'Upgrade Yuyu Code'
  return {
    scope: [message ?? (image ? 'Image saved' : 'No images')],
    fields: [{ key: 'prompt', type: 'text', label: 'Prompt', required: true }],
    submit: { id: 'generate', label: 'Generate offline', disabled: Boolean(message) },
  }
})

kettu.on('view.action', async ({ action, values }) => {
  if (!(await canRunStudio())) return { error: 'Upgrade Yuyu Code' }
  if (action !== 'generate' || typeof values?.prompt !== 'string' || !values.prompt.trim()) {
    return { error: 'Enter a prompt' }
  }
  // The adapter sends no prompt or bytes outside this sandbox.
  const prompt = values.prompt
  const fakeProvider = () => {
    const pixel = prompt.length % 256
    return { data: [{ width: 2, height: 2, grayscale: [0, pixel, pixel, 255] }] }
  }
  const [image] = fakeProvider().data
  await kettu.call('storage.set', 'preview', image)
  return { notice: 'Image saved' }
})
