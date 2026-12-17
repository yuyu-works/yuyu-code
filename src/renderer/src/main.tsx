import './boot/window'
import '@shared/url-parse-polyfill'
import './styles/globals.css'

import { bootstrap } from './app/bootstrap'
import { renderApp } from './app/render'
import { boot } from './boot/boot'

// The first render waits for the settings and the themes, an IPC round trip each and side by
// side, so it already has the user's language, text size and colors instead of switching a frame
// later.
void bootstrap().then(() => {
  boot.step('themed')
  renderApp(document.getElementById('root')!)
})
