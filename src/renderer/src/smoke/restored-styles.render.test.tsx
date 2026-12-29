import { expect, it } from 'vitest'

const sources = import.meta.glob<string>('../styles/{globals,yuyu-*}.css', {
  query: '?raw',
  import: 'default',
  eager: true,
})

// replaceSync drops imports. Follow the desktop entry so an unlinked sheet fails too.
const entry = sources['../styles/globals.css']
const imports = entry.matchAll(/^@import\s+['"]\.\/(yuyu-[^'"]+\.css)['"]/gm)
const sheet = new CSSStyleSheet()
const styles = Array.from(imports, ([, name]) => sources[`../styles/${name}`]).join('\n')
// The simulated browser drops selectors that span lines inside :not().
sheet.replaceSync(styles.replace(/\s+/g, ' '))
const rules = Array.from(sheet.cssRules).filter((rule) => rule instanceof CSSStyleRule)

it.each([
  ['.mx-errbox', 'display', 'flex'],
  ['.mx-errbox__ic', 'color', 'var(--danger)'],
  ['.mx-errbox__body', 'flex-grow', '1'],
  ['.mx-errbox__body b', 'display', 'block'],
  ['.mx-errbox__body p', 'overflow-wrap', 'anywhere'],
  ['.k-mcp-project-list code', 'display', 'block'],
  ['.k-mcp-project-list code', 'text-overflow', 'ellipsis'],
  ['.kc-stop', 'margin-left', 'auto'],
  ['.k-plug-group', 'display', 'grid'],
  ['.k-plug-line__end', 'display', 'inline-flex'],
  ['.mk5-status svg', 'flex-shrink', '0'],
  ['.k-mkt-stale__main', 'flex-direction', 'column'],
  ['.k-mkt-stale__main', 'overflow-wrap', 'anywhere'],
  ['.mx-mono', 'font-family', 'var(--font-mono)'],
  ['.k-share__title', 'display', 'flex'],
  ['.k-share__meta', 'color', 'var(--muted)'],
  ['.k-share__foot', 'justify-content', 'space-between'],
])('%s keeps its %s in the desktop stylesheet', (selector, property, value) => {
  const rule = rules.find((candidate) => candidate.selectorText === selector)
  expect(rule?.style.getPropertyValue(property)).toBe(value)
})

it('makes consent details selectable except inside controls', () => {
  const rule = rules.find(({ selectorText }) => selectorText.includes('.mx-sheet-foot__note'))
  expect(rule?.style.getPropertyValue('user-select')).toBe('text')
  // happy-dom does not match complex selectors inside :not(). Check each list separately.
  const [details, controls] = rule!.selectorText.split(':not(')
  const fields = details
    .slice(4, -1)
    .split(',')
    .map((part) => part.trim())
  expect(fields).toEqual(
    expect.arrayContaining([
      '.k-plug-quiet',
      '.mx-sheet-foot__note',
      '.mx-sheet-li__s',
      '.mx-sheet-li__t',
    ]),
  )
  const excluded = controls
    .slice(0, -1)
    .split(',')
    .map((part) => part.trim().replaceAll('"', "'"))
  expect(excluded).toEqual(expect.arrayContaining(['button *', 'label *', "[role='button'] *"]))
})
