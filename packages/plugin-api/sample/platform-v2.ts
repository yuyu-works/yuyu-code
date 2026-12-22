import type { PlatformSecret, PluginManifestV2, PluginPageData } from '../v2'

export const manifest = {
  $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
  name: 'feature-check',
  extensions: {
    'sh.kettu': { format: 1, script: './sh.kettu/main.js', api: 1 },
    'com.anzhiyu.yuyucode': {
      platform: 2,
      app: '>=999.0.0',
      requires: ['yuyu.manifest@1'],
      optional: ['yuyu.media@1'],
      optionalPermissions: ['usage.read'],
    },
  },
} satisfies PluginManifestV2

const secret = { key: 'token', type: 'secret', title: 'Token', access: 'inject' } as const
export const local: PlatformSecret = { ...secret, sync: false }
// @ts-expect-error An injected credential must explicitly opt out of sync.
export const implicit: PlatformSecret = secret
// @ts-expect-error An injected credential cannot sync.
export const synced: PlatformSecret = { ...secret, sync: true }

export const studioPage: PluginPageData = {
  body: [
    {
      type: 'imageComposer',
      id: 'prompt',
      maxLength: 8000,
      submit: { action: 'generate', label: 'Generate' },
    },
    {
      type: 'ideaCards',
      target: 'prompt',
      items: [{ id: 'i1', label: 'Warm light', prompt: 'A glass bottle on warm stone' }],
    },
  ],
}
