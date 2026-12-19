'use client';

import {
  memo, useCallback, useEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent,
} from 'react';
import {
  arrangeCanvas, canvasKey, canvasNode, fitViewport, MAX_WIDTH, MAX_ZOOM, MIN_WIDTH, MIN_ZOOM,
  nodeHeight, sameLayout, snapshotLayout, transformView,
  type CanvasItem, type CanvasLayout, type CanvasNode, type Point, type Viewport,
} from '@/lib/canvas-geometry';

type CanvasProps = {
  items: CanvasItem[];
  layout: CanvasLayout;
  onChange: (layout: CanvasLayout) => void;
  onOpen: (item: CanvasItem) => void;
  onPreview: (item: CanvasItem) => void;
  disabled?: boolean;
  openDisabled?: boolean;
};

type Gesture = {
  view: Viewport;
  origin: Point;
  distance?: number;
  node?: CanvasNode;
  resizing?: boolean;
  moved?: boolean;
};

const center = { x: 0, y: 0 };
const tool = 'inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40';

function pointInCanvas(element: HTMLElement, clientX: number, clientY: number): Point {
  const rect = element.getBoundingClientRect();
  return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
}

function pinch(a: Point, b: Point) {
  return {
    origin: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

const Artwork = memo(function Artwork({ item, node, selected }: {
  item: CanvasItem; node: CanvasNode; selected: boolean;
}) {
  return (
    <button type="button" tabIndex={-1} data-artwork={canvasKey(node)} aria-pressed={selected}
      aria-label={`第 ${item.sequence + 1} 张：${item.prompt.slice(0, 80)}`}
      className={`absolute overflow-hidden rounded-lg bg-white shadow-md transition-shadow hover:shadow-xl ${selected ? 'z-10 ring-2 ring-blue-600' : ''}`}
      style={{ left: node.x, top: node.y, width: node.width, height: nodeHeight(item, node.width), cursor: 'inherit' }}>
      {/* Each result has a short-lived URL from the authenticated task API. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={item.src} alt="" draggable={false} loading="lazy" decoding="async"
        className="pointer-events-none h-full w-full object-contain" />
    </button>
  );
});

export default function InfiniteCanvas({ items, layout, onChange, onOpen, onPreview, disabled = false, openDisabled = false }: CanvasProps) {
  const board = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 460 });
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState('');
  const [newKeys, setNewKeys] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const byKey = useMemo(() => new Map(items.map((item) => [canvasKey(item), item])), [items]);
  const previousItems = useRef(byKey);
  const base = useMemo(() => arrangeCanvas(items, layout), [items, layout]);
  const [draft, setDraft] = useState<CanvasLayout | null>(null);
  const working = useRef<CanvasLayout | null>(null);
  const points = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = draft ?? base;
  const view = useMemo(() => current.viewport ?? fitViewport(current.nodes, byKey, size), [current, byKey, size]);
  const selectedNode = current.nodes.find((node) => canvasKey(node) === selection);
  const selected = selectedNode && byKey.get(selection);
  const empty = byKey.size === 0;
  const locked = disabled || empty;

  useEffect(() => {
    const element = board.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const previous = previousItems.current;
    previousItems.current = byKey;
    const added = [...byKey.keys()].filter((key) => !previous.has(key));
    if (previous.size && added.length) setNewKeys(added);
    else if (byKey.size < previous.size) setNewKeys((keys) => keys.filter((key) => byKey.has(key)));
    if (!byKey.has(selection)) setSelection('');
  }, [byKey, selection]);

  useEffect(() => {
    if (!expanded) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    board.current?.focus({ preventScroll: true });
    return () => { document.body.style.overflow = oldOverflow; };
  }, [expanded]);

  function update(next: CanvasLayout | null) {
    working.current = next;
    setDraft(next);
  }

  const commit = useCallback((next: CanvasLayout | null) => {
    if (!next || locked) return;
    // New results may arrive while the pointer is captured. Merge them before saving.
    const snapshot = snapshotLayout(arrangeCanvas(items, next));
    if (!sameLayout(snapshot, snapshotLayout(base))) onChange(snapshot);
  }, [base, items, locked, onChange]);

  // A delayed wheel event must use the latest items, layout and project callback.
  const lastCommit = useRef(commit);
  useEffect(() => { lastCommit.current = commit; }, [commit]);
  const finish = useCallback(() => {
    if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
    wheelTimer.current = null;
    points.current.clear();
    gesture.current = null;
    setDragging(false);
    const next = working.current;
    update(null);
    lastCommit.current(next);
  }, []);

  // Do not flush on every parent render: onChange may be an inline callback.
  useEffect(() => () => {
    if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
    lastCommit.current(working.current);
  }, []);

  useEffect(() => {
    if (locked) finish();
    window.addEventListener('blur', finish);
    return () => window.removeEventListener('blur', finish);
  }, [finish, locked]);

  useEffect(() => {
    const element = board.current;
    if (!element || locked) return;
    function wheel(event: WheelEvent) {
      if (!element || points.current.size || event.deltaY === 0) return;
      event.preventDefault();
      const start = working.current?.viewport ?? view;
      const anchor = pointInCanvas(element, event.clientX, event.clientY);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
      const factor = Math.exp(Math.max(-1, Math.min(1, -event.deltaY * unit * 0.0018)));
      const viewport = transformView(start, anchor, anchor, start.zoom * factor);
      if (viewport.zoom === start.zoom) return;
      update({ nodes: base.nodes, viewport });
      if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
      wheelTimer.current = setTimeout(finish, 160);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [base, finish, locked, size.height, view]);

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || empty || points.current.size >= 2) return;
    const target = event.target as HTMLElement;
    const key = target.closest<HTMLElement>('[data-artwork]')?.dataset.artwork;
    if (!points.current.size) setSelection(key ?? '');
    if (disabled) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
    wheelTimer.current = null;
    const point = pointInCanvas(event.currentTarget, event.clientX, event.clientY);
    points.current.set(event.pointerId, point);
    const [a, b] = points.current.values();
    const start = working.current?.viewport ?? view;
    gesture.current = b ? { view: start, ...pinch(a, b) } : {
      view: start, origin: point, node: current.nodes.find((node) => canvasKey(node) === key),
      resizing: target.closest('[data-resize]') !== null,
    };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || disabled || !points.current.has(event.pointerId)) return;
    const point = pointInCanvas(event.currentTarget, event.clientX, event.clientY);
    points.current.set(event.pointerId, point);
    const dx = point.x - start.origin.x, dy = point.y - start.origin.y;
    if (!start.distance && !start.moved && Math.hypot(dx, dy) < 4) return;
    start.moved = true;
    setDragging(true);
    const nodes = working.current?.nodes ?? base.nodes;
    if (start.distance) {
      const [a, b] = points.current.values();
      const next = pinch(a, b);
      update({ nodes, viewport: transformView(start.view, start.origin, next.origin, start.view.zoom * next.distance / start.distance) });
    } else if (start.node) {
      const node = start.node;
      const item = byKey.get(canvasKey(node));
      if (!item) return;
      const ratio = nodeHeight(item, 1);
      const change = start.resizing
        ? { width: node.width + (dx + dy * ratio) / ((1 + ratio ** 2) * start.view.zoom) }
        : { x: node.x + dx / start.view.zoom, y: node.y + dy / start.view.zoom };
      const moved = canvasNode({ ...node, ...change });
      update({ nodes: nodes.map((n) => canvasKey(n) === canvasKey(node) ? moved : n), viewport: start.view });
    } else {
      update({ nodes, viewport: transformView(start.view, start.origin, point) });
    }
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    if (!points.current.delete(event.pointerId)) return;
    const [remaining] = points.current.values();
    if (remaining) {
      gesture.current = { view: working.current?.viewport ?? view, origin: remaining };
    } else finish();
  }

  function apply(next: CanvasLayout) {
    if (locked || points.current.size) return;
    if (wheelTimer.current !== null) clearTimeout(wheelTimer.current);
    wheelTimer.current = null;
    update(null);
    commit(next);
  }

  function zoom(factor: number) {
    apply({ nodes: current.nodes, viewport: transformView(view, center, center, view.zoom * factor) });
  }

  function editSelection(change: Partial<Pick<CanvasNode, 'width' | 'x' | 'y'>>) {
    if (!selectedNode) return;
    apply({ nodes: current.nodes.map((node) => node === selectedNode ? canvasNode({ ...node, ...change }) : node), viewport: view });
  }

  function locate(keys: string[]) {
    const nodes = current.nodes.filter((node) => keys.includes(canvasKey(node)));
    if (!nodes.length) return;
    setSelection(canvasKey(nodes[0]));
    apply({ nodes: current.nodes, viewport: fitViewport(nodes, byKey, size) });
  }

  function cycle(step: number) {
    const index = selectedNode ? current.nodes.indexOf(selectedNode) : step > 0 ? -1 : 0;
    const next = current.nodes[(index + step + current.nodes.length) % current.nodes.length];
    if (next) locate([canvasKey(next)]);
  }

  function openSelection() {
    if (!selected || openDisabled) return;
    if (expanded) setExpanded(false);
    onOpen(selected);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing || points.current.size
      || document.querySelector('[aria-modal="true"]:not([data-canvas])')) return;
    const step = (event.shiftKey ? 40 : 8) / view.zoom;
    switch (event.key) {
      case 'Enter': if (selected) openSelection(); else cycle(1); break;
      case ' ': if (selected) onPreview(selected); else cycle(1); break;
      case '[': cycle(-1); break;
      case ']': cycle(1); break;
      case '+': case '=': zoom(1.2); break;
      case '-': zoom(1 / 1.2); break;
      case '0': apply({ nodes: current.nodes, viewport: null }); break;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        if (selectedNode) editSelection({ x: selectedNode.x + x, y: selectedNode.y + y });
        else apply({ nodes: current.nodes, viewport: transformView(view, { x: x * view.zoom, y: y * view.zoom }, center) });
        break;
      }
      default: return;
    }
    event.preventDefault();
  }

  const spacing = 22 * 2 ** (Math.log2(view.zoom) - Math.floor(Math.log2(view.zoom)));
  const offsetX = size.width / 2 - view.x * view.zoom;
  const offsetY = size.height / 2 - view.y * view.zoom;
  return (
    <section data-canvas="true" aria-label="作品画布" role={expanded ? 'dialog' : 'region'} aria-modal={expanded || undefined} onKeyDown={(event) => {
      if (document.querySelector('[aria-modal="true"]:not([data-canvas])')) return;
      if (expanded && event.key === 'Tab') {
        const targets = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), [tabindex="0"]');
        const first = targets[0], last = targets[targets.length - 1];
        if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === 'Escape') {
        if (expanded) setExpanded(false);
        else setSelection('');
      }
    }} className={`flex min-w-0 flex-col overflow-hidden bg-white ${expanded ? 'fixed inset-0 z-40 h-[100dvh]' : 'rounded-2xl border border-slate-200'}`}>
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-200 px-1.5 py-1 sm:px-3">
        <div className="flex items-center" role="group" aria-label="视图控制">
          <button type="button" className={tool} aria-label="缩小画布" disabled={locked || view.zoom <= MIN_ZOOM} onClick={() => zoom(1 / 1.2)}>−</button>
          <span className="w-12 text-center text-xs font-semibold tabular-nums text-slate-600">{Math.round(view.zoom * 100)}%</span>
          <button type="button" className={tool} aria-label="放大画布" disabled={locked || view.zoom >= MAX_ZOOM} onClick={() => zoom(1.2)}>＋</button>
          <button type="button" className={tool} disabled={locked} onClick={() => apply({ nodes: current.nodes, viewport: null })} title="适应全部作品 (0)">适应</button>
          <button type="button" className={tool} disabled={locked} onClick={() => {
            if (window.confirm('重新排列全部作品并重置图片尺寸？手动调整的位置和大小将被替换。')) apply(arrangeCanvas(items));
          }}>整理</button>
        </div>
        <div className="flex items-center gap-1">
          {newKeys.length > 0 && <button type="button" disabled={locked} className="ui-badge min-h-9 cursor-pointer disabled:opacity-50" onClick={() => {
            locate(newKeys); setNewKeys([]);
          }}>定位新增 {newKeys.length} 张</button>}
          <button type="button" className={tool} aria-expanded={expanded} title={expanded ? '收起画布 (Esc)' : '展开画布'} onClick={() => { finish(); setExpanded(!expanded); }}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d={expanded ? 'M2 7h5V2M13 2v5h5M18 13h-5v5M7 18v-5H2' : 'M2 7V2h5M13 2h5v5M18 13v5h-5M7 18H2v-5'} />
            </svg>
            {expanded ? '收起' : '展开'}
          </button>
        </div>
      </div>
      <div ref={board} tabIndex={0} role="region" aria-label="无限画布。方括号切换作品，方向键移动，空格预览，回车查看详情，加减号缩放，0 适应全部。"
        className={`relative isolate min-h-0 select-none overflow-hidden bg-slate-50 focus-visible:outline-offset-[-3px] ${expanded ? 'flex-1' : 'h-[clamp(300px,52dvh,620px)]'} ${locked ? '' : dragging ? 'touch-none cursor-grabbing' : 'touch-none cursor-grab'}`}
        style={{
          backgroundImage: 'radial-gradient(circle, #cbd5e1 1px, transparent 1.3px)',
          backgroundSize: `${spacing}px ${spacing}px`,
          backgroundPosition: `${offsetX % spacing}px ${offsetY % spacing}px`,
        }}
        onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
        onKeyDown={keyDown} onPointerLeave={() => { if (wheelTimer.current !== null) finish(); }}
        onClick={(event) => {
          // Screen readers may activate a button without any preceding pointer event.
          if (event.detail === 0) {
            const key = (event.target as HTMLElement).closest<HTMLElement>('[data-artwork]')?.dataset.artwork;
            if (key) setSelection(key);
          }
        }}
        onDoubleClick={() => { if (selected) onPreview(selected); }}>
        {empty ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
            <span className="mb-2 grid h-14 w-14 place-items-center rounded-2xl border border-blue-100 bg-white text-2xl text-blue-600 shadow-sm" aria-hidden="true">✦</span>
            <p className="font-medium text-slate-700">画布还是空的</p>
            <p className="ui-caption">生成成功后，图片会自动排列在这里。</p>
          </div>
        ) : (
          <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${offsetX}px, ${offsetY}px) scale(${view.zoom})` }}>
            {current.nodes.map((node) => {
              const key = canvasKey(node);
              const item = byKey.get(key);
              return item && <Artwork key={key} node={node} item={item} selected={key === selection} />;
            })}
          </div>
        )}
        {selected && selectedNode && !locked && (
          <div data-artwork={selection} data-resize="true" aria-hidden="true" title="拖动调整尺寸"
            className="absolute flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize items-center justify-center"
            style={{ left: offsetX + (selectedNode.x + selectedNode.width) * view.zoom,
              top: offsetY + (selectedNode.y + nodeHeight(selected, selectedNode.width)) * view.zoom }}>
            <span className="h-4 w-4 rounded border-2 border-white bg-blue-600 shadow ring-1 ring-blue-600" />
          </div>
        )}
      </div>
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-1 border-t border-slate-200 px-2 py-1.5 sm:px-3">
        <div className="flex min-w-0 items-center gap-1">
          <button type="button" className={tool} disabled={empty} aria-label="上一张作品" onClick={() => cycle(-1)}>‹</button>
          <span className="text-xs tabular-nums text-slate-600" aria-live="polite">{selectedNode ? `${current.nodes.indexOf(selectedNode) + 1} / ${current.nodes.length}` : `${current.nodes.length} 张`}</span>
          <button type="button" className={tool} disabled={empty} aria-label="下一张作品" onClick={() => cycle(1)}>›</button>
        </div>
        {selected && selectedNode ? (
          <>
            <div className="flex items-center gap-1">
              <button type="button" className={tool} aria-label="缩小选中作品" disabled={locked || selectedNode.width <= MIN_WIDTH} onClick={() => editSelection({ width: selectedNode.width / 1.15 })}>−</button>
              <span className="text-xs tabular-nums text-slate-500">宽 {Math.round(selectedNode.width)}</span>
              <button type="button" className={tool} aria-label="放大选中作品" disabled={locked || selectedNode.width >= MAX_WIDTH} onClick={() => editSelection({ width: selectedNode.width * 1.15 })}>＋</button>
            </div>
            <p className="hidden min-w-0 max-w-xs flex-1 truncate px-2 text-xs text-slate-500 md:block">{selected.prompt}</p>
            <div className="flex items-center gap-1.5 max-sm:w-full">
              <button type="button" className="ui-button-secondary flex-1" onClick={() => onPreview(selected)}>预览</button>
              <button type="button" className="ui-button-primary flex-1" disabled={openDisabled} onClick={openSelection}>查看详情</button>
            </div>
          </>
        ) : <p className="ui-caption px-2">{disabled ? '当前只读' : '拖动空白处平移 · 滚轮或双指缩放 · 点选图片编辑'}</p>}
      </div>
    </section>
  );
}
