import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./layout-queue.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = { exports: {} };
vm.runInNewContext(code, { module: mod, exports: mod.exports });
const { layoutQueue } = mod.exports;
const states = [], writes = [];
let finish;
const queue = layoutQueue(4, async (layout, revision) => {
  writes.push([layout, revision]);
  if (revision === 4) await new Promise(resolve => { finish = resolve; });
  return { revision: revision + 1 };
}, state => states.push(state));
const first = queue.change('a');
queue.change('b');
queue.change('c');
assert.deepEqual(writes, [['a', 4]]);
finish();
await first;
assert.deepEqual(writes, [['a', 4], ['c', 5]]);
assert.deepEqual(states, ['saving', 'saved']);
let count = 0;
const retry = layoutQueue(0, async (layout, revision) => {
  assert.equal(revision, 0);
  assert.equal(layout, 'latest');
  count++;
  if (count === 1) throw new Error('network');
  throw { status: 409 };
}, state => states.push(state));
await retry.change('latest');
assert.equal(states.at(-1), 'error');
await retry.retry();
assert.equal(states.at(-1), 'conflict');
await retry.change('conflicting');
assert.equal(count, 2);
queue.stop();
await queue.change('stale');
assert.equal(writes.length, 2);
console.log('Layout queue checks passed: serialization, coalescing, failure and conflicts');
