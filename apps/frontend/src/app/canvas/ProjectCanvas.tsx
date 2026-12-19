'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ImageProjectArtworksDto } from '@lumina/shared';
import { imageApi } from '@/lib/image-api';
import type { CanvasItem, CanvasLayout } from '@/lib/canvas-geometry';
import { layoutQueue, type LayoutSaveState } from '@/lib/layout-queue';
import InfiniteCanvas from './InfiniteCanvas';

export default function ProjectCanvas({ id, refresh, busy, mutating, onDirty, onOpen, onPreview, onReference, emptyContent }: {
  id: string;
  refresh: number;
  busy: boolean;
  mutating: boolean;
  onDirty: (dirty: boolean) => void;
  onOpen: (item: CanvasItem) => void;
  onPreview: (item: CanvasItem) => void;
  onReference?: (item: CanvasItem) => void;
  emptyContent: ReactNode;
}) {
  const [layout, setLayout] = useState<CanvasLayout | null>(null);
  const [gallery, setGallery] = useState<ImageProjectArtworksDto | null>(null);
  const [loadError, setLoadError] = useState('');
  const [galleryError, setGalleryError] = useState('');
  const [saveState, setSaveState] = useState<LayoutSaveState>('saved');
  const [reload, setReload] = useState(0);
  const [retryImages, setRetryImages] = useState(0);
  const writer = useRef<ReturnType<typeof layoutQueue> | null>(null);

  useEffect(() => {
    let active = true;
    setLayout(null);
    setLoadError('');
    setSaveState('saved');
    onDirty(false);
    imageApi.layout(id).then(({ nodes, viewport, revision }) => {
      if (!active) return;
      writer.current = layoutQueue(revision, (snapshot, version) =>
        imageApi.saveLayout(id, { ...snapshot, revision: version }), (state) => {
        setSaveState(state);
        onDirty(state !== 'saved');
      });
      setLayout({ nodes, viewport });
    }).catch((error) => {
      if (active) setLoadError(error instanceof Error ? error.message : '画布布局加载失败');
    });
    return () => {
      active = false;
      writer.current?.stop();
      writer.current = null;
    };
  }, [id, reload, onDirty]);

  useEffect(() => {
    let active = true;
    setGalleryError('');
    imageApi.artworks(id).then((data) => {
      if (active) setGallery(data);
    }).catch((error) => {
      if (active) setGalleryError(error instanceof Error ? error.message : '项目作品加载失败');
    });
    return () => { active = false; };
  }, [id, refresh, retryImages, reload]);

  useEffect(() => {
    if (saveState === 'saved') return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const guardLink = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const link = event.target.closest('a');
      if (!link || link.target === '_blank' || link.download) return;
      if (!window.confirm('画布还有未保存的调整，确定离开吗？')) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', guardLink, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', guardLink, true);
    };
  }, [saveState]);

  const failed = saveState === 'conflict' || saveState === 'error';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-1 text-xs text-slate-500 sm:px-5">
        {gallery && <span>{gallery.truncated ? '最近 ' : ''}{gallery.items.length} 张作品</span>}
        <span className="ml-auto" role="status">{!failed && layout && (saveState === 'saving' ? '保存中…' : '布局已同步')}</span>
        <button type="button" className="py-2 font-medium text-blue-700" onClick={() => setRetryImages((n) => n + 1)}>刷新作品</button>
      </div>
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {saveState === 'conflict' ? '其他窗口已更新布局。本次调整尚未保存。' : '布局保存失败，当前调整仍在本页。'}
          {saveState === 'error' && <button type="button" className="font-semibold underline" onClick={() => void writer.current?.retry()}>重试保存</button>}
          <button type="button" className="font-semibold underline" onClick={() => {
            if (window.confirm('放弃本页未保存的调整，重新载入云端布局？')) setReload((n) => n + 1);
          }}>放弃调整并重新载入</button>
        </div>
      )}
      {loadError || galleryError ? (
        <div role="alert" className="bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {loadError || galleryError} <button type="button" className="underline" onClick={() => {
            if (loadError) setReload((n) => n + 1); else setRetryImages((n) => n + 1);
          }}>重试</button>
        </div>
      ) : !layout || !gallery ? (
        <div className="grid flex-1 place-items-center text-sm text-gray-500">正在载入画布…</div>
      ) : (
        <InfiniteCanvas items={gallery.items} layout={layout} disabled={mutating || failed} openDisabled={busy} onReference={onReference} emptyContent={emptyContent}
          onChange={(next) => {
            setLayout(next);
            void writer.current?.change(next);
          }}
          onOpen={(item) => { if (!busy) onOpen(item); }} onPreview={onPreview} />
      )}
    </div>
  );
}
