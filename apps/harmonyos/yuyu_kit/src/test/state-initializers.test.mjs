import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { blankComments, closing, split } from './host-contract.mjs';

// ArkUI 10905303 can first surface when the component becomes reachable from a page.
const needsDefault = new Set(['State', 'Provide', 'StorageLink', 'StorageProp', 'LocalStorageLink', 'LocalStorageProp']);

function missingDefaults(source) {
  const code = blankComments(source);
  const missing = [];
  for (const match of code.matchAll(/\bstruct\s+(\w+)\s*\{/g)) {
    const start = match.index + match[0].length;
    const body = code.slice(start, closing(code, start - 1));
    // Keep wrapped types and assignments together. Skip method bodies and nested expressions.
    const fields = body.replace(/\n\s*(?=[=|])|(?<=[:=|])\s*\n\s*/g, ' ');
    let decorator;
    for (let field of split(fields, ';\n')) {
      for (let tag; (tag = /^@(\w+)\s*/.exec(field));) {
        if (needsDefault.has(tag[1])) decorator = tag[1];
        field = field.slice(tag[0].length);
        if (field.startsWith('(')) field = field.slice(closing(field, 0) + 1).trimStart();
      }
      if (!field || !decorator) continue;
      const name = /^(?:(?:private|public|protected|readonly|static)\s+)*([\w$]+)/.exec(field);
      // Neither a function type nor an equals sign inside a string is an assignment.
      if (name && split(field.replaceAll('=>', '->'), '=').length === 1) {
        missing.push(match[1] + '.' + name[1] + ' @' + decorator);
      }
      decorator = undefined;
    }
  }
  return missing;
}

test('optional and definite assignment markers do not initialize decorated state', () => {
  assert.deepEqual(missingDefaults(`
    @Component
    export struct Example {
      @State private preview?: LocalPreview;
      @State private target?: LibraryRetry;
      @State private selected: LibraryRetry | undefined = undefined;
      @Provide('counter') count!: number;
      @StorageLink('a=b')
      @Watch('changed') private label: string;
      @StorageProp(KEY) private callback: () => void;
      @LocalStorageLink('flag') enabled: boolean;
      @LocalStorageProp('value') value?: number;
      @State @Watch('changed') private plan: Plan =
        createPlan();
      @State private reader: () => string = () => '';
      @Prop title?: string;
      @ObjectLink store: Store;
      // @State ignored: number;
      build() { Text('@State ignored: number;') }
    }
  `), ['Example.preview @State', 'Example.target @State', 'Example.count @Provide', 'Example.label @StorageLink',
    'Example.callback @StorageProp', 'Example.enabled @LocalStorageLink', 'Example.value @LocalStorageProp']);
});

test('ArkUI state, provided values and storage bindings have defaults in both modules', () => {
  const missing = [];
  for (const module of ['entry', 'yuyu_kit']) {
    const root = new URL('../../../' + module + '/src/', import.meta.url);
    for (const name of readdirSync(root, { recursive: true }).sort()) {
      if (!name.endsWith('.ets')) continue;
      for (const field of missingDefaults(readFileSync(new URL(name, root), 'utf8'))) {
        missing.push(module + '/src/' + name + ' ' + field);
      }
    }
  }
  assert.deepEqual(missing, [], 'Missing ArkUI initializer (10905303)\n' + missing.join('\n'));
});
