// A page over plain HTTP, such as a computer's address on the home network, is no secure context, and
// browsers leave `crypto.randomUUID` and `navigator.clipboard` out of one. The app uses both all over,
// so this fills in the parts it needs. Import it before any other module; what a browser has stays.

/** A version 4 UUID from the random bytes that every page gets. */
function randomUUID(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

/** Copies through a selection, which leaves the focus alone. Like the real one, it takes a click or a key. */
async function writeText(text: string): Promise<void> {
  const selection = document.getSelection()
  const kept = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const words = document.createElement('span')
  words.textContent = text
  words.style.cssText =
    'position:fixed;top:0;opacity:0;white-space:pre;-webkit-user-select:text;user-select:text'
  document.body.append(words)
  selection?.selectAllChildren(words)
  // The text alone: a selection would bring the page's fonts along.
  const put = (event: ClipboardEvent): void => {
    event.clipboardData?.setData('text/plain', text)
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener('copy', put, true)
  try {
    if (!document.execCommand('copy')) {
      throw new DOMException('The browser did not copy', 'NotAllowedError')
    }
  } finally {
    window.removeEventListener('copy', put, true)
    selection?.removeAllRanges()
    if (kept) selection?.addRange(kept)
    words.remove()
  }
}

if (typeof crypto.randomUUID !== 'function') {
  Object.defineProperty(crypto, 'randomUUID', { value: randomUUID, configurable: true })
}
if (navigator.clipboard === undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
}
