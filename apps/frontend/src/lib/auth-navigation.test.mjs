import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const filename = fileURLToPath(new URL('./auth-navigation.ts', import.meta.url));
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function runNavigation(search) {
  const loaded = { exports: {} };
  let destination;
  const window = {
    location: {
      origin: 'https://lumina.example',
      search,
      replace(path) { destination = path; },
    },
  };

  vm.runInNewContext(code, {
    module: loaded,
    exports: loaded.exports,
    window,
    URL,
    URLSearchParams,
  }, { filename });
  loaded.exports.navigateAfterLogin();
  return destination;
}

assert.equal(runNavigation('?from=%2Fimage%3Fmode%3Dcreate'), '/image?mode=create');
assert.equal(runNavigation('?from=%2Fimage%3Fproject%3Dalpha'), '/image?project=alpha');
assert.equal(runNavigation('?from=%2Fcanvas%3Fproject%3Dalpha'), '/canvas?project=alpha');
assert.equal(runNavigation('?from=%2Fhistory%3Fproject%3Dunfiled'), '/history?project=unfiled');
assert.equal(runNavigation(''), '/');
assert.equal(runNavigation('?from=%2F%2Fevil.example%2Flogin'), '/');
assert.equal(runNavigation('?from=%2F%5Cevil.example%2Flogin'), '/');

console.log('Auth navigation checks passed: return path and same-origin redirect');
