import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'apps/frontend/src/lib/support-messages.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports });
const { appendSupportMessage, mergeSupportMessages, createSupportRequestGuard } = module.exports;

const message = (id, conversationId, second) => ({
  id, conversationId, createdAt: `2026-01-01T00:00:${second}Z`,
});
const old = message('old', 'a', '01');
const live = message('live', 'a', '02');
const other = message('other', 'b', '03');
// An SSE event received after the snapshot was requested must survive it.
const merged = mergeSupportMessages([old], [live, old]);
assert.equal(Array.from(merged, (item) => item.id).join(','), 'old,live');
assert.equal(appendSupportMessage(merged, live).length, 2);
assert.equal(Array.from(mergeSupportMessages([old], [other, live], 'a'), (item) => item.id).join(','), 'old,live');

// Out-of-order responses and an abandoned selection cannot become current.
const guard = createSupportRequestGuard();
const first = guard.start();
const second = guard.start();
assert.equal(guard.isCurrent(first), false);
assert.equal(guard.isCurrent(second), true);
guard.invalidate();
assert.equal(guard.isCurrent(second), false);
console.log('客服消息快照与请求竞态检查通过');
