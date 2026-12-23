// @ts-check
const PAGE = 'references'
const MOST = 4

/**
 * The images of each open page, since a reference works only on the page it was chosen on. The
 * script knows of an image what the app says: its reference, type and size, and when it ends.
 * @type {Map<string, { images: import('../../../v2').PluginMediaRef[], note: string }>}
 */
const pages = new Map()

/** @param {string} instance */
async function pageOf(instance) {
  const page = pages.get(instance) ?? { images: [], note: '' }
  pages.set(instance, page)
  // The user may have taken some off the page, and each ends after a while.
  const refs = page.images.map(({ ref }) => ref)
  if (refs.length) page.images = (await kettu.call('yuyu.media.describe', { refs })).items
  return page
}

const REASONS = new Map([
  ['unsupported_type', 'Choose still PNG, JPEG or WebP images'],
  ['too_large', `Choose up to ${MOST} images of up to 20 MiB and 32 million pixels each`],
])

async function canChoose() {
  const info = await kettu.call('yuyu.api.info').catch(() => null)
  return info?.capabilities?.includes('yuyu.files@1') === true
}

kettu.on('yuyu.page.data', async ({ instance }) => {
  if (!(await canChoose())) {
    return { body: [{ type: 'empty', icon: 'images', title: 'Add images in the desktop app' }] }
  }
  const page = await pageOf(instance)
  const items = page.images.map(({ ref, width, height }, index) => ({
    ref,
    width,
    height,
    alt: `Reference ${index + 1}`,
  }))
  return {
    body: [
      {
        type: 'form',
        children: [
          {
            type: 'mediaPicker',
            id: 'images',
            items,
            maxItems: MOST,
            reorderable: true,
            add: 'add',
          },
        ],
        submit: {
          type: 'button',
          action: 'use',
          label: 'Use these images',
          disabled: !items.length,
        },
      },
    ],
    aside: page.note ? [{ type: 'text', text: page.note }] : [],
  }
})

kettu.on('yuyu.page.action', async ({ instance, action, values }) => {
  const page = await pageOf(instance)
  if (action === 'add') {
    // Only here may a script ask: the picker opens for what the user just did on this page.
    const maxItems = MOST - page.images.length
    return kettu.call('yuyu.files.pick', { multiple: true, maxItems }).then(
      () => ({}),
      ({ code }) => ({
        notice: code === 'permission_denied' ? 'No images were added' : 'Try adding images again',
      }),
    )
  }
  // The images in the order the user left them, which is all the page still needs.
  const wanted = /** @type {string[]} */ (values.images)
  const unused = page.images.map(({ ref }) => ref).filter((ref) => !wanted.includes(ref))
  if (unused.length) await kettu.call('yuyu.media.release', { refs: unused })
  page.images = page.images
    .filter(({ ref }) => wanted.includes(ref))
    .sort((a, b) => wanted.indexOf(a.ref) - wanted.indexOf(b.ref))
  const bytes = page.images.reduce((total, image) => total + image.bytes, 0)
  return { notice: `Images: ${page.images.length}, bytes: ${bytes}`, refresh: true }
})

kettu.on('yuyu.page.result', async (result) => {
  const page = await pageOf(result.instance)
  page.note = ''
  if (result.outcome === 'accepted') page.images.push(...result.value.items)
  // A user who closes the picker wants nothing added, which needs no message.
  if (result.outcome === 'failed') {
    page.note = REASONS.get(result.failureCode) ?? 'The images could not be added'
  }
  await kettu.call('yuyu.pages.invalidate', { page: PAGE })
})

kettu.on('yuyu.page.closed', ({ instance }) => {
  pages.delete(instance)
})
