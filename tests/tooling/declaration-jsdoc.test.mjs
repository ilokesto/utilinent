import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

const repository = path.resolve(import.meta.dirname, '../..');

async function checkDeclarationDocs(root) {
  const files = (await readdir(root, { recursive: true }))
    .filter(file => file.endsWith('.d.ts')).sort();
  const program = ts.createProgram(files.map(file => path.join(root, file)), {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    types: ['react'],
  });
  const checker = program.getTypeChecker();
  const discovered = new Set();

  for (const file of files) {
    const source = program.getSourceFile(path.join(root, file));
    assert.equal(source.parseDiagnostics.length, 0, `${file}: invalid declaration syntax`);
    const symbols = new Map();
    const add = (name, declaration) => {
      const signatures = symbols.get(name) ?? [];
      signatures.push(declaration);
      symbols.set(name, signatures);
    };
    for (const declaration of source.statements) {
      if (!declaration.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        continue;
      }
      if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) {
        add(declaration.name?.text ?? 'default', declaration);
      } else if (ts.isVariableStatement(declaration)) {
        for (const variable of declaration.declarationList.declarations) {
          const type = checker.getTypeAtLocation(variable);
          if (type.getCallSignatures().length > 0) {
            add(variable.name.getText(source), declaration);
          }
        }
      }
    }
    for (const [name, signatures] of symbols) {
      discovered.add(name);
      const required = ['description', 'example'];
      assert.ok(signatures.some(signature => {
        const tags = ts.getJSDocTags(signature);
        return required.every(requiredTag => tags.some(tag => tag.tagName.text === requiredTag));
      }), `${file}: ${name} must retain @description and @example on a documented declaration`);
    }
  }
  return discovered;
}

test('declaration build: exported runtime API docs -> retains machine-consumed JSDoc tags', async () => {
  const discovered = await checkDeclarationDocs(path.join(repository, 'dist'));

  for (const name of ['PluginManager', 'ErrorBoundary', 'createProxy', 'Show', 'ClickAway',
    'useDebouncedCallback', 'useIsomorphicLayoutEffect']) {
    assert.ok(discovered.has(name), `Missing runtime declaration: ${name}`);
  }
});

test('declaration build: nested callable export missing its example -> identifies the declaration', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'utilinent-declaration-docs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'nested'));
  await writeFile(path.join(root, 'index.d.ts'), "export { complete, missing } from './nested/api.js';");
  const file = path.join(root, 'nested/api.d.ts');
  const source = `
export type Callback = () => void;
export declare const version: string;
/**
 * @description Returns a value.
 * @example complete(1)
 */
export declare function complete(value: number): number;
export declare function complete(value: string): string;
/**
 * @description Returns a second value.
 * @example missing()
 */
export declare const missing: Callback;
`;
  await writeFile(file, source);
  assert.deepEqual(await checkDeclarationDocs(root), new Set(['complete', 'missing']));
  await writeFile(file, source.replace(' * @example missing()\n', ''));

  await assert.rejects(checkDeclarationDocs(root), /nested[/\\]api\.d\.ts: missing must retain @description and @example/);
});
