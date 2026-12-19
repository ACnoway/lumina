'use client';

import {
  memo, useCallback, useEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent, type ReactNode,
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
  onReference?: (item: CanvasItem) => void;
  emptyContent?: ReactNode;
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
      style={{ left: node.x, top: node.y, width: node.width, height: nodeHeight(item, node.width) }}>
      {/* Each result has a short-lived URL from the authenticated task API. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={item.src} alt="" draggable={false} loading="lazy" decoding="async"
        className="pointer-events-none h-full w-full object-contain" />
    </button>
  );
});

export default function InfiniteCanvas({ items, layout, onChange, onOpen, onPreview, onReference, emptyContent, disabled = false, openDisabled = false }: CanvasProps) {
  const board = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 460 });
  const [hand, setHand] = useState(false);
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
    const key = hand ? undefined : target.closest<HTMLElement>('[data-artwork]')?.dataset.artwork;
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
      case '1': apply({ nodes: current.nodes, viewport: { ...view, zoom: 1 } }); break;
      case 'h': setHand(true); setSelection(''); break;
      case 'v': setHand(false); break;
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
    <section data-canvas="true" aria-label="作品画布" onKeyDown={(event) => {
      if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]')) {
        setHand(false);
        setSelection('');
      }
    }} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative z-10 mx-auto my-2 flex max-w-[calc(100%-16px)] shrink-0 items-center gap-1 overflow-x-auto rounded-2xl border border-white bg-white/95 px-1.5 py-1 shadow-[0_2px_12px_#1e293b12]">
        <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="画布工具">
          <button type="button" className={`${tool} aria-pressed:bg-blue-50 aria-pressed:text-blue-700`} aria-pressed={!hand} title="选择和移动图片 (V)" aria-label="选择工具" onClick={() => setHand(false)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M4 3l16 10-7 1-3 7z"/></svg>
          </button>
          <button type="button" className={`${tool} aria-pressed:bg-blue-50 aria-pressed:text-blue-700`} aria-pressed={hand} title="拖动整个画布 (H)" aria-label="抓手工具" onClick={() => { setHand(true); setSelection(''); }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M7 12V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7c0 5-2 8-7 8-3 0-5-2-7-5l-3-5c-1-2 1-3 2-2l3 3"/></svg>
          </button>
        </div>
        <span className="h-5 w-px shrink-0 bg-slate-200" />
        <div className="flex shrink-0 items-center" role="group" aria-label="视图控制">
          <button type="button" className={tool} aria-label="缩小画布" disabled={locked || view.zoom <= MIN_ZOOM} onClick={() => zoom(1 / 1.2)}>−</button>
          <button type="button" disabled={locked} className="h-10 w-12 text-center text-xs font-semibold tabular-nums text-slate-600 hover:text-blue-700" onClick={() => apply({ nodes: current.nodes, viewport: { ...view, zoom: 1 } })} title="原始比例 1:1 (1)" aria-label="恢复 100%">{Math.round(view.zoom * 100)}%</button>
          <button type="button" className={tool} aria-label="放大画布" disabled={locked || view.zoom >= MAX_ZOOM} onClick={() => zoom(1.2)}>＋</button>
          <button type="button" className={tool} disabled={locked} onClick={() => apply({ nodes: current.nodes, viewport: null })} title="适应全部作品 (0)">适应</button>
          <button type="button" className={tool} disabled={locked} onClick={() => {
            if (window.confirm('重新排列全部作品并重置图片尺寸？手动调整的位置和大小将被替换。')) apply(arrangeCanvas(items));
          }}>整理</button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {newKeys.length > 0 && <button type="button" disabled={locked} className="ui-badge min-h-9 cursor-pointer disabled:opacity-50" onClick={() => {
            locate(newKeys); setNewKeys([]);
          }}>定位新增 {newKeys.length} 张</button>}
        </div>
      </div>
      <div ref={board} tabIndex={0} role="region" aria-label="无限画布。方括号切换作品，方向键移动，空格预览，回车查看详情，加减号缩放，0 适应全部。"
        className={`relative isolate min-h-0 flex-1 select-none overflow-hidden focus-visible:outline-offset-[-3px] ${locked ? '' : dragging ? 'touch-none cursor-grabbing' : hand ? 'touch-none cursor-grab' : 'touch-none cursor-default [&_button]:cursor-move'}`}
        style={{
          backgroundImage: 'radial-gradient(circle, #cbd5e1 1px, transparent 1.25px)',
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
          <div className="absolute inset-0 grid place-items-center overflow-auto p-4 text-center">
            {emptyContent}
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
      {!empty && <div className="mx-auto flex max-w-full shrink-0 items-center gap-1 overflow-x-auto rounded-xl bg-white/90 px-2 text-xs shadow-sm">
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className={tool} disabled={empty} aria-label="上一张作品" onClick={() => cycle(-1)}>‹</button>
          <span className="text-xs tabular-nums text-slate-600" aria-live="polite">{selectedNode ? `${current.nodes.indexOf(selectedNode) + 1} / ${current.nodes.length}` : `${current.nodes.length} 张`}</span>
          <button type="button" className={tool} disabled={empty} aria-label="下一张作品" onClick={() => cycle(1)}>›</button>
        </div>
        {selected && selectedNode ? (
          <>
            <div className="hidden shrink-0 items-center gap-1 sm:flex">
              <button type="button" className={tool} aria-label="缩小选中作品" disabled={locked || selectedNode.width <= MIN_WIDTH} onClick={() => editSelection({ width: selectedNode.width / 1.15 })}>−</button>
              <span className="text-xs tabular-nums text-slate-500">宽 {Math.round(selectedNode.width)}</span>
              <button type="button" className={tool} aria-label="放大选中作品" disabled={locked || selectedNode.width >= MAX_WIDTH} onClick={() => editSelection({ width: selectedNode.width * 1.15 })}>＋</button>
            </div>
            <p className="hidden min-w-0 max-w-xs flex-1 truncate px-2 text-xs text-slate-500 md:block">{selected.prompt}</p>
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className={tool} onClick={() => onPreview(selected)}>预览</button>
              <button type="button" className={tool} disabled={openDisabled} onClick={openSelection}>详情</button>
              <button type="button" className={`${tool} bg-blue-50 text-blue-700`} disabled={openDisabled || !onReference} title={onReference ? '用作参考图' : '请选择支持参考图的模型'} onClick={() => onReference?.(selected)}>用作参考</button>
            </div>
          </>
        ) : <p className="ui-caption truncate px-2">{disabled ? '当前只读' : hand ? '抓手模式 · 拖动画布' : '拖动空白处平移 · 滚轮或双指缩放 · 点选图片编辑'}</p>}
      </div>}
    </section>
  );
}
