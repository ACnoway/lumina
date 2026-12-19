'use client';

import { useEffect, useRef, useState } from 'react';
import type { ImageProjectDto } from '@lumina/shared';
import UiIcon from '@/components/UiIcon';
import { imageApi } from '@/lib/image-api';

type Action = 'create' | 'rename' | 'delete';
const titles = { create: '新建项目', rename: '重命名项目', delete: '删除项目' };

export default function ProjectBar({ projects, current, disabled, onSelect, onUpdate, onMutating, onCompose }: {
  projects: ImageProjectDto[];
  current?: ImageProjectDto;
  disabled: boolean;
  onSelect: (id: string, deleted?: boolean) => void;
  onUpdate: (projects: ImageProjectDto[]) => void;
  onMutating: (active: boolean) => void;
  onCompose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<Action>('create');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  function start(next: Action) {
    setError('');
    setAction(next);
    setName(next === 'rename' ? current?.name ?? '' : '');
    setOpen(true);
  }

  async function submit() {
    if (saving || disabled || (action !== 'delete' && !name.trim())) return;
    setSaving(true);
    onMutating(true);
    setError('');
    try {
      if (action === 'create') {
        const created = await imageApi.createProject(name.trim());
        onUpdate([created, ...projects]);
        onSelect(created.id);
      } else if (action === 'rename' && current) {
        const renamed = await imageApi.renameProject(current.id, name.trim());
        onUpdate(projects.map((item) => item.id === current.id ? renamed : item));
      } else if (action === 'delete' && current) {
        await imageApi.deleteProject(current.id);
        onUpdate(projects.filter((item) => item.id !== current.id));
        onSelect('', true);
      }
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '项目操作失败，请稍后重试');
    } finally {
      setSaving(false);
      onMutating(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 p-3 sm:p-4">
      <label className="flex min-w-0 flex-1 basis-56 items-center gap-3">
        <span className="shrink-0 text-sm font-semibold text-gray-800">工作区</span>
        <select value={current?.id ?? ''} disabled={disabled} onChange={(event) => onSelect(event.target.value)}
          className="h-11 min-w-0 flex-1 truncate rounded-xl border border-gray-200 bg-gray-50 px-3 text-sm font-medium sm:max-w-xs">
          <option value="">未分组</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name} · {project.taskCount} 次生成</option>)}
        </select>
      </label>
      <button type="button" disabled={disabled} className="ui-button-secondary" onClick={() => start('create')}>
        <UiIcon name="plus" className="h-4 w-4" />新建项目
      </button>
      {current && <>
        <button type="button" disabled={disabled} className="ui-button px-2 text-gray-600 hover:bg-gray-100" onClick={() => start('rename')}>重命名</button>
        <button type="button" disabled={disabled} className="ui-button px-2 text-gray-500 hover:bg-red-50 hover:text-red-700" onClick={() => start('delete')}>删除</button>
        <button type="button" className="ui-button-primary ml-auto" onClick={onCompose}>去创作 ↓</button>
      </>}
      {!current && <p className="ui-caption w-full">新建项目即可使用无限画布。已有作品可从下方生成结果加入项目。</p>}
      <dialog ref={dialog} aria-labelledby="project-dialog-title" onCancel={(event) => {
        if (saving) event.preventDefault(); else setOpen(false);
      }} className="w-[min(26rem,92vw)] rounded-2xl bg-white p-6 text-gray-900 shadow-xl backdrop:bg-slate-950/40">
        <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-4">
          <h2 id="project-dialog-title" className="text-lg font-semibold">{titles[action]}</h2>
          {action === 'delete' ? (
            <p className="break-words text-sm leading-6 text-gray-600">删除「{current?.name}」后，画布布局将被移除。生成记录和图片会保留在「未分组」中。</p>
          ) : (
            <label className="block text-sm font-medium">项目名称
              <input autoFocus required maxLength={60} disabled={saving} value={name} placeholder="例如：海岸旅行海报"
                onChange={(event) => setName(event.target.value)} className="mt-2 block w-full rounded-xl border border-gray-300 px-3 py-3" />
            </label>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="ui-button-secondary" disabled={saving} onClick={() => setOpen(false)}>取消</button>
            <button type="submit" className={action === 'delete' ? 'ui-button bg-red-600 text-white' : 'ui-button-primary'}
              disabled={saving || disabled || (action !== 'delete' && !name.trim())}>
              {saving ? '处理中…' : action === 'delete' ? '确认删除' : '保存'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
