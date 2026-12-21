import { ipcRenderer } from 'electron'
import { processImage } from './plugin-image'

// One image per process. No page bridge, filenames, settings or plugin code.
ipcRenderer.once('plugin-media:parse', (_, bytes) => {
  void processImage(bytes)
    .catch(() => null)
    .then((result) => {
      ipcRenderer.send('plugin-media:result', result)
    })
})
