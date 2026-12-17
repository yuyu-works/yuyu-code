// Vitest looks for a config up the folders, so without one here it loads the app's, which needs
// the app's own packages installed. No imports, as nothing here needs them.
export default { test: { include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'] } }
