import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';

const source = fs.readFileSync(fileURLToPath(new URL('./image-request-key.ts', import.meta.url)), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function load(storage) {
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, window: { sessionStorage: storage },
    crypto: webcrypto, TextEncoder, Uint8Array });
  return mod.exports;
}

const data = { prompt: 'test', model: 'image-model', aspectRatio: '1:1', imageCount: 1 };
const reference = (bytes) => ({ type: 'image/png', size: bytes.length,
  arrayBuffer: async () => Uint8Array.from(bytes).buffer });
const store = new Map();
const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
let moduleApi = load(storage);
const first = await moduleApi.imageRequestKey(data, reference([1, 2]));
assert.equal(await moduleApi.imageRequestKey(data, reference([1, 2])), first);
assert.notEqual(await moduleApi.imageRequestKey(data, reference([1, 3])), first);
assert.notEqual(await moduleApi.imageRequestKey({ ...data, prompt: 'other' }, reference([1, 2])), first);
const projectKey = await moduleApi.imageRequestKey({ ...data, projectId: 'landscapes' }, reference([1, 2]));
assert.notEqual(projectKey, first);
assert.notEqual(await moduleApi.imageRequestKey({ ...data, projectId: 'posters' }, reference([1, 2])), projectKey);

// A new module instance represents a refreshed page in the same tab.
moduleApi = load(storage);
assert.equal(await moduleApi.imageRequestKey({ ...data, projectId: 'landscapes' }, reference([1, 2])), projectKey);
assert.equal(await moduleApi.imageRequestKey(data, reference([1, 2])), first);
assert.ok(Array.from(moduleApi.pendingImageRequestKeys()).includes(first));
moduleApi.forgetImageRequestKey(first);
assert.ok(!Array.from(moduleApi.pendingImageRequestKeys()).includes(first));
assert.notEqual(await moduleApi.imageRequestKey(data, reference([1, 2])), first);

const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
moduleApi = load(blocked);
const memoryKey = await moduleApi.imageRequestKey(data);
assert.equal(await moduleApi.imageRequestKey(data), memoryKey);
moduleApi.forgetImageRequestKey(memoryKey);
assert.notEqual(await moduleApi.imageRequestKey(data), memoryKey);
console.log('Image request retry-key checks passed');
