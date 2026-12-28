import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');

// A sheet as tall as its content moves up only until the line being typed shows, so the keyboard covers its buttons.
for (const path of ['components/FilesPage.ets', 'pages/TerminalPage.ets', 'pages/SurfacesPage.ets']) {
  test(`${path}: a sheet with a text field leaves room for its buttons above the keyboard`, () => {
    const code = source(path);
    const sheets = [...code.matchAll(/bindSheet\(\$\$this\.\w+, this\.(\w+), \{[^{}]*?\bheight:\s*SheetSize\.(\w+)/g)];
    const withField = sheets.filter(([, name]) => {
      const from = code.indexOf(`private ${name}()`);
      return code.slice(from, code.indexOf('\n  }\n', from)).includes('TextInput(');
    });
    assert.ok(withField.length > 0);
    for (const [, name, height] of withField) assert.notEqual(height, 'FIT_CONTENT', name);
  });
}
