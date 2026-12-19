'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ImageDownloadButton } from '@/components/ImageLightbox';
import { imageApi } from '@/lib/image-api';
import { formatPhoton } from '@/lib/model-pricing';
import { formatDate, getTaskImages, statusLabel, toPreviewImage, type ImageStudioState, type ImageTask } from '../image/ImageStudio';

type Props = {
  studio: ImageStudioState;
  showLibrary: boolean;
  setLibrary: (value: boolean) => void;
  closeMobile: () => void;
};

export default function CanvasResults({ studio: s, showLibrary, setLibrary, closeMobile }: Props) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: ImageTask[]; total: number } | null>(null);
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const current = !showLibrary && s.task;

  useEffect(() => {
    if (!showLibrary) return;
    let active = true;
    setData(null);
    setFailure(false);
    imageApi.getHistory(page, 12).then((response) => {
      if (active) setData(response);
    }).catch(() => { if (active) setFailure(true); });
    return () => { active = false; };
  }, [showLibrary, page, retry, s.canvasRefresh]);

  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [s.task?.id, showLibrary, page, s.projectId, s.opening]);

  const tasks = showLibrary ? data?.items ?? [] : s.history.filter((entry) => entry.id !== s.task?.id);
  function detail(entry: ImageTask) {
    const images = getTaskImages(entry);
    return (
      <article className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm" key={entry.id}>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-medium text-slate-700">{entry.modelDisplayName}</span>
          <span className={`shrink-0 ${entry.status === 'FAILED' ? 'text-red-700' : 'text-blue-700'}`}>{statusLabel(entry.status)}</span>
        </div>
        {!!images.length && <div className={`grid gap-1.5 ${images.length > 1 ? 'grid-cols-2' : ''}`}>
          {images.map((image) => {
            const preview = toPreviewImage(entry, image);
            return preview ? (
              <div key={image.id} className="relative overflow-hidden rounded-xl bg-slate-50">
                <button type="button" className="block w-full cursor-zoom-in" onClick={() => s.setLightboxImage(preview)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={preview.src} alt={preview.alt} loading="lazy" className="aspect-square w-full object-cover" />
                </button>
                <div className="absolute right-1 top-1"><ImageDownloadButton image={preview} className="px-2 py-1" /></div>
                <button type="button" disabled={s.busy || !s.selectedModelInfo?.supportsReferenceImage}
                  title={!s.selectedModelInfo?.supportsReferenceImage ? '请选择支持参考图的模型' : '用作参考图'}
                  onClick={() => { closeMobile(); void s.handleResultReference(entry, image); }}
                  className="min-h-9 w-full bg-blue-50 text-xs font-medium text-blue-700 disabled:text-slate-400">用作参考</button>
              </div>
            ) : <span key={image.id} className="grid aspect-square place-items-center rounded-lg bg-slate-50 text-xs text-slate-500">{statusLabel(image.status)}</span>;
          })}
        </div>}
        <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-slate-700">{entry.prompt}</p>
        {entry.negativePrompt && <p className="line-clamp-2 break-words text-xs text-slate-500">反向：{entry.negativePrompt}</p>}
        {entry.errorMessage && <p className="break-words text-xs text-red-700">{entry.errorMessage}</p>}
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500">
          <span>{formatDate(entry.createdAt)} {entry.cost != null && `· ${formatPhoton(Number(entry.cost))}`}</span>
          <button type="button" disabled={s.busy} className="min-h-8 font-medium text-blue-700 disabled:opacity-50" onClick={() => { s.reusePrompt(entry); closeMobile(); }}>复用提示词</button>
        </div>
      </article>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-slate-100 px-3 py-2 text-sm font-medium">
        <button type="button" aria-pressed={!showLibrary} className="min-h-10 rounded-xl px-3 text-slate-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700" onClick={() => setLibrary(false)}>结果 {s.historyTotal || ''}</button>
        <button type="button" aria-pressed={showLibrary} className="min-h-10 rounded-xl px-3 text-slate-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700" onClick={() => setLibrary(true)}>作品库</button>
        <button type="button" className="ml-auto h-9 w-9 rounded-lg text-lg text-slate-600 hover:bg-slate-100" aria-label="刷新结果" title="刷新结果" onClick={() => {
          if (showLibrary) setRetry((n) => n + 1);
          else { void s.loadHistory(); s.setCanvasRefresh((n) => n + 1); }
        }}>
          <svg aria-hidden="true" className="mx-auto h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17 8a7 7 0 1 0-.7 5M17 3v5h-5" />
          </svg>
        </button>
      </div>
      <div ref={scroll} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3">
        {showLibrary && <p className="ui-caption">全部项目与未分组记录 · 仅自己可见</p>}
        {current && detail(current)}
        {showLibrary && failure ? <p role="alert" className="ui-caption">读取失败，点击右上角刷新重试。</p> :
          (showLibrary ? !data : s.loadingHistory) ? <p className="ui-caption text-center">正在加载…</p> : !tasks.length && !current ? (
            <div className="px-2 py-12 text-center"><p className="text-sm font-medium text-slate-600">还没有生成记录</p><p className="ui-caption mt-2">新图片会显示在这里。</p></div>
          ) : tasks.map((entry) => showLibrary ? detail(entry) : (
            <button key={entry.id} type="button" disabled={s.busy} onClick={() => s.handleHistorySelect(entry)}
              className="flex w-full items-center gap-3 rounded-xl border border-slate-100 bg-white p-2 text-left hover:border-blue-300 disabled:opacity-60">
              {entry.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={entry.imageUrl} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" loading="lazy" />
              ) : <span className="ui-caption grid h-16 w-16 shrink-0 place-items-center rounded-lg bg-slate-50">{statusLabel(entry.status)}</span>}
              <span className="min-w-0"><span className="line-clamp-2 break-words text-xs leading-5 text-slate-700">{entry.prompt}</span><span className="ui-caption">{formatDate(entry.createdAt)}</span></span>
            </button>
          ))}
      </div>
      {showLibrary && data && data.total > 12 && <div className="flex shrink-0 items-center justify-between border-t p-3 text-xs">
        <button type="button" className="p-2 text-blue-700 disabled:text-slate-400" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
        {page} / {Math.ceil(data.total / 12)}
        <button type="button" className="p-2 text-blue-700 disabled:text-slate-400" disabled={page * 12 >= data.total} onClick={() => setPage(page + 1)}>下一页</button>
      </div>}
      <Link href={showLibrary ? '/history#images' : `/history?project=${encodeURIComponent(s.projectId || 'unfiled')}#images`} className="shrink-0 border-t border-slate-100 p-4 text-center text-xs font-medium text-slate-600 hover:text-blue-700">查看完整历史 →</Link>
    </div>
  );
}
