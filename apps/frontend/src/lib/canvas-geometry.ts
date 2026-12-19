export type CanvasItem = {
  taskId: string;
  sequence: number;
  src: string;
  prompt: string;
  width: number | null;
  height: number | null;
};

export type CanvasNode = {
  taskId: string;
  sequence: number;
  x: number;
  y: number;
  width: number;
};

export type Point = { x: number; y: number };
export type CanvasSize = { width: number; height: number };
// World coordinates of the screen centre; null keeps the view fitted on resize.
export type Viewport = Point & { zoom: number };
export type CanvasLayout = { nodes: CanvasNode[]; viewport: Viewport | null };

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const MIN_WIDTH = 64;
export const MAX_WIDTH = 2048;
const LIMIT = 1_000_000;

export function canvasKey(item: Pick<CanvasItem, 'taskId' | 'sequence'>) {
  return `${item.taskId}:${item.sequence}`;
}

function clamp(value: number, min: number, max: number, fallback = 0) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function position({ x, y }: Point): Point {
  return { x: clamp(x, -LIMIT, LIMIT), y: clamp(y, -LIMIT, LIMIT) };
}

export function canvasNode({ taskId, sequence, x, y, width }: CanvasNode): CanvasNode {
  // Whitelist persisted properties: never copy a signed URL or prompt from an item.
  return { taskId, sequence, ...position({ x, y }), width: clamp(width, MIN_WIDTH, MAX_WIDTH, 240) };
}

export function nodeHeight(item: CanvasItem, width: number) {
  const ratio = item.width && item.height && item.width > 0 && item.height > 0
    ? item.height / item.width : 1;
  return width * clamp(ratio, 1 / 3, 3, 1);
}

function viewportAt(point: Point, zoom: number): Viewport {
  return { ...position(point), zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM, 1) };
}

// Both pointer positions are relative to the centre of the canvas, in CSS pixels.
export function transformView(view: Viewport, start: Point, end: Point, zoom = view.zoom): Viewport {
  const nextZoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM, view.zoom);
  return viewportAt({
    x: view.x + (start.x / view.zoom - end.x / nextZoom),
    y: view.y + (start.y / view.zoom - end.y / nextZoom),
  }, nextZoom);
}

export function fitViewport(nodes: CanvasNode[], items: ReadonlyMap<string, CanvasItem>, size: CanvasSize): Viewport {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    const item = items.get(canvasKey(node));
    if (!item) continue;
    left = Math.min(left, node.x);
    top = Math.min(top, node.y);
    right = Math.max(right, node.x + node.width);
    bottom = Math.max(bottom, node.y + nodeHeight(item, node.width));
  }
  if (!Number.isFinite(left)) return { x: 0, y: 0, zoom: 1 };
  return viewportAt({ x: (left + right) / 2, y: (top + bottom) / 2 }, Math.min(
    (size.width - 56) / (right - left), (size.height - 56) / (bottom - top), 1.25,
  ));
}

export function arrangeCanvas(items: CanvasItem[], layout?: CanvasLayout | null): CanvasLayout {
  const remaining = new Map(items.map((item) => [canvasKey(item), item]));
  const nodes: CanvasNode[] = [];
  const columns = Math.max(1, Math.ceil(Math.sqrt(remaining.size * 1.35)));
  const width = clamp(Math.floor(2300 / columns), 96, 256);
  const gap = Math.round(width * 0.09);
  const lanes = Array.from({ length: columns }, (_, i) => ({
    x: i * (width + gap), y: 0, blocked: [] as { start: number; end: number }[],
  }));

  // Keep manual positions. In each column skip only the actual occupied spans,
  // so an isolated image very far down doesn't push new images off the board.
  for (const saved of layout?.nodes ?? []) {
    const key = canvasKey(saved);
    const item = remaining.get(key);
    if (!item) continue;
    const node = canvasNode(saved);
    nodes.push(node);
    remaining.delete(key);
    const end = Math.ceil(node.y + nodeHeight(item, node.width) + gap);
    for (const lane of lanes) {
      if (lane.x < node.x + node.width + gap && lane.x + width + gap > node.x) {
        lane.blocked.push({ start: node.y - gap, end });
      }
    }
  }
  for (const lane of lanes) lane.blocked.sort((a, b) => a.start - b.start);
  for (const item of remaining.values()) {
    const height = nodeHeight(item, width);
    let chosen = lanes[0];
    let bestY = Infinity;
    for (const lane of lanes) {
      let y = lane.y;
      for (const span of lane.blocked) {
        if (y + height <= span.start) break;
        y = Math.max(y, span.end);
      }
      if (y < bestY) {
        bestY = y;
        chosen = lane;
      }
    }
    nodes.push(canvasNode({ taskId: item.taskId, sequence: item.sequence, x: chosen.x, y: bestY, width }));
    chosen.y = Math.ceil(bestY + height + gap);
  }
  const view = layout?.viewport;
  return { nodes, viewport: view ? viewportAt(view, view.zoom) : null };
}

// Keep full precision while dragging; round only at the persistence boundary.
export function snapshotLayout(layout: CanvasLayout): CanvasLayout {
  const round = (value: number) => Math.round(value * 100) / 100;
  const view = layout.viewport;
  return {
    nodes: layout.nodes.map((node) => canvasNode({
      ...node, x: round(node.x), y: round(node.y), width: round(node.width),
    })),
    viewport: view ? viewportAt({ x: round(view.x), y: round(view.y) }, round(view.zoom)) : null,
  };
}

export function sameLayout(a: CanvasLayout, b: CanvasLayout) {
  return a.viewport?.x === b.viewport?.x && a.viewport?.y === b.viewport?.y
    && a.viewport?.zoom === b.viewport?.zoom && a.nodes.length === b.nodes.length
    && a.nodes.every((node, i) => {
      const other = b.nodes[i];
      return canvasKey(node) === canvasKey(other) && node.x === other.x
        && node.y === other.y && node.width === other.width;
    });
}
