'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import UiIcon from '@/components/UiIcon';
import { formatPhoton } from '@/lib/model-pricing';
import { ASPECT_RATIOS, type ImageStudioState } from '../image/ImageStudio';

const chip = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50';

export default function CanvasComposer({ studio: s }: { studio: ImageStudioState }) {
  const [params, setParams] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const canReference = !!s.selectedModelInfo?.supportsReferenceImage;
  const canSubmit = !!s.prompt.trim() && !!s.selectedModelInfo && !s.busy && !s.projectsError;
  const message = s.projectsError || s.referenceError || s.error || s.notice;
  const problem = s.projectsError || s.referenceError || s.error;

  useEffect(() => {
    if (!params) return;
    const outside = (event: PointerEvent) => {
      if (!options.current?.contains(event.target as Node) && !toggle.current?.contains(event.target as Node)) setParams(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setParams(false); toggle.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [params]);

  useEffect(() => { setParams(false); }, [s.projectId]);

  return (
    <div className="relative z-20 mx-auto w-full max-w-[780px] shrink-0 px-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2 sm:px-5 sm:pb-5 sm:pt-3">
      {message && <div className={`mb-2 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs ${problem ? 'border-red-100 bg-red-50 text-red-800' : 'border-blue-100 bg-blue-50 text-blue-800'}`} role={problem ? 'alert' : 'status'}>
        <span className="max-h-14 min-w-0 flex-1 overflow-auto break-words leading-5">{message}</span>
        {s.projectsError ? <button type="button" onClick={() => window.location.reload()} className="underline">刷新</button> :
          <button type="button" aria-label="关闭提示" onClick={() => { s.setReferenceError(''); s.setError(''); s.setNotice(''); }}><UiIcon name="close" className="h-4 w-4" /></button>}
      </div>}
      <div className="relative rounded-[22px] border border-slate-200 bg-white p-2.5 shadow-[0_8px_30px_-8px_rgba(15,23,42,0.18)] focus-within:border-blue-300 sm:p-3">
        {params && <div ref={options} id="canvas-parameters" role="group" aria-label="生成参数"
          className="absolute inset-x-0 bottom-[calc(100%+8px)] max-h-[min(49dvh,25rem)] space-y-4 overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-xl">
          <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">生成参数</h2><button type="button" className="text-xs text-blue-700" onClick={() => setParams(false)}>完成</button></div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="画面比例">
            <span className="mr-1 text-xs text-slate-500">比例</span>
            {ASPECT_RATIOS.map(({ value, label }) => <button type="button" key={value} disabled={s.busy} aria-pressed={s.aspectRatio === value} title={label}
              className={`${chip} aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-700`} onClick={() => s.setAspectRatio(value)}>
              <span className="block max-h-4 max-w-4 rounded-[2px] border border-current" style={{ aspectRatio: value.replace(':', '/'), width: value === '9:16' ? 9 : value === '3:4' ? 12 : 16 }} />{value}
            </button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="图片数量">
            <span className="mr-1 text-xs text-slate-500">张数</span>
            {[1, 2, 3, 4].map((n) => <button key={n} type="button" disabled={s.busy} aria-pressed={s.imageCount === n}
              className={`${chip} aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-700`} onClick={() => s.setImageCount(n)}>{n} 张</button>)}
            {s.estimate && <span className="ui-caption ml-auto">每张 {formatPhoton(s.estimate.unit, 6)}</span>}
          </div>
          <label className="block text-xs text-slate-600">反向提示词
            <input value={s.negativePrompt} onChange={(event) => s.setNegativePrompt(event.target.value)} maxLength={2000} disabled={s.busy}
              placeholder="例如：模糊、文字、水印" className="mt-1.5 h-10 w-full rounded-xl border px-3 text-base text-slate-900 sm:text-sm" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="ui-caption">优化为英文提示词，按 token 另计费。</span>
            <button type="button" disabled={s.busy || !s.prompt.trim()} className={chip} onClick={() => { setParams(false); void s.handleOptimize(); }}>优化提示词</button>
          </div>
        </div>}
        <div className="flex items-start gap-2">
          {s.referenceImage && s.referencePreviewUrl && <div className="relative shrink-0">
            <button type="button" aria-label="预览参考图" onClick={() => s.setLightboxImage({ src: s.referencePreviewUrl, alt: '参考图', filename: s.referenceImage!.name })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.referencePreviewUrl} alt="参考图" className="h-14 w-14 rounded-xl object-cover" />
            </button>
            <button type="button" disabled={s.busy} aria-label="移除参考图" className="absolute -right-1 -top-1 rounded-full bg-slate-800 p-1 text-white" onClick={() => { s.setReferenceImage(null); s.setReferenceError(''); }}><UiIcon name="close" className="h-3 w-3" /></button>
          </div>}
          <textarea id="canvas-prompt" aria-label="画布提示词" aria-keyshortcuts="Control+Enter Meta+Enter" ref={s.promptRef} rows={2} maxLength={4000} value={s.prompt}
            disabled={s.busy} onChange={(event) => s.setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.repeat) return;
              event.preventDefault();
              if (canSubmit) void s.handleGenerate();
            }}
            placeholder={s.referenceImage ? '描述想要修改的部分…' : '描述你想画的场景，或粘贴一张参考图…'}
            className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-base leading-6 text-slate-900 placeholder:text-slate-400 focus-visible:outline-none sm:text-sm sm:leading-6" />
          <button type="button" aria-label="生成图片" title="生成图片（Ctrl / ⌘ + Enter）" disabled={!canSubmit} onClick={() => void s.handleGenerate()}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
            {s.submitting || s.polling ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>}
          </button>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <select id="canvas-model" aria-label="生成模型" className="h-9 min-w-0 max-w-[13rem] flex-1 basis-28 truncate rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-medium"
            value={s.selectedModel} onChange={(event) => s.handleModelChange(event.target.value)} disabled={s.busy || s.loadingModels || !s.hasModels}>
            {!s.hasModels && <option value="">{s.loadingModels ? '加载中…' : '暂无模型'}</option>}
            {s.models.map((model) => <option key={model.id} value={model.name}>{model.displayName}{model.supportsReferenceImage ? ' · 支持参考图' : ''}</option>)}
          </select>
          <button ref={toggle} type="button" className={`${chip} aria-expanded:bg-blue-50 aria-expanded:text-blue-700`} aria-expanded={params} aria-controls="canvas-parameters" onClick={() => setParams(!params)}>
            参数 <span className="text-slate-500">{s.aspectRatio} · {s.imageCount} 张</span>
          </button>
          <input ref={s.referenceInputRef} type="file" aria-label="上传参考图" className="hidden" accept="image/jpeg,image/png,image/webp" disabled={!canReference || s.busy}
            onChange={(event) => { s.handleReferenceImage(event.target.files?.[0]); event.target.value = ''; }} />
          <button type="button" className={chip} disabled={s.busy} title={canReference ? '上传或拖入 JPEG、PNG、WebP，最大 5 MiB' : '请选择支持参考图的模型'}
            onClick={() => canReference ? s.referenceInputRef.current?.click() : s.setReferenceError('请先选择支持参考图的模型')}>
            <UiIcon name="image" className="h-4 w-4" />{s.referenceImage ? '更换' : '参考图'}
          </button>
          <span className="ml-auto text-xs text-slate-600" aria-live="polite">
            {s.polling ? '生成中…' : s.submitting ? '提交中…' : s.optimizing ? '优化中…' : s.importing !== null ? '读取中…' : s.estimate && <>预计 <strong className="text-slate-900">{formatPhoton(s.estimate.total, 6)}</strong></>}
          </span>
          {s.lowBalance && <Link className="text-xs text-amber-700 underline" target="_blank" href="/profile?tab=wallet">余额不足，去充值</Link>}
        </div>
      </div>
    </div>
  );
}
