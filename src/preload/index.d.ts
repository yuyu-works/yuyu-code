import type { YuyuApi } from '@shared/ipc'

declare global {
  interface Window {
    kettu: YuyuApi
  }
}
