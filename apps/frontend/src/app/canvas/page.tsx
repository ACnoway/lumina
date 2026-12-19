'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import ImageLightbox from '@/components/ImageLightbox';
import UiIcon from '@/components/UiIcon';
import { imageExamples } from '@/lib/image-examples';
import { formatPhoton } from '@/lib/model-pricing';
import { useImageStudio } from '../image/ImageStudio';
import ProjectBar from '../image/ProjectBar';
import ProjectCanvas from './ProjectCanvas';
import CanvasComposer from './CanvasComposer';
import CanvasResults from './CanvasResults';

type Pane = 'projects' | 'results';
const toggle = 'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2 text-xs font-medium text-slate-600 hover:bg-slate-100 aria-expanded:bg-blue-50 aria-expanded:text-blue-700 sm:px-3 sm:text-sm';

function PanelIcon({ right = false }: { right?: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="1.75" y="3" width="16.5" height="14" rx="3" /><path d={right ? 'M12 3v14' : 'M8 3v14'} />
  </svg>;
}

export default function CanvasPage() {
  const s = useImageStudio(true);
  const [compact, setCompact] = useState(false);
  const [panels, setPanels] = useState({ projects: true, results: true });
  const [drawer, setDrawer] = useState<Pane | null>(null);
  const [library, setLibrary] = useState(false);
  const left = useRef<HTMLElement>(null);
  const right = useRef<HTMLElement>(null);
  const showProjects = compact ? drawer === 'projects' : panels.projects;
  const showResults = compact ? drawer === 'results' : panels.results;

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)');
    const sync = () => { setCompact(media.matches); setDrawer(null); };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!drawer) return;
    const panel = drawer === 'projects' ? left.current : right.current;
    const before = document.activeElement;
    panel?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [aria-label="图片大图预览"]')) return;
      if (event.key === 'Escape') setDrawer(null);
      if (!panel || event.key !== 'Tab') return;
      const list = panel.querySelectorAll<HTMLElement>('a[href], button:not(:disabled):not(dialog *)');
      const first = list[0], last = list[list.length - 1];
      if ((event.shiftKey && (event.target === panel || event.target === first)) || (!event.shiftKey && event.target === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [drawer]);

  function togglePanel(pane: Pane) {
    if (compact) setDrawer(drawer === pane ? null : pane);
    else setPanels((previous) => ({ ...previous, [pane]: !previous[pane] }));
  }

  const welcome = (
    <div className="max-w-md rounded-3xl bg-slate-50/80 px-3 py-4 backdrop-blur-[2px]">
      <div aria-hidden="true" className="mx-auto mb-4 flex h-20 w-40 items-center justify-center [@media(max-height:540px)]:hidden">
        {imageExamples.map((item, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={item.id} src={`/examples/${item.id}.svg`} alt="" draggable={false}
            className={`h-16 w-20 shrink-0 rounded-xl border-[3px] border-white object-cover shadow-md ${i === 1 ? 'z-10 -mx-8 -translate-y-2' : i ? 'rotate-12' : '-rotate-12'}`} />
        ))}
      </div>
      <h2 className="text-lg font-semibold tracking-tight text-slate-800 sm:text-xl">{s.selectedProject ? '在这张画布上开始创作' : '从第一张图片开始'}</h2>
      <p className="ui-caption mt-2">{s.selectedProject ? '在下方输入提示词，结果会自动排在画布上。' : '首次生成会自动新建画布，也可点击「画布」先命名。'}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {imageExamples.map((example) => <button key={example.id} type="button" disabled={s.busy} onClick={() => {
          s.setPrompt(example.prompt); s.setOriginalPrompt(''); s.setAspectRatio(example.ratio); s.focusPrompt();
        }} className="rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700">{example.title} ↗</button>)}
      </div>
    </div>
  );

  function closeButton(title: string) {
    return <div className="flex shrink-0 items-center justify-between border-b px-3 py-1 lg:hidden">
      <span className="text-sm font-medium">{title}</span>
      <button type="button" className="ui-icon-button" aria-label={`关闭${title}`} onClick={() => setDrawer(null)}><UiIcon name="close" /></button>
    </div>;
  }

  return (
    <main className="fixed inset-0 flex h-[100dvh] min-w-0 flex-col overflow-hidden bg-[#f5f7fb] text-slate-900"
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (!drawer) s.addTransferredImage(event.dataTransfer.files);
      }}
      onPaste={(event) => {
        if (!event.clipboardData.files.length || drawer) return;
        event.preventDefault(); s.addTransferredImage(event.clipboardData.files);
      }}>
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-1 border-b border-slate-200 bg-white px-2 sm:gap-3 sm:px-4">
        <Link href={s.projectId ? `/image?project=${encodeURIComponent(s.projectId)}` : '/image'} aria-label="返回普通生图" className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-1 text-sm text-slate-600 hover:bg-slate-50 sm:px-2">
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M17 10H3m6-6-6 6 6 6" /></svg>
          <span className="hidden sm:inline">普通生图</span>
        </Link>
        <button className={toggle} type="button" onClick={() => togglePanel('projects')} aria-expanded={showProjects} aria-controls="canvas-projects"><PanelIcon />画布</button>
        <h1 className="min-w-0 flex-1 truncate text-center text-sm font-semibold sm:text-base">{s.selectedProject?.name || '无限画布'}</h1>
        <Link className="hidden shrink-0 text-xs font-medium text-slate-500 sm:block" target="_blank" href="/profile?tab=wallet">余额 {s.balance === null ? '—' : formatPhoton(s.balance, 6)}</Link>
        <button className={toggle} type="button" onClick={() => togglePanel('results')} aria-expanded={showResults} aria-controls="canvas-results"><PanelIcon right />结果<span className="hidden sm:inline">与作品库</span></button>
      </header>
      <div className="relative flex min-h-0 flex-1">
        {drawer && <button type="button" aria-label="收起侧栏" tabIndex={-1} className="absolute inset-0 z-30 bg-slate-950/30 lg:hidden" onClick={() => setDrawer(null)} />}
        <aside ref={left} id="canvas-projects" tabIndex={-1} role={compact ? 'dialog' : undefined} aria-modal={compact || undefined} aria-label="画布列表"
          className={`${showProjects ? 'flex' : 'hidden'} absolute inset-y-0 left-0 z-40 w-[min(86vw,296px)] shrink-0 flex-col border-r border-slate-200 bg-white outline-none lg:static lg:z-auto lg:w-[206px] xl:w-[232px]`}>
          {closeButton('画布列表')}
          <ProjectBar sidebar projects={s.projects} current={s.selectedProject} disabled={s.busy || s.layoutDirty || !!s.projectsError}
            onSelect={(id, deleted) => {
              if (s.projectId !== id) s.switchProject(id, deleted);
              setLibrary(false); setDrawer(null);
            }} onUpdate={s.setProjects} onMutating={s.setProjectBusy} />
          <Link href="/history?project=unfiled#images" className="shrink-0 border-t border-slate-100 p-4 text-center text-xs text-slate-600 hover:text-blue-700">管理未分组作品 →</Link>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {s.recoveringRequests ? <div className="grid flex-1 place-items-center text-sm text-slate-500">正在恢复工作区…</div> : s.selectedProject ? (
            <ProjectCanvas key={s.projectId} id={s.projectId} refresh={s.canvasRefresh} busy={s.busy} mutating={s.projectBusy} onDirty={s.setLayoutDirty}
              emptyContent={welcome} onOpen={async (item) => {
                const detail = await s.openArtwork(item);
                if (!detail) return;
                setLibrary(false);
                if (compact) setDrawer('results'); else setPanels((previous) => ({ ...previous, results: true }));
              }}
              onReference={s.selectedModelInfo?.supportsReferenceImage ? (item) => void s.handleResultReference({ id: item.taskId }, item) : undefined}
              onPreview={(item) => s.setLightboxImage({ src: item.src, alt: `${item.prompt} - 第 ${item.sequence + 1} 张`, filename: `lumina-${item.taskId}-${item.sequence + 1}.png` })} />
          ) : <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-2 text-center [background-image:radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:22px_22px]">{welcome}</div>}
          <CanvasComposer studio={s} />
        </div>
        <aside ref={right} id="canvas-results" tabIndex={-1} role={compact ? 'dialog' : undefined} aria-modal={compact || undefined} aria-label="结果与作品库"
          className={`${showResults ? 'flex' : 'hidden'} absolute inset-y-0 right-0 z-40 w-[min(92vw,340px)] shrink-0 flex-col border-l border-slate-200 bg-white outline-none lg:static lg:z-auto lg:w-[264px] xl:w-[296px]`}>
          {closeButton('结果与作品库')}
          <CanvasResults studio={s} showLibrary={library} setLibrary={setLibrary} closeMobile={() => setDrawer(null)} />
        </aside>
      </div>
      <ImageLightbox image={s.lightboxImage} onClose={() => s.setLightboxImage(null)} />
    </main>
  );
}
