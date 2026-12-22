import { create } from 'zustand'
import type { ProfilePrompt } from '@shared/plugin-profiles'
import { isWeb } from '@renderer/lib/platform'

type Prompt = ProfilePrompt | { pluginId: string }

export const usePluginProfiles = create<{ prompt: Prompt | null }>(() => ({ prompt: null }))

// A second request must never replace the editor the owner is typing in.
export function openPluginProfiles(prompt: Prompt): boolean {
  if (isWeb || usePluginProfiles.getState().prompt) return false
  usePluginProfiles.setState({ prompt })
  return true
}
