// Hidden sessions have no user setting sources. Rebuild only the model catalog so an
// endpoint, helper command or credential cannot ride along with the user's model choices.

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function applyHiddenUserSettings(
  flags: Record<string, unknown>,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  if (typeof settings.model === 'string') picked.model = settings.model
  const picker = record(settings.modelPicker)
  if (picker && Array.isArray(picker.options)) {
    picked.modelPicker = {
      ...(typeof picker.replaceBuiltInOptions === 'boolean'
        ? { replaceBuiltInOptions: picker.replaceBuiltInOptions }
        : {}),
      options: picker.options.flatMap((value: unknown) => {
        const row = record(value)
        if (!row || typeof row.model !== 'string') return []
        return [
          { model: row.model, ...(typeof row.label === 'string' ? { label: row.label } : {}) },
        ]
      }),
    }
  }
  if (Array.isArray(settings.availableModels)) {
    picked.availableModels = settings.availableModels.filter((model) => typeof model === 'string')
  }
  const overrides = record(settings.modelOverrides)
  if (overrides) {
    picked.modelOverrides = Object.fromEntries(
      Object.entries(overrides).filter(([, value]) => typeof value === 'string'),
    )
  }
  const models = record(settings.modelSettings)
  if (models) {
    picked.modelSettings = Object.fromEntries(
      Object.entries(models).map(([id, value]) => {
        const model = record(value)
        const effort = model?.effortLevel
        const window = model?.autoCompactWindow
        return [
          id,
          {
            ...(typeof effort === 'string' ? { effortLevel: effort } : {}),
            ...(typeof window === 'number' || window === 'auto'
              ? { autoCompactWindow: window }
              : {}),
          },
        ]
      }),
    )
  }
  Object.assign(flags, picked)
  return picked
}
