// The desktop window's first import, so the start screen has its words before the app's code runs.

import { startBoot } from './boot'

startBoot({ client: 'window', systemLocale: window.kettu.systemLocale })
