import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const filename = fileURLToPath(new URL('./canvas-geometry.ts', import.meta.url));
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
vm.runInNewContext(code, { module: loaded, exports: loaded.exports }, { filename });
const { arrangeCanvas, canvasKey, canvasNode, fitViewport, nodeHeight, sameLayout, snapshotLayout, transformView } = loaded.exports;

const items = Array.from({ length: 500 }, (_, i) => ({
  taskId: `12345678-1234-1234-1234-${String(Math.floor(i / 4)).padStart(12, '0')}`,
  sequence: i % 4, src: 'https://example.test/?signature=private', prompt: 'private',
  width: i % 3 === 2 ? null : 768, height: i % 3 === 0 ? 1344 : 512,
}));
const byKey = new Map(items.map((item) => [canvasKey(item), item]));
const manual = { ...items[0], x: -100.1234, y: 78.999, width: 444.5678 };
const saved = {
  nodes: [manual, manual, { ...manual, taskId: 'removed' }, { ...items[2], x: 10, y: 950000, width: 64 }],
  viewport: { x: 12.3456, y: -300.456, zoom: 1.234 },
};
const layout = snapshotLayout(arrangeCanvas([...items, items[0]], saved));
assert.equal(new Set(layout.nodes.map(canvasKey)).size, 500);
assert.equal(layout.nodes.length, 500);
assert.equal(layout.nodes[0].x, -100.12);
assert.equal(layout.nodes[0].width, 444.57);
assert.equal(layout.nodes[1].y, 950000);
assert.equal(layout.viewport.zoom, 1.23);
assert.equal(layout.viewport.x, 12.35);
assert.ok(layout.nodes.slice(2).every((node) => node.y < 10000));
const encoded = JSON.stringify(layout);
assert.ok(Buffer.byteLength(encoded) < 100000);
assert.ok(!encoded.includes('private'));
assert.ok(sameLayout(layout, arrangeCanvas(items, layout)));
assert.ok(sameLayout(layout, snapshotLayout(arrangeCanvas(items, saved))));
assert.ok(!sameLayout(layout, { ...layout, viewport: null }));
for (const [i, node] of layout.nodes.entries()) {
  const bottom = node.y + nodeHeight(byKey.get(canvasKey(node)), node.width);
  for (const other of layout.nodes.slice(i + 1)) {
    assert.ok(node.x + node.width <= other.x || other.x + other.width <= node.x
      || bottom <= other.y || other.y + nodeHeight(byKey.get(canvasKey(other)), other.width) <= node.y);
  }
}

const size = { width: 700, height: 480 };
const initial = arrangeCanvas(items.slice(0, 4), null);
const fit = fitViewport(initial.nodes, byKey, size);
for (const node of initial.nodes) {
  assert.ok((node.x - fit.x) * fit.zoom >= -size.width / 2);
  assert.ok((node.y - fit.y) * fit.zoom >= -size.height / 2);
  assert.ok((node.x + node.width - fit.x) * fit.zoom <= size.width / 2);
  assert.ok((node.y + nodeHeight(byKey.get(canvasKey(node)), node.width) - fit.y) * fit.zoom <= size.height / 2);
}
assert.equal(fitViewport([], byKey, size).zoom, 1);
const start = { x: 55, y: -42 };
const end = { x: -3, y: 10 };
for (const [anchor, requested, zoom] of [[start, 20, 4], [end, 0.01, 0.1], [end, 1.5, 1.5]]) {
  const next = transformView(fit, start, anchor, requested);
  assert.equal(next.zoom, zoom);
  for (const axis of ['x', 'y']) {
    assert.ok(Math.abs(next[axis] + anchor[axis] / zoom - (fit[axis] + start[axis] / fit.zoom)) < 1e-8);
  }
}
const clamped = canvasNode({ ...manual, x: -1e9, y: 1e9, width: 1e9 });
assert.equal(clamped.x, -1e6);
assert.equal(clamped.y, 1e6);
assert.equal(clamped.width, 2048);
assert.equal(canvasNode({ ...manual, width: -1 }).width, 64);
console.log('Canvas geometry checks passed: placement, snapshots, fit, pan, pinch and zoom limits');
