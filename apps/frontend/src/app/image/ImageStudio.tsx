'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ImageProjectDto, ImageStatus, ImageTaskDto, PlatformModelDto } from '@lumina/shared';
import { ApiError } from '@/lib/api-client';
import { readBrowserStorage, removeBrowserStorage, writeBrowserStorage } from '@/lib/browser-storage';
import { imageApi, type ImageTaskResponse } from '@/lib/image-api';
import { forgetImageRequestKey, imageRequestKey, imageRequestPersistenceAvailable, pendingImageRequestKeys } from '@/lib/image-request-key';
import { estimateImageCost, formatPhoton } from '@/lib/model-pricing';
import { findImageExample, imageExamples } from '@/lib/image-examples';
import { walletApi } from '@/lib/wallet-api';
import { getStoredUser } from '@/lib/auth';
import type { CanvasItem } from '@/lib/canvas-geometry';
import ProjectBar from './ProjectBar';
import AppHeader from '@/components/AppHeader';
import UiIcon from '@/components/UiIcon';
import ReferenceImagePreview from '@/components/ReferenceImagePreview';
import ImageLightbox, {
  ImageDownloadButton,
  type PreviewImage,
} from '@/components/ImageLightbox';

const MODEL_STORAGE_KEY = 'lumina_image_model';
const ACTIVE_TASK_STORAGE_KEY = 'lumina_image_active_task';
const projectStorageKey = () => `lumina_image_project:${getStoredUser()?.id || 'session'}`;
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_ATTEMPTS = 120;
export const ASPECT_RATIOS = [
  { value: '1:1', label: '1:1 正方形' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '16:9', label: '16:9 横屏' },
  { value: '4:3', label: '4:3 横向' },
  { value: '3:4', label: '3:4 竖向' },
] as const;

type AspectRatio = (typeof ASPECT_RATIOS)[number]['value'];
type Draft = {
  prompt: string;
  originalPrompt: string;
  negativePrompt: string;
  referenceImage: File | null;
  aspectRatio: AspectRatio;
  imageCount: number;
  model: string;
};
export type ImageTask = Omit<ImageTaskDto, 'cost'> & { cost: number | null };
type TaskImage = ImageTask['images'][number];

export function toPreviewImage(task: ImageTask, image: TaskImage): PreviewImage | null {
  if (!image.imageUrl) return null;

  return {
    src: image.imageUrl,
    alt: `${task.prompt} - 第 ${image.sequence + 1} 张`,
    filename: `lumina-${task.id}-${image.sequence + 1}.png`,
  };
}

function normalizeTask(task: ImageTaskResponse | ImageTaskDto): ImageTask {
  return {
    ...task,
    cost: task.cost === null ? null : Number(task.cost),
    images: (task.images || []).map((image) => ({
      ...image,
      cost: image.cost === null ? null : Number(image.cost),
    })),
  };
}

export function getTaskImages(task: ImageTask): TaskImage[] {
  if (task.images.length > 0) return task.images;
  if (!task.imageUrl) return [];

  return [
    {
      id: `${task.id}:legacy:0`,
      sequence: 0,
      status: task.status,
      width: null,
      height: null,
      imageUrl: task.imageUrl,
      cost: task.cost,
      errorMessage: task.errorMessage,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    },
  ];
}

async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('clipboard copy failed');
}

function PromptField({
  label,
  value,
  copyKey,
  copiedPrompt,
  onCopy,
}: {
  label: string;
  value: string;
  copyKey: string;
  copiedPrompt: string;
  onCopy: (copyKey: string, value: string) => void;
}) {
  const hasValue = Boolean(value);

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-xs font-semibold text-gray-600">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(copyKey, value)}
          disabled={!hasValue}
          className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-600 transition hover:border-blue-300 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {copiedPrompt === copyKey ? '已复制' : '复制'}
        </button>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-gray-700">
        {hasValue ? value : '未填写'}
      </p>
    </div>
  );
}

export function statusLabel(status: ImageStatus): string {
  switch (status) {
    case 'PENDING':
      return '等待处理';
    case 'PROCESSING':
      return '生成中';
    case 'SUCCESS':
      return '已完成';
    case 'FAILED':
      return '生成失败';
  }
}

export function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录';
    if (error.message.includes('余额不足')) return '余额不足，请充值后重试';
    if (
      error.status === 502 ||
      error.status === 503 ||
      error.message.includes('上游') ||
      error.message.includes('供应商')
    ) {
      return '当前生图服务暂不可用，请稍后重试';
    }
    return error.message;
  }

  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function useImageStudio(canvas: boolean) {
  const [projects, setProjects] = useState<ImageProjectDto[]>([]);
  const [projectId, setProjectId] = useState('');
  const [projectsError, setProjectsError] = useState('');
  const [projectBusy, setProjectBusy] = useState(false);
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [canvasRefresh, setCanvasRefresh] = useState(0);
  const [fileTarget, setFileTarget] = useState('');
  const [opening, setOpening] = useState(false);
  const [historyTotal, setHistoryTotal] = useState(0);
  const historyRequest = useRef(0);
  const currentProject = useRef('');
  const drafts = useRef(new Map<string, Draft>());
  const selectedProject = projects.find((project) => project.id === projectId);
  const route = canvas ? '/canvas' : '/image';
  const projectUrl = (id: string) => id ? `${route}?project=${encodeURIComponent(id)}` : route;
  const [models, setModels] = useState<PlatformModelDto[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [originalPrompt, setOriginalPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [referenceImage, setReferenceImage] = useState<File | null>(null);
  const [referencePreviewUrl, setReferencePreviewUrl] = useState('');
  const [referenceError, setReferenceError] = useState('');
  const [importing, setImporting] = useState<number | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('1:1');
  const [imageCount, setImageCount] = useState(1);
  const [task, setTask] = useState<ImageTask | null>(null);
  const [history, setHistory] = useState<ImageTask[]>([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [balance, setBalance] = useState<number | null>(null);
  const [balanceLoaded, setBalanceLoaded] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [recoveringRequests, setRecoveringRequests] = useState(true);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState('');
  const [lightboxImage, setLightboxImage] = useState<PreviewImage | null>(null);
  const pollRunRef = useRef(0);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!referenceImage) {
      setReferencePreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(referenceImage);
    setReferencePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [referenceImage]);

  const loadBalance = useCallback(async () => {
    try {
      const response = await walletApi.getBalance();
      setBalance(response.balance);
    } catch {
      // 余额展示失败不阻塞生图流程；保留已有余额，首次加载时显示不可用状态。
    } finally {
      setBalanceLoaded(true);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    const scope = currentProject.current;
    const run = ++historyRequest.current;
    setLoadingHistory(true);
    try {
      const response = await imageApi.getHistory(1, 12, scope || 'unfiled');
      if (run !== historyRequest.current) return;
      setHistory(response.items.map(normalizeTask));
      setHistoryTotal(response.total);
      if (scope) setProjects((list) => list.map((project) => project.id === scope
        ? { ...project, taskCount: response.total } : project));
    } catch (loadError) {
      if (run === historyRequest.current) setError(getErrorMessage(loadError, '加载生图历史失败'));
    } finally {
      if (run === historyRequest.current) setLoadingHistory(false);
    }
  }, []);

  const activateProject = useCallback((id: string) => {
    currentProject.current = id;
    setProjectId(id);
    writeBrowserStorage(projectStorageKey(), id);
    setHistory([]);
    setHistoryTotal(0);
    setTask(null);
    setFileTarget('');
    setLightboxImage(null);
    setError('');
    setNotice('');
    void loadHistory();
  }, [loadHistory]);

  function switchProject(id: string, deleted = false) {
    // Drafts stay in memory, never in the layout or browser storage. Bound the
    // number of retained files and release them when their project is removed.
    const cache = drafts.current;
    const draft = cache.get(id);
    cache.delete(id);
    if (!deleted) {
      cache.set(projectId, { prompt, originalPrompt, negativePrompt, referenceImage, aspectRatio, imageCount, model: selectedModel });
      if (cache.size > 8) cache.delete(cache.keys().next().value!);
    }
    setPrompt(draft?.prompt ?? '');
    setOriginalPrompt(draft?.originalPrompt ?? '');
    setNegativePrompt(draft?.negativePrompt ?? '');
    setReferenceImage(draft?.referenceImage ?? null);
    setReferenceError('');
    setAspectRatio(draft?.aspectRatio ?? '1:1');
    setImageCount(draft?.imageCount ?? 1);
    if (draft?.model) setSelectedModel(draft.model);
    activateProject(id);
    window.history.replaceState(null, '', projectUrl(id));
  }

  const pollTask = useCallback(
    async (taskId: string): Promise<void> => {
      pollRunRef.current += 1;
      const runId = pollRunRef.current;
      setPolling(true);
      setError('');

      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
        if (runId !== pollRunRef.current) return;

        try {
          const currentTask = normalizeTask(await imageApi.getTask(taskId));
          if (runId !== pollRunRef.current) return;

          if ((currentTask.projectId ?? '') !== currentProject.current) {
            activateProject(currentTask.projectId ?? '');
          }
          setTask(currentTask);

          if (currentTask.status === 'SUCCESS') {
            removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
            setNotice('图片生成完成');
            setPolling(false);
            setCanvasRefresh((n) => n + 1);
            void loadBalance();
            void loadHistory();
            return;
          }

          if (currentTask.status === 'FAILED') {
            removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
            setError(currentTask.errorMessage || '图片生成失败，请稍后重试');
            setPolling(false);
            setCanvasRefresh((n) => n + 1);
            void loadBalance();
            void loadHistory();
            return;
          }
        } catch (pollError) {
          if (runId !== pollRunRef.current) return;
          removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
          setError(getErrorMessage(pollError, '查询生图任务失败'));
          setPolling(false);
          return;
        }

        await new Promise<void>((resolve) => {
          pollTimerRef.current = setTimeout(resolve, POLL_INTERVAL_MS);
        });
      }

      if (runId === pollRunRef.current) {
        setError('任务处理时间较长，请稍后在历史记录中查看结果');
        setPolling(false);
      }
    },
    [activateProject, loadBalance, loadHistory],
  );

  useEffect(() => {
    let cancelled = false;

    async function loadModels() {
      setLoadingModels(true);
      try {
        const availableModels = await imageApi.getModels();
        if (cancelled) return;

        setModels(availableModels);
        const savedModel = readBrowserStorage(MODEL_STORAGE_KEY);
        const nextModel =
          savedModel && availableModels.some((model) => model.name === savedModel)
            ? savedModel
            : availableModels[0]?.name || '';
        setSelectedModel(nextModel);
      } catch (loadError) {
        if (!cancelled) setError(getErrorMessage(loadError, '加载生图模型失败'));
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    }

    void loadModels();
    void loadBalance();

    const params = new URLSearchParams(window.location.search);
    const example = findImageExample(params.get('example'));
    if (example) {
      setPrompt(example.prompt);
      setAspectRatio(example.ratio);
    }

    const activeTaskId = readBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
    async function recoverRequests() {
      const list = await imageApi.projects().catch((reason) => {
        if (!cancelled) setProjectsError(getErrorMessage(reason, '加载项目失败'));
        return [] as ImageProjectDto[];
      });
      if (cancelled) return;
      setProjects(list);
      const saved = params.get('project') ?? readBrowserStorage(projectStorageKey());
      const selectedId = list.find((project) => project.id === saved)?.id ?? (canvas && !params.has('project') ? list[0]?.id ?? '' : '');
      const keys = pendingImageRequestKeys();
      let recovered: ImageTask | null = null;
      let unconfirmed = keys.length > 20;
      const recentKeys = keys.slice(-20);
      const lookups = await Promise.all(recentKeys.map(async (key) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const found = await Promise.race([
            imageApi.getRequest(key),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('timeout')), 5000);
            }),
          ]);
          return { key, found };
        } catch {
          return { key, found: null };
        } finally {
          if (timer) clearTimeout(timer);
        }
      }));
      for (const { key, found: result } of lookups) {
        if (result) {
          const found = normalizeTask(result);
          if (cancelled) return;
          forgetImageRequestKey(key);
          recovered = found;
        } else {
          // A 404 can race with an in-flight create; retain the key for retries.
          unconfirmed = true;
        }
      }
      if (cancelled) return;
      const requestedTask = params.get('task');
      const target = activeTaskId || (recovered ? null : requestedTask);
      let selected = recovered;
      let lookupError = '';
      if (target && /^[a-zA-Z0-9_-]{1,128}$/.test(target)) {
        try {
          selected = normalizeTask(await imageApi.getTask(target));
        } catch (reason) {
          if (cancelled) return;
          if (activeTaskId && reason instanceof ApiError && [400, 403, 404].includes(reason.status)) {
            removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
          }
          lookupError = getErrorMessage(reason, '无法打开这条生图记录');
        }
      }
      if (cancelled) return;
      activateProject(selected ? selected.projectId ?? '' : selectedId);
      if (selected) {
        setTask(selected);
        if (selected.status === 'PENDING' || selected.status === 'PROCESSING') {
          writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, selected.id);
          void pollTask(selected.id);
        } else if (activeTaskId === selected.id) {
          removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
        }
        if (activeTaskId || recovered) setNotice('已恢复此前提交的生图任务');
        if (requestedTask === selected.id) requestAnimationFrame(() => resultRef.current?.scrollIntoView());
      }
      if (lookupError) setError(lookupError);
      if (!selected && params.has('project') && saved !== 'unfiled' && !selectedId) {
        setError(canvas ? '画布不存在，请选择其他画布或新建。' : '项目已删除或不可访问，当前工作区为未分组');
      }
      if (unconfirmed) setError('此前的生图请求结果尚未确认，请先查看历史；相同参数重试会继续使用原请求标识');
      setRecoveringRequests(false);
    }
    void recoverRequests();

    return () => {
      cancelled = true;
      historyRequest.current += 1;
      pollRunRef.current += 1;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [activateProject, canvas, loadBalance, pollTask]);

  function handleModelChange(modelName: string) {
    setSelectedModel(modelName);
    setReferenceError('');
    if (!models.find((model) => model.name === modelName)?.supportsReferenceImage) {
      if (referenceImage) setNotice('已移除参考图：所选模型不支持参考图');
      setReferenceImage(null);
    }
    writeBrowserStorage(MODEL_STORAGE_KEY, modelName);
  }

  function handleReferenceImage(file?: File) {
    if (!file) return;
    if (!selectedModelInfo?.supportsReferenceImage) {
      setReferenceError('请先选择支持参考图的模型');
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setReferenceError('未添加此图片：仅支持 JPEG、PNG 和 WebP');
      return;
    }
    if (!file.size || file.size > 5 * 1024 * 1024) {
      setReferenceError('未添加此图片：图片不能为空，且每张不能超过 5 MiB');
      return;
    }
    setReferenceError('');
    setReferenceImage(file);
    return true;
  }

  function addTransferredImage(files: FileList) {
    if (busy) return;
    if (files.length !== 1) {
      setReferenceError('请每次只添加一张参考图');
      return;
    }
    handleReferenceImage(files[0]);
  }

  function focusPrompt() {
    requestAnimationFrame(() => {
      promptRef.current?.focus({ preventScroll: true });
      if (!canvas) promptRef.current?.scrollIntoView({ block: 'center' });
    });
  }

  function reusePrompt(source: ImageTask) {
    setPrompt(source.prompt);
    setOriginalPrompt(source.originalPrompt || '');
    setNegativePrompt(source.negativePrompt || '');
    setNotice('已填入正反提示词，模型、比例、张数和参考图保持不变。');
    focusPrompt();
  }

  async function handleResultReference(source: Pick<ImageTask, 'id'>, image: Pick<TaskImage, 'sequence'>) {
    if (busy || !selectedModelInfo?.supportsReferenceImage) return;
    setImporting(image.sequence);
    setNotice('');
    setReferenceError('');
    try {
      const file = await imageApi.getResultReference(source.id, image.sequence);
      if (handleReferenceImage(file)) {
        setNotice(`已将第 ${image.sequence + 1} 张作品设为参考图，请修改提示词后再生成。`);
        focusPrompt();
      }
    } catch (loadError) {
      setReferenceError(getErrorMessage(loadError, '读取作品失败，请稍后重试'));
      if (!canvas) referenceInputRef.current?.parentElement?.scrollIntoView({ block: 'center' });
    } finally {
      setImporting(null);
    }
  }

  async function handleOptimize() {
    const input = prompt.trim();
    if (!input || busy) return;

    setOptimizing(true);
    setError('');
    setNotice('');
    try {
      const response = await imageApi.optimizePrompt(input);
      setOriginalPrompt(input);
      setPrompt(response.optimizedPrompt);
      setNotice(`提示词已优化，本次费用 ${formatPhoton(response.cost)}`);
      void loadBalance();
    } catch (optimizeError) {
      setError(getErrorMessage(optimizeError, '提示词优化失败'));
    } finally {
      setOptimizing(false);
    }
  }

  async function handleGenerate() {
    const input = prompt.trim();
    if (!input || !selectedModelInfo || busy || (canvas && projectsError)) return;

    setSubmitting(true);
    setError('');
    setNotice('');
    let requestKey: string | undefined;
    try {
      // An empty canvas is a draft until the first explicit generation. Do not
      // create projects just because Next prefetched or remounted the route.
      let destination = projectId;
      if (canvas && !destination) {
        const created = await imageApi.createProject(`画布 ${projects.length + 1}`);
        destination = created.id;
        setProjects((list) => [created, ...list]);
        activateProject(destination);
        window.history.replaceState(null, '', projectUrl(destination));
      }
      const request = {
        projectId: destination || undefined,
        prompt: input,
        originalPrompt: originalPrompt || undefined,
        negativePrompt: negativePrompt.trim() || undefined,
        model: selectedModel,
        aspectRatio,
        imageCount,
      };
      requestKey = await imageRequestKey(request, referenceImage || undefined);
      const createdTask = normalizeTask(
        await imageApi.generate(request, referenceImage || undefined, requestKey),
      );
      setTask(createdTask);
      if (window.location.search) window.history.replaceState(null, '', projectUrl(destination));
      resultRef.current?.scrollIntoView({ block: 'start' });
      writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, createdTask.id);
      forgetImageRequestKey(requestKey);
      void loadBalance();
      await pollTask(createdTask.id);
    } catch (generateError) {
      if (canvas && !requestKey && !projectId) {
        setError(getErrorMessage(generateError, '创建画布失败，尚未提交生图任务'));
      } else if (requestKey && generateError instanceof ApiError && generateError.status === 409) {
        setError('请求标识与生图参数不一致，请刷新并查看历史，确认此前任务后再试');
      } else {
        const storageWarning = imageRequestPersistenceAvailable() ? '' : '。浏览器存储不可用，刷新后不能自动恢复请求';
        setError(`${getErrorMessage(generateError, '创建生图任务失败')}；结果可能尚未确认，请先查看历史，相同参数重试会复用原请求${storageWarning}`);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyPrompt(copyKey: string, value: string) {
    if (!value) return;

    try {
      await copyText(value);
      setCopiedPrompt(copyKey);
      window.setTimeout(() => setCopiedPrompt(''), 1500);
    } catch {
      setError('复制失败，请检查浏览器剪贴板权限');
    }
  }

  function handleHistorySelect(historyTask: ImageTask) {
    // Invalidate any earlier request before displaying another history item.
    pollRunRef.current += 1;
    setPolling(false);
    setError('');
    setNotice('');
    setTask(historyTask);
    if (historyTask.status === 'PENDING' || historyTask.status === 'PROCESSING') {
      writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, historyTask.id);
      void pollTask(historyTask.id);
    }
  }

  async function openArtwork(item: CanvasItem) {
    if (busy) return;
    setOpening(true);
    try {
      const found = normalizeTask(await imageApi.getTask(item.taskId));
      if (found.projectId !== projectId) throw new Error('作品所属项目已变更，请刷新页面');
      handleHistorySelect(found);
      return found;
    } catch (reason) {
      setError(getErrorMessage(reason, '加载作品详情失败'));
      focusPrompt();
      return undefined;
    } finally {
      setOpening(false);
    }
  }

  async function fileTask(source: ImageTask) {
    if (busy || !fileTarget || source.projectId) return;
    setProjectBusy(true);
    try {
      await imageApi.fileTask(source.id, fileTarget);
      switchProject(fileTarget);
      setTask({ ...source, projectId: fileTarget });
      setNotice('这组作品已加入项目');
      window.scrollTo(0, 0);
    } catch (reason) {
      setError(getErrorMessage(reason, '加入项目失败'));
      focusPrompt();
    } finally {
      setProjectBusy(false);
    }
  }

  const busy = submitting || optimizing || polling || recoveringRequests || importing !== null || projectBusy || opening;
  const hasModels = models.length > 0;
  const selectedModelInfo = models.find((model) => model.name === selectedModel);
  const estimate = selectedModelInfo?.type === 'IMAGE' && selectedModelInfo.pricing
    ? estimateImageCost(selectedModelInfo.pricing, imageCount) : null;
  const lowBalance = estimate && balance !== null && balance < estimate.total;
  const taskImages = task ? getTaskImages(task) : [];

  return {
    projects, setProjects, projectId, selectedProject, projectsError, projectBusy, setProjectBusy,
    layoutDirty, setLayoutDirty, canvasRefresh, setCanvasRefresh, switchProject, fileTask, fileTarget, setFileTarget,
    models, selectedModel, selectedModelInfo, handleModelChange, loadingModels, hasModels,
    prompt, setPrompt, setOriginalPrompt, negativePrompt, setNegativePrompt, promptRef, focusPrompt,
    referenceImage, setReferenceImage, referencePreviewUrl, referenceInputRef, referenceError, setReferenceError,
    handleReferenceImage, addTransferredImage, handleResultReference, importing,
    aspectRatio, setAspectRatio, imageCount, setImageCount, estimate, lowBalance, balance, balanceLoaded,
    busy, loadingHistory, recoveringRequests, optimizing, submitting, polling, error, notice, setNotice, setError,
    history, historyTotal, loadHistory, task, taskImages, resultRef, handleHistorySelect, openArtwork, opening,
    handleGenerate, handleOptimize, handleCopyPrompt, copiedPrompt, reusePrompt, lightboxImage, setLightboxImage,
  };
}

export type ImageStudioState = ReturnType<typeof useImageStudio>;

export default function ImagePage() {
  const {
    projects, setProjects, projectId, selectedProject, projectsError, setProjectBusy,
    switchProject, fileTask, fileTarget, setFileTarget,
    models, selectedModel, selectedModelInfo, handleModelChange, loadingModels, hasModels,
    prompt, setPrompt, setOriginalPrompt, negativePrompt, setNegativePrompt, promptRef, focusPrompt,
    referenceImage, setReferenceImage, referencePreviewUrl, referenceInputRef, referenceError, setReferenceError,
    handleReferenceImage, addTransferredImage, handleResultReference, importing,
    aspectRatio, setAspectRatio, imageCount, setImageCount, estimate, lowBalance, balance, balanceLoaded,
    busy, loadingHistory, recoveringRequests, optimizing, submitting, polling, error, notice,
    history, historyTotal, task, taskImages, resultRef, handleHistorySelect,
    handleGenerate, handleOptimize, handleCopyPrompt, copiedPrompt, reusePrompt, lightboxImage, setLightboxImage,
  } = useImageStudio(false);
  return (
    <>
      <main className="min-h-screen bg-[#f7f7f5] text-gray-900">
      <AppHeader title="AI 生图" active="image" />

      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.95fr)]">
        <section aria-label="项目工作区" className="min-w-0 rounded-2xl border border-gray-200 bg-white shadow-sm lg:col-span-2">
          {projectsError ? (
            <p role="alert" className="p-4 text-sm text-amber-800">{projectsError} · 项目暂不可用。 <button type="button" className="underline" onClick={() => window.location.reload()}>刷新页面</button></p>
          ) : recoveringRequests ? <p className="ui-caption p-4">正在恢复工作区…</p> : (
            <ProjectBar projects={projects} current={selectedProject} disabled={busy}
              onSelect={switchProject} onUpdate={setProjects} onMutating={setProjectBusy} />
          )}
        </section>
        <section className="min-w-0 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6"
          onPaste={(event) => {
            if (!event.clipboardData.files.length) return;
            event.preventDefault();
            addTransferredImage(event.clipboardData.files);
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            addTransferredImage(event.dataTransfer.files);
          }}>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold tracking-tight">{referenceImage ? '参考图创作' : '文字生图'}</h2>
              {selectedProject && <p className="ui-caption mt-1 break-all text-blue-700">生成到：{selectedProject.name}</p>}
              <p className="ui-caption mt-1">{referenceImage ? '写下想保留和修改的部分。' : '描述画面，或添加一张参考图。'}</p>
            </div>
            <div className="shrink-0 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-right">
              <p className="text-xs text-gray-400">当前余额</p>
              <p
                className={`mt-1 text-sm font-semibold ${
                  lowBalance ? 'text-amber-700' : 'text-gray-700'
                }`}
              >
                {balanceLoaded
                  ? balance === null
                    ? '暂不可用'
                    : formatPhoton(balance, 6)
                  : '加载中…'}
              </p>
            </div>
          </div>

          {error && (
            <div
              className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              role="alert"
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700"
              role="status"
            >
              {notice}
            </div>
          )}

          <div className="space-y-5">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label className="text-sm font-medium text-gray-700" htmlFor="image-prompt">
                  提示词
                </label>
                <span className="text-xs text-gray-400">{prompt.length}/4000</span>
              </div>
              <textarea
                ref={promptRef}
                id="image-prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.repeat) return;
                  event.preventDefault();
                  void handleGenerate();
                }}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                maxLength={4000}
                rows={5}
                placeholder="例如：雨后的上海街头，一家温暖的小书店，电影感灯光，细腻写实"
                className="w-full resize-y rounded-xl border border-gray-300 px-4 py-3 text-sm leading-relaxed outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                disabled={busy}
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="text-xs text-gray-400">
                  优化为英文提示词，按实际 token 另计费。
                </p>
                <button
                  type="button"
                  onClick={() => void handleOptimize()}
                  disabled={!prompt.trim() || busy}
                  className="shrink-0 rounded-lg border border-blue-200 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {optimizing ? '优化中...' : '优化提示词'}
                </button>
              </div>
            </div>

            <div>
              <label
                className="mb-2 block text-sm font-medium text-gray-700"
                htmlFor="negative-prompt"
              >
                反向提示词 <span className="font-normal text-gray-400">（可选）</span>
              </label>
              <input
                id="negative-prompt"
                value={negativePrompt}
                onChange={(event) => setNegativePrompt(event.target.value)}
                maxLength={2000}
                placeholder="例如：模糊、低质量、文字、水印"
                className="w-full rounded-xl border border-gray-300 px-4 py-3 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                disabled={busy}
              />
            </div>

            <div>
              <p id="reference-image-label" className="mb-2 text-sm font-medium text-gray-700">
                参考图 <span className="font-normal text-gray-500">（可选）</span>
              </p>
              <div className="ui-upload-card focus-within:border-blue-400" role="group" aria-labelledby="reference-image-label">
              <input
                ref={referenceInputRef}
                id="reference-image"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={busy || !selectedModelInfo?.supportsReferenceImage}
                onChange={(event) => {
                  handleReferenceImage(event.target.files?.[0]);
                  event.target.value = '';
                }}
                aria-label="选择参考图"
                className="hidden"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-gray-200 bg-white text-blue-600"><UiIcon name="image" /></span>
                  <div>
                    <p className="text-sm font-medium text-gray-700">{referenceImage ? '已选 1/1 张参考图' : '拖入图片或在输入框粘贴'}</p>
                    <p className="ui-caption">JPEG、PNG、WebP · 每张 ≤ 5 MiB</p>
                  </div>
                </div>
                <button type="button" onClick={() => referenceInputRef.current?.click()} disabled={busy || !selectedModelInfo?.supportsReferenceImage} aria-describedby="reference-image-hint" className="ui-button-secondary">
                  <UiIcon name="plus" className="h-4 w-4" />{referenceImage ? '更换图片' : '上传参考图'}
                </button>
              </div>
              <p id="reference-image-hint" className="ui-caption mt-3">
                {selectedModelInfo?.supportsReferenceImage
                  ? '在提示词中描述要参考的内容或修改要求，参考图会随任务一起上传。'
                  : loadingModels ? '正在加载模型能力…' : '当前模型不支持参考图，请在下方选择标有“支持参考图”的模型。'}
              </p>
              {referenceImage && referencePreviewUrl && (
                <div className="mt-3 flex items-center gap-3 rounded-xl border border-gray-200 bg-white p-3">
                  <button
                    type="button"
                    aria-label="预览待上传的参考图"
                    onClick={() => setLightboxImage({ src: referencePreviewUrl, alt: '待上传的参考图', filename: referenceImage.name })}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={referencePreviewUrl} alt="待上传的参考图" className="h-20 w-20 rounded-lg object-contain" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="break-all text-xs font-medium text-gray-700">{referenceImage.name}</p>
                    <p className="ui-caption mt-1">{(referenceImage.size / 1024 / 1024).toFixed(1)} MiB · 点击缩略图预览</p>
                  </div>
                  <button type="button" disabled={busy} onClick={() => { setReferenceImage(null); setReferenceError(''); }} className="ui-icon-button hover:bg-red-50 hover:text-red-600" aria-label="移除参考图" title="移除参考图"><UiIcon name="close" /></button>
                </div>
              )}
              {referenceError && <p className="mt-3 break-words text-xs leading-5 text-red-700" role="alert">{referenceError}</p>}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
              <div className="col-span-2 min-w-0 sm:col-span-1">
                <label
                  className="mb-2 block text-sm font-medium text-gray-700"
                  htmlFor="image-model"
                >
                  模型
                </label>
                <select
                  id="image-model"
                  value={selectedModel}
                  onChange={(event) => handleModelChange(event.target.value)}
                  disabled={busy || loadingModels || !hasModels}
                  aria-describedby={estimate ? 'image-model-pricing' : undefined}
                  className="w-full rounded-xl border border-gray-300 bg-white px-3 py-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                >
                  {loadingModels ? (
                    <option value="">加载模型中...</option>
                  ) : hasModels ? (
                    models.map((model) => (
                      <option key={model.id} value={model.name}>
                        {model.displayName}{model.supportsReferenceImage ? ' · 支持参考图' : ''}
                      </option>
                    ))
                  ) : (
                    <option value="">暂无可用模型</option>
                  )}
                </select>
              </div>

              <div>
                <label
                  className="mb-2 block text-sm font-medium text-gray-700"
                  htmlFor="aspect-ratio"
                >
                  画面比例
                </label>
                <select
                  id="aspect-ratio"
                  value={aspectRatio}
                  onChange={(event) => setAspectRatio(event.target.value as AspectRatio)}
                  disabled={busy}
                  className="w-full rounded-xl border border-gray-300 bg-white px-3 py-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                >
                  {ASPECT_RATIOS.map((ratio) => (
                    <option key={ratio.value} value={ratio.value}>
                      {ratio.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  className="mb-2 block text-sm font-medium text-gray-700"
                  htmlFor="image-count"
                >
                  图片数量
                </label>
                <select
                  id="image-count"
                  value={imageCount}
                  onChange={(event) => setImageCount(Number(event.target.value))}
                  disabled={busy}
                  className="w-full rounded-xl border border-gray-300 bg-white px-3 py-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                >
                  {[1, 2, 3, 4].map((count) => (
                    <option key={count} value={count}>
                      {count} 张
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!hasModels && !loadingModels && (
              <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-700">
                当前没有可用的生图模型，请联系管理员配置后再试。
              </p>
            )}

            <div className="space-y-2 border-t border-gray-100 pt-4">
              {estimate && (
                <div id="image-model-pricing" aria-live="polite" className="ui-caption flex flex-wrap items-center justify-between gap-x-3">
                  <span>{formatPhoton(estimate.unit, 6)} / 张 × {imageCount} 张</span>
                  <span className="text-sm font-semibold text-gray-900">预计 {formatPhoton(estimate.total, 6)}</span>
                  {lowBalance && <p className="w-full text-amber-700">当前余额可能不足，按实际成功张数计费。 <Link className="underline" href="/profile?tab=wallet" target="_blank">去充值 ↗</Link></p>}
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={!prompt.trim() || busy || !selectedModelInfo}
                className="ui-button-primary w-full"
              >
                {polling ? '图片生成中…' : submitting ? '提交任务中…' : '生成图片'}
                <kbd className="hidden rounded border border-blue-300/60 px-1.5 text-xs sm:inline" aria-hidden="true">Ctrl / ⌘ + Enter</kbd>
              </button>
            </div>
          </div>
        </section>

        <section ref={resultRef} className="min-w-0 scroll-mt-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gray-400">
                Studio
              </p>
              <h2 className="mt-1 text-xl font-semibold">生成结果</h2>
            </div>
            {task && (
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                  task.status === 'SUCCESS'
                    ? 'bg-emerald-50 text-emerald-700'
                    : task.status === 'FAILED'
                      ? 'bg-red-50 text-red-700'
                      : 'bg-blue-50 text-blue-700'
                }`}
              >
                {statusLabel(task.status)}
              </span>
            )}
          </div>

          {task && taskImages.length > 0 ? (
            <div className="space-y-3">
              {task.status !== 'SUCCESS' && (
                <p className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700">
                  {task.status === 'FAILED' ? '本次生成未完成' : '部分图片正在重试，请稍候…'}
                </p>
              )}
              <div className={`grid gap-3 ${taskImages.length > 1 ? 'sm:grid-cols-2' : ''}`}>
              {taskImages.map((image) => (
                <div key={image.id} className="group relative overflow-hidden rounded-xl bg-gray-100">
                  {image.imageUrl ? (
                    <>
                      <button
                        type="button"
                        className="block w-full cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-inset"
                        onClick={() => {
                          const preview = toPreviewImage(task, image);
                          if (preview) setLightboxImage(preview);
                        }}
                        aria-label={`查看第 ${image.sequence + 1} 张图片大图`}
                      >
                        {/* imageUrl is a dynamic, signed S3 URL; it is not a static Next Image host. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={image.imageUrl}
                          alt={`${task.prompt} - ${image.sequence + 1}`}
                          className="max-h-[54vh] w-full object-contain transition duration-200 group-hover:scale-[1.01]"
                        />
                      </button>
                      <div className="absolute right-2 top-2">
                        <ImageDownloadButton
                          image={toPreviewImage(task, image)!}
                        />
                      </div>
                      {image.status === 'SUCCESS' && (
                        <button type="button" disabled={busy || !selectedModelInfo?.supportsReferenceImage}
                          onClick={() => void handleResultReference(task, image)}
                          aria-label={`将第 ${image.sequence + 1} 张用作参考图`}
                          className="flex min-h-11 w-full items-center justify-center gap-2 bg-blue-50 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:text-gray-500">
                          <UiIcon name="image" className="h-4 w-4" />{importing === image.sequence ? '读取中…' : '用作参考图'}
                        </button>
                      )}
                    </>
                  ) : (
                    <div
                      className={`flex min-h-[180px] flex-col items-center justify-center px-4 text-center ${
                        image.status === 'FAILED' ? 'bg-red-50 text-red-700' : 'bg-gray-50 text-gray-500'
                      }`}
                    >
                      <p className="font-medium">
                        {image.status === 'FAILED' ? '这张图片生成失败' : statusLabel(image.status)}
                      </p>
                      {image.errorMessage && (
                        <p className="mt-2 max-w-full whitespace-pre-wrap break-words text-xs leading-5">
                          {image.errorMessage}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
              </div>
              {!selectedModelInfo?.supportsReferenceImage && taskImages.some((image) => image.imageUrl) && (
                <p className="ui-caption">选择支持参考图的模型后，可以用作品继续改图。</p>
              )}
            </div>
          ) : task && (task.status === 'PENDING' || task.status === 'PROCESSING') ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl bg-gray-50 px-6 text-center">
              <div className="mb-4 h-10 w-10 animate-spin rounded-full border-4 border-blue-100 border-t-blue-600" />
              <p className="font-medium text-gray-700">
                {task.status === 'PENDING' ? '任务排队中' : '正在绘制你的图片'}
              </p>
              <p className="mt-2 text-sm text-gray-400">可以离开页面，回来后会自动恢复任务状态。</p>
            </div>
          ) : task?.status === 'FAILED' ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl bg-red-50 px-6 text-center">
              <p className="font-medium text-red-700">这次生成没有完成</p>
              <p className="mt-2 text-sm text-red-600">
                {task.errorMessage || '上游服务返回失败，请稍后重试。'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="ui-caption">结果会显示在这里。先选一条示例填入提示词和比例，或从下方作品库继续创作。</p>
              {imageExamples.map((example) => (
                <button key={example.id} type="button" disabled={busy}
                  onClick={() => {
                    setPrompt(example.prompt);
                    setOriginalPrompt('');
                    setAspectRatio(example.ratio);
                    focusPrompt();
                  }}
                  className="group flex w-full items-center gap-3 overflow-hidden rounded-xl border border-gray-200 p-2 text-left hover:border-blue-300 hover:bg-blue-50 disabled:opacity-50">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/examples/${example.id}.svg`} alt="" className="aspect-square w-1/3 max-w-32 rounded-lg object-cover" />
                  <span className="min-w-0">
                    <span className="text-sm font-semibold">{example.title}</span>
                    <span className="ml-2 text-xs text-gray-500">{example.ratio}</span>
                    <span className="ui-caption mt-1 line-clamp-2">{example.prompt}</span>
                    <span className="mt-2 block text-xs font-medium text-blue-700">填入示例 →</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          {task && (
            <div className="mt-4 space-y-2 text-xs text-gray-500">
              <div className="flex justify-between gap-4">
                <span>模型</span>
                <span className="min-w-0 break-all font-medium text-gray-700">{task.modelDisplayName}</span>
              </div>
              {task.cost !== null && (
                <div className="flex justify-between gap-4">
                  <span>费用</span>
                  <span className="font-medium text-gray-700">{formatPhoton(task.cost)}</span>
                </div>
              )}
              <div className="space-y-3 pt-2">
                {!task.projectId && projects.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select className="h-11 min-w-0 flex-1 truncate rounded-xl border bg-white px-2 text-sm" aria-label="作品归入项目"
                      disabled={busy} value={fileTarget} onChange={(event) => setFileTarget(event.target.value)}>
                      <option value="">选择项目</option>
                      {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                    </select>
                    <button type="button" className="ui-button-secondary" disabled={busy || !fileTarget} onClick={() => void fileTask(task)}>整组加入项目</button>
                  </div>
                )}
                <button type="button" disabled={busy} onClick={() => reusePrompt(task)} className="ui-button-secondary w-full">复用正反提示词</button>
                <PromptField
                  label="正面提示词"
                  value={task.prompt}
                  copyKey="prompt"
                  copiedPrompt={copiedPrompt}
                  onCopy={(copyKey, value) => void handleCopyPrompt(copyKey, value)}
                />
                <PromptField
                  label="反面提示词"
                  value={task.negativePrompt || ''}
                  copyKey="negativePrompt"
                  copiedPrompt={copiedPrompt}
                  onCopy={(copyKey, value) => void handleCopyPrompt(copyKey, value)}
                />
                <ReferenceImagePreview image={task.referenceImage} onPreview={setLightboxImage} />
                {task.originalPrompt && (
                  <PromptField
                    label="原始提示词"
                    value={task.originalPrompt}
                    copyKey="originalPrompt"
                    copiedPrompt={copiedPrompt}
                    onCopy={(copyKey, value) => void handleCopyPrompt(copyKey, value)}
                  />
                )}
              </div>
            </div>
          )}
        </section>

        <section className="min-w-0 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gray-400">
                Gallery
              </p>
              <h2 className="mt-1 text-xl font-semibold">{projectId ? '项目记录' : '未分组作品'} <span className="text-sm font-normal text-gray-500">{historyTotal} 次生成</span></h2>
            </div>
            <Link className="shrink-0 text-sm font-medium text-blue-600 hover:text-blue-700" href={`/history?project=${encodeURIComponent(projectId || 'unfiled')}#images`}>
              查看全部
            </Link>
          </div>

          {loadingHistory ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[1, 2, 3, 4].map((item) => (
                <div key={item} className="h-32 animate-pulse rounded-xl bg-gray-100" />
              ))}
            </div>
          ) : history.length === 0 ? (
            <p className="rounded-xl bg-gray-50 px-4 py-8 text-center text-sm text-gray-400">
              还没有生图记录
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {history.map((historyTask) => (
                <button
                  type="button"
                  key={historyTask.id}
                  disabled={busy}
                  onClick={() => {
                    handleHistorySelect(historyTask);
                    resultRef.current?.scrollIntoView({ block: 'start' });
                  }}
                  aria-pressed={task?.id === historyTask.id}
                  className="group overflow-hidden rounded-xl border border-gray-200 text-left transition hover:border-blue-300 hover:shadow-sm disabled:opacity-60 aria-pressed:border-blue-500 aria-pressed:ring-2 aria-pressed:ring-blue-100"
                >
                  {historyTask.images?.[0]?.imageUrl || historyTask.imageUrl ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={historyTask.images?.[0]?.imageUrl || historyTask.imageUrl || undefined}
                        alt={historyTask.prompt}
                        className="h-32 w-full object-cover"
                      />
                    </>
                  ) : (
                    <div className="flex h-32 items-center justify-center bg-gray-50 text-xs text-gray-400">
                      {statusLabel(historyTask.status)}
                    </div>
                  )}
                  <div className="p-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-gray-700">
                        {historyTask.modelDisplayName}
                      </span>
                      <span className="shrink-0 text-gray-400">
                        {formatDate(historyTask.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-gray-400">{historyTask.prompt}</p>
                    {historyTask.images && historyTask.images.length > 1 && (
                      <p className="mt-1 text-xs text-blue-600">
                        共 {historyTask.images.length} 张
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
      </main>
      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </>
  );
}
