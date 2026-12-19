import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

function loadModule(name, globals = {}) {
  const filename = fileURLToPath(new URL(name, import.meta.url));
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, ...globals }, { filename });
  return loadedModule.exports;
}

const blockedStorage = {
  getItem() { throw new Error('blocked'); },
  setItem() { throw new Error('blocked'); },
  removeItem() { throw new Error('blocked'); },
};
const storage = loadModule('./browser-storage.ts', { window: { localStorage: blockedStorage } });
assert.equal(storage.readBrowserStorage('key'), null);
assert.doesNotThrow(() => storage.writeBrowserStorage('key', 'value'));
assert.doesNotThrow(() => storage.removeBrowserStorage('key'));

let response;
const { chatApi } = loadModule('./chat-api.ts', {
  require(name) {
    assert.equal(name, './api-client');
    return { apiClient: { stream: async () => response } };
  },
  FormData,
  TextDecoder,
});

function streamResponse(chunks) {
  const encoder = new TextEncoder();
  return {
    ok: true,
    body: new ReadableStream({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      },
    }),
  };
}

async function collect() {
  const events = [];
  for await (const event of chatApi.sendMessageStream('session', 'hello', 'model')) events.push(event.type);
  return events;
}

response = streamResponse(['data: {"type":"content","content":"你好"}\n\n', 'data: {"type":"done","usage":{"totalTokens":1},"cost":1}\n\n']);
assert.deepEqual(await collect(), ['content', 'done']);
response = streamResponse(['data: {"type":"error","message":"failed"}\n\n']);
assert.deepEqual(await collect(), ['error']);
response = streamResponse(['data: {"type":"done","usage":{"totalTokens":1},"cost":1}']);
assert.deepEqual(await collect(), ['done']);
let cancelled = false;
response = {
  ok: true,
  body: new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: {"type":"error","message":"failed"}\n\n')); },
    cancel() { cancelled = true; },
  }),
};
assert.deepEqual(await collect(), ['error']);
assert.equal(cancelled, true);
response = streamResponse(['data: {"type":"content","content":"partial"}\n\n']);
await assert.rejects(collect(), /聊天连接意外中断/);
response = streamResponse(['data: {"type":"done"']);
await assert.rejects(collect(), /聊天连接意外中断/);
response = { ok: true, body: null };
await assert.rejects(collect(), /没有返回数据流/);

// Exercise the real history-selection handler with a pending request token.
const imagePage = fs.readFileSync(fileURLToPath(new URL('../app/image/ImageStudio.tsx', import.meta.url)), 'utf8');
const pageAst = ts.createSourceFile('page.tsx', imagePage, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let selectHandler;
function findHandler(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'handleHistorySelect') selectHandler = node.getText(pageAst);
  ts.forEachChild(node, findHandler);
}
findHandler(pageAst);
assert.ok(selectHandler, 'history selection handler exists');
const selectionCode = ts.transpileModule(`${selectHandler}\nthis.selectHistory = handleHistorySelect;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const state = { pollRunRef: { current: 7 }, saved: 'original', task: null, polling: true, polled: null };
vm.runInNewContext(selectionCode, {
  pollRunRef: state.pollRunRef,
  setPolling: (value) => { state.polling = value; },
  setError: () => {},
  setNotice: () => {},
  setTask: (value) => { state.task = value; },
  ACTIVE_TASK_STORAGE_KEY: 'active',
  writeBrowserStorage: (_key, value) => { state.saved = value; },
  pollTask: (value) => { state.polled = value; state.pollRunRef.current += 1; },
  state,
  set selectHistory(fn) { state.selectHistory = fn; },
});
const staleRun = state.pollRunRef.current;
state.selectHistory({ id: 'finished', status: 'SUCCESS' });
assert.notEqual(state.pollRunRef.current, staleRun);
assert.equal(state.task.id, 'finished');
assert.equal(state.polling, false);
assert.equal(state.saved, 'original');
state.selectHistory({ id: 'pending', status: 'PROCESSING' });
assert.equal(state.saved, 'pending');
assert.equal(state.polled, 'pending');

const { findImageExample, imageExamples } = loadModule('./image-examples.ts');
assert.equal(findImageExample('custom'), undefined);
assert.equal(findImageExample(null), undefined);
for (const example of imageExamples) {
  assert.equal(findImageExample(example.id), example);
  assert.ok(example.prompt.length && example.prompt.length <= 4000);
  assert.ok(fs.existsSync(new URL(`../../public/examples/${example.id}.svg`, import.meta.url)));
}
const { estimateImageCost } = loadModule('./model-pricing.ts', { require: () => ({ PHOTON_SYMBOL: '✦' }) });
assert.equal(estimateImageCost({ perImage: 0 }, 4).total, 0.04);
assert.equal(estimateImageCost({ perImage: 0.1 }, 3).total, 0.3);
assert.equal(estimateImageCost({ perImage: 1.234567 }, 2).total, 2.469134);
console.log('Frontend reliability checks passed');
