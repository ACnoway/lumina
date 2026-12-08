'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ImageStatus, ImageTaskDto, PlatformModelDto } from '@lumina/shared';
import { ApiError } from '@/lib/api-client';
import { readBrowserStorage, removeBrowserStorage, writeBrowserStorage } from '@/lib/browser-storage';
import { imageApi, type ImageTaskResponse } from '@/lib/image-api';
import { forgetImageRequestKey, imageRequestKey, imageRequestPersistenceAvailable, pendingImageRequestKeys } from '@/lib/image-request-key';
import { formatImageModelPricing, formatPhoton } from '@/lib/model-pricing';
import { walletApi } from '@/lib/wallet-api';
import AppHeader from '@/components/AppHeader';
import UiIcon from '@/components/UiIcon';
import ReferenceImagePreview from '@/components/ReferenceImagePreview';
import ImageLightbox, {
  ImageDownloadButton,
  type PreviewImage,
} from '@/components/ImageLightbox';

const MODEL_STORAGE_KEY = 'lumina_image_model';
const ACTIVE_TASK_STORAGE_KEY = 'lumina_image_active_task';
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_ATTEMPTS = 120;
const ASPECT_RATIOS = [
  { value: '1:1', label: '1:1 正方形' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '16:9', label: '16:9 横屏' },
  { value: '4:3', label: '4:3 横向' },
  { value: '3:4', label: '3:4 竖向' },
] as const;

type AspectRatio = (typeof ASPECT_RATIOS)[number]['value'];
type ImageTask = Omit<ImageTaskDto, 'cost'> & { cost: number | null };
type TaskImage = ImageTask['images'][number];

function toPreviewImage(task: ImageTask, image: TaskImage): PreviewImage | null {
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

function getTaskImages(task: ImageTask): TaskImage[] {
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

function statusLabel(status: ImageStatus): string {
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

function formatDate(value: string): string {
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

export default function ImagePage() {
  const [models, setModels] = useState<PlatformModelDto[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [originalPrompt, setOriginalPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [referenceImage, setReferenceImage] = useState<File | null>(null);
  const [referencePreviewUrl, setReferencePreviewUrl] = useState('');
  const [referenceError, setReferenceError] = useState('');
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
    setLoadingHistory(true);
    try {
      const response = await imageApi.getHistory();
      setHistory(response.items.map(normalizeTask));
    } catch (loadError) {
      setError(getErrorMessage(loadError, '加载生图历史失败'));
    } finally {
      setLoadingHistory(false);
    }
  }, []);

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

          setTask(currentTask);

          if (currentTask.status === 'SUCCESS') {
            removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
            setNotice('图片生成完成');
            setPolling(false);
            void loadBalance();
            void loadHistory();
            return;
          }

          if (currentTask.status === 'FAILED') {
            removeBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
            setError(currentTask.errorMessage || '图片生成失败，请稍后重试');
            setPolling(false);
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
    [loadBalance, loadHistory],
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
    void loadHistory();

    const activeTaskId = readBrowserStorage(ACTIVE_TASK_STORAGE_KEY);
    if (activeTaskId) {
      void pollTask(activeTaskId);
    }

    async function recoverRequests() {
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
          if (!activeTaskId) writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, found.id);
          forgetImageRequestKey(key);
          recovered = found;
        } else {
          // A 404 can race with an in-flight create; retain the key for retries.
          unconfirmed = true;
        }
      }
      if (cancelled) return;
      if (recovered) {
        void loadHistory();
        void loadBalance();
        if (!activeTaskId) {
          setTask(recovered);
          if (recovered.status === 'PENDING' || recovered.status === 'PROCESSING') {
            writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, recovered.id);
            void pollTask(recovered.id);
          }
        }
        setNotice('已恢复此前提交的生图任务，请在历史记录中查看');
      }
      if (unconfirmed) setError('此前的生图请求结果尚未确认，请先查看历史；相同参数重试会继续使用原请求标识');
      setRecoveringRequests(false);
    }
    void recoverRequests();

    return () => {
      cancelled = true;
      pollRunRef.current += 1;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [loadBalance, loadHistory, pollTask]);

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
  }

  async function handleOptimize() {
    const input = prompt.trim();
    if (!input || optimizing || submitting || polling) return;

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
    if (!input || !selectedModel || submitting || polling || recoveringRequests) return;

    setSubmitting(true);
    setError('');
    setNotice('');
    let requestKey: string | undefined;
    try {
      const request = {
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
      writeBrowserStorage(ACTIVE_TASK_STORAGE_KEY, createdTask.id);
      forgetImageRequestKey(requestKey);
      void loadBalance();
      await pollTask(createdTask.id);
    } catch (generateError) {
      if (requestKey && generateError instanceof ApiError && generateError.status === 409) {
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

  const busy = submitting || optimizing || polling || recoveringRequests;
  const hasModels = models.length > 0;
  const selectedModelInfo = models.find((model) => model.name === selectedModel);
  const selectedImagePricing =
    selectedModelInfo?.type === 'IMAGE' ? selectedModelInfo.pricing : null;

  return (
    <>
      <main className="min-h-screen bg-[#f7f7f5] text-gray-900">
      <AppHeader title="AI 生图" active="image" />

      <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
        <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-6 flex items-start justify-between gap-4">
            <div>
              <p className="text-sm text-gray-500">描述你的灵感，让画面从这里开始。</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight">创作一张新图片</h2>
            </div>
            <div className="shrink-0 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-right">
              <p className="text-xs text-gray-400">当前余额</p>
              <p
                className={`mt-1 text-sm font-semibold ${
                  balance !== null && balance < 1 ? 'text-red-500' : 'text-gray-700'
                }`}
              >
                {balanceLoaded
                  ? balance === null
                    ? '暂不可用'
                    : formatPhoton(balance, 2)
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
                id="image-prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                maxLength={4000}
                rows={7}
                placeholder="例如：雨后的上海街头，一家温暖的小书店，电影感灯光，细腻写实"
                className="w-full resize-y rounded-xl border border-gray-300 px-4 py-3 text-sm leading-relaxed outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50"
                disabled={busy}
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="text-xs text-gray-400">
                  可以先用中文描述，再让优化器扩展成英文提示词。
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
              <div className="ui-upload-card" role="group" aria-labelledby="reference-image-label">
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
                    <p className="text-sm font-medium text-gray-700">{referenceImage ? '已选 1/1 张参考图' : '添加一张参考图'}</p>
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

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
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
                  aria-describedby={selectedImagePricing ? 'image-model-pricing' : undefined}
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
                {selectedImagePricing && (
                  <p id="image-model-pricing" className="mt-1.5 text-xs leading-4 text-gray-400">
                    {formatImageModelPricing(selectedImagePricing, imageCount)}
                  </p>
                )}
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

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={!prompt.trim() || !selectedModel || busy || !hasModels}
              className="ui-button-primary w-full"
            >
              {submitting ? '提交任务中...' : polling ? '图片生成中...' : '生成图片'}
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gray-400">
                Latest result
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

          {task && getTaskImages(task).length > 0 ? (
            <div className="space-y-3">
              {task.status !== 'SUCCESS' && (
                <p className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700">
                  {task.status === 'FAILED' ? '本次生成未完成' : '部分图片正在重试，请稍候…'}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
              {getTaskImages(task).map((image) => (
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
                          className="h-auto w-full object-contain transition duration-200 group-hover:scale-[1.01]"
                        />
                      </button>
                      <div className="absolute right-2 top-2">
                        <ImageDownloadButton
                          image={toPreviewImage(task, image)!}
                        />
                      </div>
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
            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-gray-300 px-6 text-center">
              <div className="mb-4 text-4xl">✦</div>
              <p className="font-medium text-gray-600">你的下一张图片会出现在这里</p>
              <p className="mt-2 text-sm text-gray-400">提交提示词后，任务状态和结果会实时更新。</p>
            </div>
          )}

          {task && (
            <div className="mt-4 space-y-2 text-xs text-gray-500">
              <div className="flex justify-between gap-4">
                <span>模型</span>
                <span className="font-medium text-gray-700">{task.modelDisplayName}</span>
              </div>
              {task.cost !== null && (
                <div className="flex justify-between gap-4">
                  <span>费用</span>
                  <span className="font-medium text-gray-700">{formatPhoton(task.cost)}</span>
                </div>
              )}
              <div className="space-y-3 pt-2">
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

        <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:col-span-2 sm:p-6">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gray-400">
                History
              </p>
              <h2 className="mt-1 text-xl font-semibold">最近生成</h2>
            </div>
            <Link className="text-sm font-medium text-blue-600 hover:text-blue-700" href="/history">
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
                  onClick={() => handleHistorySelect(historyTask)}
                  className="group overflow-hidden rounded-xl border border-gray-200 text-left transition hover:border-blue-300 hover:shadow-sm"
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
